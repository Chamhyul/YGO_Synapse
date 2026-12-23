'use strict';
const http = require('node:http');
const https = require('node:https');
const { createHash, randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { readPublicNotices } = require('./notices.cjs');
const { allowsImageRequest, localImageOrigin, createLimiter, parseRequest } = require('../../card-service/src/services/illustrationDelivery.js');
const { createImageAccess, route: imageGrantRoute } = require('../../card-service/src/services/illustrationAccess.js');
const { readFile, stat } = require('node:fs/promises');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { gunzip, gzip, brotliCompress, constants } = require('node:zlib');
const { createPublicAssets, contentSecurityPolicy } = require('./public-assets.cjs');

const previewOrigin = 'https://ygo-supabase-transition-271248187848.asia-northeast3.run.app';
const previewFirebaseOrigin = 'https://firebase-login---ygo-supabase-transition-e4pt3uwcya-du.a.run.app';
// 기존 시험 API의 서버 간 Origin 계약이다. 이 주소로 연결하지 않는다.
const previewRequestOrigin = 'https://ygo-synapse--supabase-transition-k3pcjmzo.web.app';
const firebaseAuthOrigin = 'https://ygo-synapse.firebaseapp.com';
const productionPhotoOrigin = 'https://ygo-synapse.web.app';
const firebaseAppCheckAssets = new Set(['/__/firebase/13.0.0/firebase-app-compat.js',
  '/__/firebase/13.0.0/firebase-auth-compat.js',
  '/__/firebase/13.0.0/firebase-app-check-compat.js','/__/firebase/init.js','/__/firebase/init.json']);
const photoAuthAssets = new Map([
  ['/__photo/firebase/13.0.0/firebase-app-compat.js', '/__/firebase/13.0.0/firebase-app-compat.js'],
  ['/__photo/firebase/13.0.0/firebase-app-check-compat.js', '/__/firebase/13.0.0/firebase-app-check-compat.js'],
  ['/__photo/firebase/init.json', '/__/firebase/init.json'],
]);
const localPhotoPreviewHosts = new Set(['localhost:5005', '127.0.0.1:5005']);
const photoCardNamesPath = '/api/v2/photo/card-names';
const registrationCatalogPath = '/api/v2/catalog/registration';
const suggestionDirectory = '/_local-card-suggestions/';
const priorityAssetPath = suggestionDirectory + 'priority-gzip.txt';
const appStyleBlock = /<!-- local-preview:styles -->\s*([\s\S]*?)\s*<!-- \/local-preview:styles -->/;
const appStyleLink = /<link\s+(?:rel="stylesheet"\s+href="([^"]+)"|href="([^"]+)"\s+rel="stylesheet")\s*\/?>/g;
const appStylePath = /^\/styles\/local-preview-[0-9a-f]{20}\.css$/;
const cardWorkerPath = '/card-suggestion-worker.js';
const cardWorkerSources = [
  '/vendor/ui/1c892e8a26f8b37e51cd118e4cc61d864de6e4fc1f1df5d3386bdfe5277a0b7f.js',
  '/card-name-autocomplete.js',
  '/card-suggestion-index-data.js',
  cardWorkerPath,
];
const compress = promisify(gzip);
const brotli = promisify(brotliCompress);
const decompress = promisify(gunzip);
const detectorWorkerPermissions = new Map([
  ['/photo-card-model-worker.js', "'wasm-unsafe-eval'"],
  ['/photo-card-worker.js', "'unsafe-eval'"],
]);
function localContentSecurityPolicy(pathname, host, bonjour = false) {
  const permission = (localPhotoPreviewHosts.has(host) || bonjour) && detectorWorkerPermissions.get(pathname);
  if (permission) {
    // OpenCV는 JS 내부에 WASM을 포함한다. 학습형만 같은 출처에서 모델을 읽는다.
    const connect = pathname === '/photo-card-worker.js' ? "'none'" : "'self'";
    return `default-src 'none'; script-src 'self' ${permission}; connect-src ${connect}; worker-src 'none'; frame-ancestors 'none'; base-uri 'none'`;
  }
  return contentSecurityPolicy(pathname).replace(
    'connect-src ', 'connect-src https://content-firebaseappcheck.googleapis.com ',
  );
}

const timeMark = () => ({ epoch: Date.now(), monotonic: performance.now() });
const elapsedMs = (from, to) => from && to ? Number((to.monotonic - from.monotonic).toFixed(3)) : null;

async function assetSignature(paths) {
  const stats = await Promise.all(paths.map(path => stat(path)));
  return JSON.stringify(stats.map((info, index) => [paths[index], info.mtimeMs, info.ctimeMs, info.size]));
}

async function jsonBody(req, limit) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw Object.assign(Error('INVALID_COMMAND'), { status: 415 });
  if (Number(req.headers['content-length']) > limit) throw Object.assign(Error('INVALID_COMMAND'), { status: 413 });
  const chunks = []; let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw Object.assign(Error('INVALID_COMMAND'), { status: 413 });
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  let value;
  try { value = JSON.parse(body); } catch (_) { throw Object.assign(Error('INVALID_COMMAND'), { status: 400 }); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Object.assign(Error('INVALID_COMMAND'), { status: 400 });
  return body;
}

function fetchEncodedResponse(url, { headers, signal, method='GET', body }) {
  // fetch()은 본문을 자동으로 풀기 때문에 원격 전송 바이트는 HTTPS 스트림으로 읽는다.
  return new Promise((resolve, reject) => {
    const request = https.request(url, { method,headers,signal }, response => {
      resolve({ status: response.statusCode, headers: new Headers(response.headers), body: Readable.toWeb(response) });
    });
    request.once('error', reject);
    request.end(body);
  });
}

function preferredEncodings(header = '') {
  const values = header.toLowerCase().split(',').map(entry => {
    const [name, ...parameters] = entry.trim().split(';').map(part => part.trim());
    const weight = parameters.find(part => part.startsWith('q='));
    return [name, weight === undefined ? 1 : Number(weight.slice(2))];
  });
  const weights = new Map(values);
  const quality = name => weights.get(name) ?? weights.get('*') ?? 0;
  return ['br', 'gzip'].filter(name => quality(name) > 0 && quality(name) >= (weights.get('identity') ?? 0))
    .sort((a,b) => quality(b) - quality(a));
}

// 편집 시 같은 URL의 내용이 바뀌므로 최종 응답 바이트가 같은 경우만 재사용한다.
function createStaticSender() {
  const cacheMap = new Map();
  return async (req, res, type, source, { revalidate = false, cache = true, compressible = true } = {}) => {
    const body = Buffer.isBuffer(source) ? source : Buffer.from(source);
    const [encoding] = compressible ? preferredEncodings(req.headers['accept-encoding']) : [];
    let output = body;
    if (compressible) res.appendHeader('Vary', 'Accept-Encoding');
    const hash = revalidate || (encoding && cache) ? createHash('sha256').update(body).digest('hex') : null;
    if (revalidate) {
      const tag = 'W/"' + hash + '"';
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('ETag', tag);
      if (req.headers['if-none-match'] === tag) return res.writeHead(304).end();
    }
    if (encoding) {
      const key = encoding + ':' + hash;
      let pending = hash && cacheMap.get(key);
      if (!pending) {
        pending = encoding === 'br'
          ? brotli(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } })
          : compress(body);
        if (cache && body.length <= 2 * 1024 * 1024) {
          cacheMap.set(key, pending);
          if (cacheMap.size > 128) cacheMap.delete(cacheMap.keys().next().value);
        }
      }
      try {
        output = await pending;
      } catch (error) {
        if (cacheMap.get(key) === pending) cacheMap.delete(key);
        throw error;
      }
      res.setHeader('Content-Encoding', encoding);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': output.length });
    res.end(req.method === 'HEAD' ? undefined : output);
  };
}

async function readSuggestionManifest(findAsset) {
  const file = await findAsset(suggestionDirectory + 'manifest.json');
  return file && JSON.parse(await readFile(file.path, 'utf8'));
}

function startupSuggestionIndex(findAsset) {
  const bodies = new Map();
  return async (accept = '', manifest) => {
    const { indexColumns } = manifest ?? await readSuggestionManifest(findAsset) ?? {};
    if (typeof indexColumns !== 'string' || !/^index-columns-(?:v2-)?[0-9a-f]{20}\.txt$/.test(indexColumns)) return;
    for (const encoding of preferredEncodings(accept)) {
      const name = encoding === 'br' ? indexColumns.replace('index-columns-', 'index-columns-br-') : indexColumns;
      let body = bodies.get(name);
      if (!body) {
        const file = await findAsset(suggestionDirectory + name);
        if (!file) continue;
        body = bodies.get(name) ?? readFile(file.path);
        bodies.set(name, body);
        if (bodies.size > 4) bodies.delete(bodies.keys().next().value);
      }
      try {
        return { indexColumns, encoding, body: await body };
      } catch (error) {
        if (bodies.get(name) === body) bodies.delete(name);
        if (error.code !== 'ENOENT') throw error;
      }
    }
  };
}

function createPriorityAssetReader(findAsset) {
  let cached;
  return async () => {
    let entry;
    try {
      const file = await findAsset(priorityAssetPath);
      if (!file) return;
      const info = await stat(file.path);
      const signature = JSON.stringify([file.path, info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]);
      if (cached?.signature !== signature) {
        const asset = readFile(file.path).then(body => ({
          body, type: file.type, etag: `"${createHash('sha256').update(body).digest('hex')}"`,
        }));
        cached = { signature, asset };
      }
      entry = cached;
      return await entry.asset;
    } catch (error) {
      if (cached === entry) cached = undefined;
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
    }
  };
}

function createLocalCardCandidates(findAsset, findStartupIndex, readPriorityAsset) {
  let matching, indexData, cached;
  async function readPriority(manifest, state) {
    try {
      if (manifest.priority !== 1) return;
      const asset = await readPriorityAsset();
      if (!asset) return;
      if (state.priority?.etag !== asset.etag) {
        state.priority = {
          etag: asset.etag,
          decoded: decompress(asset.body).then(bytes => {
            const snapshot = JSON.parse(bytes.toString('utf8'));
            if (matching.isPrioritySnapshot(snapshot, manifest)) return snapshot;
          }).catch(() => undefined),
        };
      }
      return await state.priority.decoded;
    } catch {
      // 사전 후보 파일 교체 중에도 같은 버전의 전체 색인을 사용할 수 있습니다.
    }
  }
  async function readFull(manifest) {
    const asset = await findStartupIndex('gzip', manifest);
    if (!asset) return;
    return indexData.unpackBinaryIndex(await decompress(asset.body), manifest.counts, true);
  }
  return async (query, field, limit, cancelled) => {
    try {
      if (!indexData) {
        const [matchingFile, dataFile] = await Promise.all([
          findAsset('/card-name-autocomplete.js'), findAsset('/card-suggestion-index-data.js'),
        ]);
        if (!matchingFile || !dataFile) return null;
        matching = require(matchingFile.path);
        indexData = require(dataFile.path);
      }
      const key = matching.normalize(query);
      if (!key || !matching.jamoQueryFor(key)) return null;
      const manifest = await readSuggestionManifest(findAsset);
      if (manifest?.version !== 4 || !manifest.counts?.names || !manifest.counts?.numbers) return null;
      const version = JSON.stringify([manifest.indexColumns, manifest.hot, manifest.prefix]);
      if (cached?.version !== version) cached = { version };
      const snapshot = cached;
      const priority = limit <= 10 ? await readPriority(manifest, snapshot) : undefined;
      if (cancelled()) return null;
      const candidates = matching.prioritySuggestions(priority, key, field, limit);
      if (candidates !== undefined) return candidates;
      snapshot.full ??= readFull(manifest).then(full => {
        if (!full) snapshot.full = undefined;
        return full;
      }, () => {
        snapshot.full = undefined;
      });
      const index = await snapshot.full;
      return index && !cancelled() ? indexData.searchPackedIndex(key, field, limit, index) : null;
    } catch {
      // 로컬 파일을 사용할 수 없으면 호출자가 기존 시험 API에서 조회합니다.
      return null;
    }
  };
}

function createAppStyles(findAsset) {
  const bundles = new Map();
  let inputs;
  let latest;
  async function rewrite(html) {
    const block = appStyleBlock.exec(html);
    if (!block) return html;
    if (inputs?.links !== block[1]) {
      const links = [...block[1].matchAll(appStyleLink)].map(([, first, second]) => first ?? second);
      if (links.length < 2 || block[1].replace(appStyleLink, '').trim()
        || links.some(link => !/^\/?(?:styles|vendor\/ui)\/[\w.-]+\.css(?:\?[^#]*)?$/.test(link))) return html;
      const files = await Promise.all(links.map(link => findAsset('/' + link.replace(/^\//, '').split('?')[0])));
      if (files.some(file => !file)) return html;
      inputs = { links: block[1], paths: files.map(file => file.path) };
    }
    const { paths } = inputs;
    try {
      const signature = await assetSignature(paths);
      if (latest?.signature !== signature) {
        const parts = await Promise.all(paths.map(path => readFile(path, 'utf8')));
        // 현재 링크 순서를 보존하고 별도 파일이 필요한 문법은 기존 링크로 제공한다.
        const unsafe = parts.some(css => /^\s*@(import|charset|namespace)\b/im.test(css)
          || /url\(\s*['"]?(?!['"]|\s|\/|data:|https?:|#)/i.test(css));
        if (unsafe) return html;
        const body = Buffer.from(parts.join('\n'));
        const hash = createHash('sha256').update(body).digest('hex').slice(0, 20);
        const path = `/styles/local-preview-${hash}.css`;
        if (!bundles.has(path)) {
          bundles.set(path, body);
          if (bundles.size > 8) bundles.delete(bundles.keys().next().value);
        }
        latest = { signature, path };
      }
      return html.replace(block[0], `<link rel="stylesheet" href="${latest.path}">`);
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
      inputs = undefined;
      return html;
    }
  }
  return { rewrite, get: path => bundles.get(path) };
}

function createCardWorker(findAsset) {
  let cached;
  return async () => {
    const files = await Promise.all(cardWorkerSources.map(findAsset));
    if (files.some(file => !file)) return;
    const paths = files.map(file => file.path);
    const signature = await assetSignature(paths);
    if (cached?.signature !== signature) {
      const scripts = await Promise.all(paths.map(path => readFile(path, 'utf8')));
      const worker = scripts.pop();
      const matching = scripts.join('\n;\n');
      cached = { signature, body: `'use strict';\nfunction loadBundledCardMatching() {\n${matching}\n}\n${worker}` };
    }
    return cached.body;
  };
}

function createLocalPreview({
  webRoot = process.env.TRANSITION_WEB_ROOT || '/app/web',
  upstreamOrigin = process.env.TRANSITION_REMOTE_API_ORIGIN || previewFirebaseOrigin,
  allowedOrigins = (process.env.TRANSITION_ALLOWED_ORIGINS || 'http://localhost:5005,http://127.0.0.1:5005').split(','),
  tlsOptions,
  imageAccess = createImageAccess({local:true}),
  allowRemoteImage = createLimiter(),
  suggestions,
  publicPreview = false,
  fetchImpl = fetch,
  fetchEncodedImpl = fetchEncodedResponse,
  logAutocompleteTiming = entry => process.stdout.write(JSON.stringify(entry) + '\n'),
} = {}) {

  if (upstreamOrigin === previewRequestOrigin) upstreamOrigin = previewOrigin;
  if (![previewOrigin, previewFirebaseOrigin].includes(upstreamOrigin)) throw Error('INVALID_PREVIEW_API_ORIGIN');
  const inventory = !publicPreview && process.env.TRANSITION_LOCAL_INVENTORY === '1'
    ? require('./local-inventory.cjs').createLocalInventory({ webRoot, upstreamOrigin, fetchImpl }) : null;
  const findAsset = createPublicAssets(webRoot);
  const findStartupIndex = startupSuggestionIndex(findAsset);
  const readPriorityAsset = createPriorityAssetReader(findAsset);
  const localCardCandidates = createLocalCardCandidates(findAsset, findStartupIndex, readPriorityAsset);
  const appStyles = createAppStyles(findAsset);
  const pageAssets = require('./page-assets.cjs');
  const pages = pageAssets.previewPageAssets(webRoot, async pathname => {
    const file = await findAsset(pathname);
    // 워커 본문이 같아도 이전 실행 정책이 캐시에 남지 않도록 로컬 주소만 구분한다.
    if (!file || !detectorWorkerPermissions.has(pathname)) return file;
    return { ...file, detectorPath: pathname, query: '?policy=5005-v1' };
  }, assetSignature);
  const readCardWorker = createCardWorker(findAsset);
  const sendStatic = createStaticSender();
  // 5005 서명과 운영 서명은 분리한다. 이미지나 App Check 증명은 저장하지 않는다.
  const remoteGrants = new Map();
  const admin = tlsOptions && process.env.TRANSITION_LOCAL_ADMIN === '1'
    ? require('./local-admin.cjs').createLocalAdmin({ allowedOrigins, fetchImpl }) : null;
  const handleRequest = async (req, res) => {
    const host = req.headers.host;
    const bonjour = !!req.socket.encrypted && host?.endsWith('.local:5005') && allowedOrigins.includes('https://' + host);
    const received = timeMark();
    let remoteController, remoteDeadline;
    let traceId, upstreamStarted, upstreamHeaders;
    const cancelRemote = () => {
      if (!res.writableFinished) remoteController?.abort();
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', localContentSecurityPolicy('/'));
    const writeHeaders = (status, headers) => {
      if (!traceId) return res.writeHead(status, headers);
      res.setHeader('X-Preview-Trace-Id', traceId);
      res.writeHead(status, headers);
      const sending = timeMark();
      // 헤더가 첫 본문 청크까지 대기하지 않도록, 측정한 시각에 전송을 요청한다.
      res.flushHeaders();
      res.once('close', () => logAutocompleteTiming({
        event: 'preview_autocomplete_timing', traceId, status,
        receivedAt: received.epoch,
        upstreamStartedAt: upstreamStarted?.epoch ?? null,
        upstreamHeadersAt: upstreamHeaders?.epoch ?? null,
        headersSentAt: sending.epoch,
        beforeUpstreamMs: elapsedMs(received, upstreamStarted),
        upstreamWaitMs: elapsedMs(upstreamStarted, upstreamHeaders),
        afterUpstreamMs: elapsedMs(upstreamHeaders, sending),
        untilHeadersMs: elapsedMs(received, sending),
      }));
    };
    const json = (status, code) => { writeHeaders(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ success: false, code })); };
    try {
      const url = new URL(req.url, 'http://localhost');
      // 별도 UI 검증 서버에서는 계정·쓰기·로컬 보유 DB와 인증 중계에 접근하지 않는다.
      if (publicPreview) {
        if (!['GET', 'HEAD'].includes(req.method) || req.headers.authorization ||
            /^\/(?:admin(?:\/|$)|__\/)/.test(url.pathname)) return json(403, 'READ_ONLY');
        if (url.pathname === '/api/v2/environment') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ environment: 'test', authMode: 'demo' }));
        }
        if (url.pathname.startsWith('/api/') && !/^\/api\/v2\/(search|cards|packs|notices|bootstrap)(\/|$)/.test(url.pathname))
          return json(404, 'NOT_FOUND');
      }
      if (admin && /^\/admin(?:[/?]|$)/.test(req.url)) return await admin(req, res);
      if (/^\/api\/v2\/inquiries(?:\/|$)/i.test(decodeURIComponent(url.pathname))) return json(404, 'NOT_FOUND');
      if (url.pathname === '/__local/app-check' || url.pathname === '/__local/app-check.js') {
        const host = req.headers.host;
        if (!tlsOptions || req.method !== 'GET' || !host?.endsWith(':5005') ||
            !allowedOrigins.includes('https://' + host) || url.search) return json(404, 'NOT_FOUND');
        const script = url.pathname.endsWith('.js');
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('X-Robots-Tag', 'noindex');
        const body = await readFile(__dirname + (script ? '/app-check/copy.js' : '/app-check/index.html'));
        return res.writeHead(200, { 'Content-Type': script ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8' }).end(body);
      }
      if (url.pathname === priorityAssetPath && ['GET', 'HEAD'].includes(req.method)) {
        const asset = await readPriorityAsset();
        if (!asset) return json(404, 'NOT_FOUND');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('ETag', asset.etag);
        const matchingTag = req.headers['if-none-match']?.split(',').some(value => {
          const tag = value.trim();
          return tag === '*' || tag === asset.etag || tag === 'W/' + asset.etag;
        });
        if (matchingTag) return res.writeHead(304).end();
        res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': asset.body.length });
        return res.end(req.method === 'HEAD' ? undefined : asset.body);
      }
      if (url.pathname === suggestionDirectory + 'startup-index' && ['GET', 'HEAD'].includes(req.method)) {
        const index = await findStartupIndex(req.headers['accept-encoding']);
        res.setHeader('Vary', 'Accept-Encoding');
        if (!index) return json(404, 'NOT_FOUND');
        const etag = `"${index.indexColumns}-${index.encoding}"`;
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('ETag', etag);
        res.setHeader('X-Ygo-Suggestion-Index', index.indexColumns);
        if (req.headers['if-none-match'] === etag) return res.writeHead(304).end();
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Encoding': index.encoding,
          'Content-Length': index.body.length });
        return res.end(req.method === 'HEAD' ? undefined : index.body);
      }
      if (url.pathname.startsWith(pageAssets.prefix) && ['GET', 'HEAD'].includes(req.method)) {
        const asset = pages.get(url.pathname);
        if (!asset) return json(404, 'NOT_FOUND');
        if (asset.detectorPath) {
          res.setHeader('Content-Security-Policy', localContentSecurityPolicy(asset.detectorPath, host, bonjour));
        }
        res.setHeader('Cache-Control', pageAssets.immutable);
        return await sendStatic(req, res, asset.type, asset.body);
      }
      if (appStylePath.test(url.pathname) && ['GET', 'HEAD'].includes(req.method)) {
        const bundle = appStyles.get(url.pathname);
        if (!bundle) return json(404, 'NOT_FOUND');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return await sendStatic(req, res, 'text/css; charset=utf-8', bundle);
      }
      // Hosting과 같은 문서 경로만 공통 HTML로 연결한다.
      const appPage = /^\/(?:demo\/)?(?:search|inventory|manage|settings)\/?$/.test(url.pathname)
        || /^\/demo(?:\/(?:index\.html)?)?$/.test(url.pathname);
      const published = suggestions?.find(url.pathname);
      const file = ['GET', 'HEAD'].includes(req.method) ? published || await findAsset(appPage ? '/index.html' : url.pathname) : null;
      res.setHeader('Content-Security-Policy', localContentSecurityPolicy(url.pathname, file && host, !!file && bonjour));
      if (file) {
        if (published) {
          for (const [name, value] of Object.entries(file.attributes)) res.setHeader(name, value);
          return await sendStatic(req, res, file.type, file.body);
        }
        let body;
        const compressible = !url.pathname.startsWith(suggestionDirectory)
          && /^(?:text\/|application\/(?:json|xml|wasm)|image\/svg\+xml|font\/ttf)/.test(file.type);
        const fingerprinted = pageAssets.vendor.test(url.pathname);
        if (fingerprinted) res.setHeader('Cache-Control', pageAssets.immutable);
        let revalidate = !!suggestions && !fingerprinted && !url.pathname.startsWith(suggestionDirectory);
        if (req.method === 'GET' || compressible || revalidate) {
          if (appPage || url.pathname === '/' || url.pathname === '/index.html') {
            const html = await readFile(file.path, 'utf8');
            // 계정·API 응답과 분리된 공통 앱 문서만 매번 재검증하고 방문 기록 복원을 허용한다.
            if (html.includes('data-page-build="local"')) revalidate = true;
            const local = html.replace(/(<html\b[^>]*\bdata-backend="supabase")/i,
              suggestions || publicPreview ? '$1 data-inquiries-disabled' : '$1 data-local-card-candidates="1" data-inquiries-disabled');
            body = await pages.rewrite(suggestions ? await suggestions.rewrite(local) : await appStyles.rewrite(local));
          } else {
            if (!suggestions && url.pathname === cardWorkerPath) body = await readCardWorker();
            body ??= await readFile(file.path);
          }
        }
        if (compressible || revalidate) return await sendStatic(req, res, file.type, body, { revalidate, compressible });
        return res.writeHead(200, { 'Content-Type': file.type }).end(body);
      }
      const firebaseAsset = req.method==='GET' && firebaseAppCheckAssets.has(url.pathname);
      const photoAuthAsset = req.method === 'GET' && photoAuthAssets.get(url.pathname);
      const photo = req.method === 'POST' && url.pathname === '/api/v2/searchCardByImage';
      const photoCardNames = url.pathname === photoCardNamesPath;
      if (photoCardNames && !localPhotoPreviewHosts.has(req.headers.host)) return json(404, 'NOT_FOUND');
      const legacyImage = parseRequest(url.pathname);
      if (!legacyImage && !firebaseAsset && !photoAuthAsset && url.pathname !== '/healthz' && !url.pathname.startsWith('/api/v2/')) return json(404, 'NOT_FOUND');
      if (req.headers.origin) {
        if (!allowedOrigins.includes(req.headers.origin)) return json(403, 'ORIGIN_DENIED');
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Firebase-AppCheck' }); return res.end();
      }
      if (!['GET', 'POST'].includes(req.method)) return json(405, 'METHOD_NOT_ALLOWED');
      if (url.pathname === imageGrantRoute) {
        if (req.method !== 'POST') return json(405, 'METHOD_NOT_ALLOWED');
        if (!allowsImageRequest(req.headers, origin => allowedOrigins.includes(origin))) return json(403, 'ORIGIN_DENIED');
        const body = JSON.parse(await jsonBody(req, 16384));
        const token = req.headers['x-firebase-appcheck'];
        if (!token) return json(401, 'APPCHECK_REQUIRED');
        const grant = await imageAccess.issue(req, body);
        if (grant.retry) res.setHeader('Retry-After', grant.retry);
        if (!grant.success) return json(grant.status, grant.code);
        // 과거 해시가 남은 화면도 운영의 현재 판본을 요청한다. 경로는 issue에서 검증한 값만 쓴다.
        const paths = body.paths.map(path => path.replace(/\/[a-f0-9]{64}\.webp$/, '.webp'));
        const response = await fetchImpl(productionPhotoOrigin + imageGrantRoute, {
          method:'POST', headers:{ Origin:productionPhotoOrigin, 'Content-Type':'application/json', 'X-Firebase-AppCheck':token },
          body:JSON.stringify({paths}), redirect:'error', signal:AbortSignal.timeout(12000),
        });
        if (response.status !== 200) {
          await response.body?.cancel();
          if (response.status === 429) res.setHeader('Retry-After', response.headers.get('retry-after') || '10');
          return json([401,403,429].includes(response.status) ? response.status : 503, 'ARTWORK_GRANT_UNAVAILABLE');
        }
        const data = await response.json();
        if (data?.success !== true || !Number.isInteger(data.validFor) || data.validFor < 1 || data.validFor > 600 ||
            !Array.isArray(data.urls) || data.urls.length !== paths.length ||
            !data.urls.every((url, i) => typeof url === 'string' && url.startsWith(paths[i]) &&
              /^\?expires=[1-9]\d{9}&sig=[A-Za-z0-9_-]{43}$/.test(url.slice(paths[i].length)))) {
          return json(502, 'INVALID_ARTWORK_URL');
        }
        grant.validFor = Math.min(grant.validFor, data.validFor);
        for (const [index, url] of grant.urls.entries()) {
          remoteGrants.delete(url);
          remoteGrants.set(url, data.urls[index]);
          if (remoteGrants.size > 4096) remoteGrants.delete(remoteGrants.keys().next().value);
        }
        return res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8' }).end(JSON.stringify(grant));
      }
      const imageRoute = url.pathname.startsWith('/api/v2/artwork-sources/');
      if (legacyImage || imageRoute) {
        if (req.method !== 'GET') return json(405, 'METHOD_NOT_ALLOWED');
        res.setHeader('Vary', 'Origin, Referer');
        if (!allowsImageRequest(req.headers, origin => allowedOrigins.includes(origin))) return json(403, 'ORIGIN_DENIED');
        const denied = imageAccess.check(req, url.pathname, url.search);
        if (denied) {
          if (denied.retry) res.setHeader('Retry-After', denied.retry);
          return json(denied.status, denied.code);
        }
        const key = url.pathname + url.search;
        const signed = remoteGrants.get(key);
        if (!signed) return json(403, 'INVALID_ARTWORK_URL');
        if (!allowRemoteImage(req.socket.remoteAddress)) {
          res.setHeader('Retry-After', '60');
          return json(429, 'TOO_MANY_REQUESTS');
        }
        remoteController = new AbortController();
        res.once('close', cancelRemote);
        const remote = await fetchImpl(productionPhotoOrigin + signed, {
          method:'GET', headers:{ Origin:localImageOrigin }, redirect:'error',
          signal:AbortSignal.any([remoteController.signal, AbortSignal.timeout(12000)]),
        });
        const type = url.pathname.endsWith('.json') ? 'application/json' : 'image/webp';
        if (remote.status !== 200 || !remote.body || remote.headers.get('content-type')?.split(';')[0] !== type) {
          await remote.body?.cancel();
          if (remote.status === 403) remoteGrants.delete(key);
          if (remote.status === 429) res.setHeader('Retry-After', remote.headers.get('retry-after') || '10');
          return json([403,404,429].includes(remote.status) ? remote.status : 503, 'ARTWORK_UNAVAILABLE');
        }
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Content-Type', type);
        return await pipeline(Readable.fromWeb(remote.body), res);
      }
      // 검색 준비만 실제 목록 검색과 같은 시험 API로 보낸다. 인증 환경은 계속 로컬에서 처리한다.
      const searchWarmup = req.method === 'GET' && url.pathname === '/api/v2/environment'
        && url.search === '?prepare=search' && !req.headers.authorization;
      if (!searchWarmup && inventory?.handles(url.pathname)) {
        if (url.pathname === '/api/v2/environment') res.setHeader('X-Local-Inventory', '1');
        return inventory.dispatch(req, res);
      }
      const params = url.searchParams;
      const publicRead = req.method === 'GET' && req.headers.authorization === undefined;
      const cardAutocomplete = publicRead && url.pathname === '/api/v2/search' && params.get('mode') === 'autocomplete';
      if (cardAutocomplete && params.get('view') === 'candidates' && params.get('source') === 'local') {
        const query = params.get('q');
        const field = params.get('field') ?? undefined;
        const limit = Number(params.get('limit') ?? '5');
        if (!query || query.length > 100 || (field !== undefined && field !== 'name')
          || !Number.isInteger(limit) || limit < 1 || limit > 25
          || (params.get('after') ?? '0') !== '0') return json(400, 'INVALID_QUERY');
        const cancelled = () => req.aborted || res.destroyed;
        const suggestions = await localCardCandidates(query, field, limit, cancelled);
        if (cancelled()) return;
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ success: true, suggestions }));
      }
      if (photoCardNames && req.method !== 'POST') return json(405, 'METHOD_NOT_ALLOWED');
      if (url.pathname === '/api/v2/notices') {
        if (req.method !== 'GET') return json(405, 'METHOD_NOT_ALLOWED');
        const value = await readPublicNotices(fetchImpl);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(value));
      }
      const headers = { Accept: req.headers.accept || 'application/json' };
      if (!firebaseAsset && !photoAuthAsset && !photo && !photoCardNames && req.headers.authorization) headers.Authorization = req.headers.authorization;
      const membership=/^\/api\/v2\/membership\/(discord|youtube)\/(start|verify)$/.test(url.pathname);
      if ((photo || membership || ['/api/v2/searchDeck','/api/v2/getDeckCards',registrationCatalogPath,'/api/v2/catalog/inventory-batches','/api/v2/registration','/api/v2/checkSheet','/api/v2/clearUserData'].includes(url.pathname)) && req.headers['x-firebase-appcheck']) {
        headers['X-Firebase-AppCheck']=req.headers['x-firebase-appcheck'];
      }
      const limit = { '/api/v2/migrateFromData':8*1024*1024, '/api/v2/searchCardByImage':2*1024*1024,
        '/api/v2/inventory/add-batch':256*1024 }[url.pathname] || 16384;
      const body = req.method === 'POST' ? await jsonBody(req, limit) : undefined;
      if (photoCardNames) {
        const { locale, cids, ...extra } = JSON.parse(body);
        if (typeof locale !== 'string' || !Array.isArray(cids) || Object.keys(extra).length) return json(400, 'INVALID_COMMAND');
      }
      if (body) {
        headers['Content-Type'] = 'application/json';
        // 들어오는 Origin은 위에서 검사하고, 고정 시험 API의 기존 Origin 계약으로 전달한다.
        if (!photoCardNames) headers.Origin = photo ? productionPhotoOrigin : previewRequestOrigin;
      }
      // Hosting은 /api/**만 원격 API로 제공하므로 health는 공개 환경 경로로 확인한다.
      const upstreamPath = photoCardNames ? registrationCatalogPath : photoAuthAsset || (searchWarmup || url.pathname === '/healthz' ? '/api/v2/environment' : url.pathname + (firebaseAsset||photo?'':url.search));
      remoteController = new AbortController();
      remoteDeadline = setTimeout(() => remoteController.abort(new DOMException('Preview API timeout', 'TimeoutError')), photo?45000:25000);
      res.once('close', cancelRemote);
      const packDetail = req.method === 'GET' && /^\/api\/v2\/packs\/[a-z0-9-]{1,40}\/cards$/i.test(url.pathname);
      const packLookup = url.pathname === '/api/v2/packs'
        || /^\/api\/v2\/packs\/[a-z0-9-]{1,40}\/cids$/i.test(url.pathname);
      const directPublicRead = publicRead && (packLookup || packDetail || url.pathname === '/api/v2/packs/suggestions' || cardAutocomplete);
      const destination = firebaseAsset ? firebaseAuthOrigin
        : photo || photoAuthAsset ? productionPhotoOrigin
          : directPublicRead || photoCardNames ? previewOrigin : upstreamOrigin;
      const upstreamUrl = new URL(upstreamPath, destination);
      const encodedJson=photoCardNames || packDetail || (req.method==='POST' && [registrationCatalogPath,'/api/v2/catalog/inventory-batches'].includes(url.pathname))
        || (req.method==='GET' && ['/api/v2/bootstrap','/api/v2/registration'].includes(url.pathname));
      const forwardEncoding = encodedJson || firebaseAsset || photoAuthAsset;
      if (forwardEncoding) {
        headers['Accept-Encoding'] = req.headers['accept-encoding'] || 'identity';
        res.appendHeader('Vary', 'Accept-Encoding');
      }
      if (cardAutocomplete) {
        traceId = randomUUID();
        headers['X-Preview-Trace-Id'] = traceId;
        upstreamStarted = timeMark();
      }
      const upstream = forwardEncoding
        ? await fetchEncodedImpl(upstreamUrl, { method:req.method,headers,body,signal:remoteController.signal })
        : await fetchImpl(upstreamUrl, {
          method: req.method, headers, body, redirect: 'manual', signal: remoteController.signal,
        });
      if (traceId) upstreamHeaders = timeMark();
      // 응답 헤더를 기다리는 동안 브라우저가 떠났다면 스트림을 연결하지 않는다.
      if (res.destroyed || remoteController.signal.aborted) {
        await upstream.body?.cancel().catch(() => {}); return;
      }
      if (upstream.status >= 300 && upstream.status < 400) {
        await upstream.body?.cancel(); return json(502, 'PREVIEW_API_REDIRECT');
      }
      const responseHeaders = ['content-type', 'cache-control', 'server-timing'];
      if (forwardEncoding) responseHeaders.push('content-encoding', 'content-length');
      for (const name of responseHeaders) {
        const value = upstream.headers.get(name); if (value) res.setHeader(name, value);
      }
      writeHeaders(upstream.status);
      if (!upstream.body) return res.end();
      const source = Readable.fromWeb(upstream.body);
      // 취소 직후 pipeline 정리가 끝난 뒤 발생하는 스트림 오류도 요청 안에서 처리한다.
      source.on('error', () => {});
      await pipeline(source, res, { signal: remoteController.signal });
    } catch (error) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      return json(error.status || 502, error.message === 'NOTICE_UNAVAILABLE' ? 'NOTICE_UNAVAILABLE' : error.status ? 'INVALID_COMMAND' : 'PREVIEW_API_UNAVAILABLE');
    } finally {
      clearTimeout(remoteDeadline);
      res.removeListener('close', cancelRemote);
      remoteController?.abort();
    }
  };
  const server = tlsOptions ? https.createServer(tlsOptions, handleRequest) : http.createServer(handleRequest);
  server.headersTimeout = 15000;
  server.requestTimeout = 20000;
  if (!suggestions) server.once('listening', () => { void findStartupIndex('br, gzip').catch(() => {}); });
  return { server, close: async () => {
    await new Promise(resolve => server.close(resolve));
    await inventory?.close();
  } };
}

async function start() {
  const { readFileSync } = require('node:fs');
  const tlsOptions = process.env.TRANSITION_LOCAL_HTTPS === '1'
    ? { key: readFileSync('/tls/server.key'), cert: readFileSync('/tls/server.pem'), minVersion: 'TLSv1.2' }
    : undefined;
  const webRoot = process.env.TRANSITION_WEB_ROOT || '/app/web';
  const suggestions = process.env.TRANSITION_LOCAL_PUBLISHED_INDEX === '1'
    ? await require('./local-suggestions.cjs').prepareSuggestions(webRoot, cardWorkerSources, assetSignature) : undefined;
  const app = createLocalPreview({ tlsOptions, webRoot, suggestions });
  app.server.listen(Number(process.env.PORT || 8080), '0.0.0.0', () => process.stdout.write('로컬 UI · Supabase 시험 API 연결 준비 완료\n'));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => app.close().then(() => process.exit(0)));
}
if (require.main === module) void start();
module.exports = { createLocalPreview, previewOrigin };
