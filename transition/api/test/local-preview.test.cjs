'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { gzipSync,brotliCompressSync } = require('node:zlib');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createLocalPreview, previewOrigin } = require('../local-preview.cjs');

async function fixture(t, fetchImpl = async () => Response.json({ success: true }), fetchEncodedImpl = fetchImpl, upstreamOrigin = previewOrigin, options = {}) {
  const webRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-local-preview-'));
  await fs.writeFile(path.join(webRoot, 'index.html'), '<main>최신 로컬 UI</main>');
  await fs.mkdir(path.join(webRoot, 'styles'));
  await fs.writeFile(path.join(webRoot, 'styles/example.css'), 'body { color: red; }');
  const requests = [];
  const traces = [];
  const capture = transport => (url, options) => { requests.push({ url, options }); return transport(url, options); };
  const app = createLocalPreview({ ...options, webRoot, upstreamOrigin, fetchImpl: capture(fetchImpl), fetchEncodedImpl: capture(fetchEncodedImpl),
    logAutocompleteTiming: entry => traces.push(entry) });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await app.close(); await fs.rm(webRoot, { recursive: true, force: true }); });
  return { ...app, webRoot, requests, traces, origin: 'http://127.0.0.1:' + app.server.address().port };
}

test('화면 파일은 내용별로 캐시하고 공통 HTML은 재검증하며 미등록 경로는 저장하지 않는다', async t => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.webRoot, 'i18n/messages'), {recursive:true});
  const js = path.join(f.webRoot, 'example.js');
  await fs.writeFile(js, 'const value = 1;');
  await fs.writeFile(path.join(f.webRoot, 'index.html'),
    '<html data-page-build="local"><script id="page-dictionaries" type="application/json">{}</script>' +
    '<link rel="preload" as="script" href="/example.js?v=1"><script src="example.js?v=1"></script>' +
    '<script src="/__/firebase/init.js"></script><link rel="stylesheet" href="styles/example.css?v=a">');
  async function readPage(route) {
    const response = await fetch(f.origin + route);
    assert.equal(response.headers.get('cache-control'), 'no-cache');
    const etag = response.headers.get('etag');
    assert.ok(etag);
    const unchanged = await fetch(f.origin + route, { headers: { 'If-None-Match': etag } });
    assert.equal(unchanged.status, 304);
    const html = await response.text();
    const src = html.match(/src="(\/_page\/[a-f0-9]{24}\/example.js)"/)[1];
    assert.ok(html.includes('href="' + src + '"'));
    assert.ok(html.includes('src="/__/firebase/init.js"'));
    return [src, html.match(/href="(\/_page\/[a-f0-9]{24}\/styles\/example.css)"/)[1]];
  }
  const first = await readPage('/');
  assert.deepEqual(await readPage('/manage?tab=add'), first);
  const asset = await fetch(f.origin + first[0]);
  assert.match(asset.headers.get('cache-control'), /immutable/);
  assert.equal(await asset.text(), 'const value = 1;');
  await fs.writeFile(js, 'const value = 22;');
  const next = await readPage('/inventory');
  assert.notEqual(next[0], first[0]);
  assert.equal(next[1], first[1]);
  assert.equal(await (await fetch(f.origin + next[0])).text(), 'const value = 22;');
  assert.equal(await (await fetch(f.origin + first[0])).text(), 'const value = 1;');
  const missing = await fetch(f.origin + first[0].replace('example.js', 'other.js'));
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
});

test('로컬에서는 문의 화면에 비활성 표시를 전달하고 조회와 제출을 중계하지 않는다', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.webRoot, 'index.html'), '<html data-backend="supabase"><script src="inquiries.js" defer></script></html>');
  const html = await (await fetch(f.origin)).text();
  assert.match(html, /data-inquiries-disabled/);
  assert.match(html, /src="inquiries.js"/);
  for (const suffix of ['', '/status', '/confirm', '?all=1', '%2Fstatus']) {
    for (const method of ['GET', 'POST']) {
      assert.equal((await fetch(f.origin + '/api/v2/inquiries' + suffix, { method })).status, 404);
    }
  }
  assert.equal(f.requests.length, 0);
});

test('로컬 자산을 그대로 제공하고 DB 연결·원격 요청 없이 시작한다', async t => {
  const f = await fixture(t, () => { throw Error('원격 자산 요청 금지'); });
  const response = await fetch(f.origin + '/?version=latest');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '<main>최신 로컬 UI</main>');
  assert.match(response.headers.get('content-security-policy'), /connect-src [^;]*'self'/);
  assert.equal(f.requests.length, 0);
});

test('정적 응답은 압축 선호도와 HEAD를 처리하고 같은 경로의 편집도 즉시 반영한다', async t => {
  const f = await fixture(t);
  const file = path.join(f.webRoot, 'example.js');
  const original = 'const example = "한글";';
  await fs.writeFile(file, original);
  const get = (accept, method = 'GET') => fetch(f.origin + '/example.js', {
    method, headers: { 'Accept-Encoding': accept }
  });
  for (const [accept, encoding] of [['gzip, br','br'], ['br;q=0.3, gzip','gzip'],
    ['br;q=0, *;q=1','gzip'], ['identity',null], ['br;q=0, gzip;q=0',null]]) {
    const response = await get(accept);
    assert.equal(response.headers.get('content-encoding'), encoding);
    assert.equal(response.headers.get('vary'), 'Accept-Encoding');
    assert.equal(await response.text(), original);
    const head = await get(accept, 'HEAD');
    assert.equal(head.headers.get('content-encoding'), encoding);
    assert.equal(head.headers.get('content-length'), response.headers.get('content-length'));
    assert.equal(await head.text(), '');
  }
  const edited = original.replace('한글', '수정');
  await fs.writeFile(file, edited);
  assert.equal(await (await get('br')).text(), edited);
  for (const ext of ['ttf','svg','wasm','woff2','png']) {
    await fs.writeFile(path.join(f.webRoot, 'sample.' + ext), 'sample');
    const response = await fetch(f.origin + '/sample.' + ext, { headers: {'Accept-Encoding':'br'} });
    assert.equal(response.headers.get('content-encoding'), ['woff2','png'].includes(ext) ? null : 'br');
    assert.equal(await response.text(), 'sample');
  }
});

test('공개 Firebase SDK는 상류의 압축 바이트와 헤더를 보존한다', async t => {
  const data = gzipSync('sdk');
  const f = await fixture(t, () => assert.fail('자동 해제 경로'), (_, {headers}) => {
    assert.equal(headers['Accept-Encoding'], 'gzip');
    return new Response(data, {headers:{'Content-Encoding':'gzip','Content-Length':String(data.length)}});
  });
  const response = await fetch(f.origin + '/__/firebase/13.0.0/firebase-auth-compat.js', {headers:{'Accept-Encoding':'gzip'}});
  assert.equal(response.headers.get('content-encoding'), 'gzip');
  assert.equal(response.headers.get('content-length'), String(data.length));
  assert.equal(await response.text(), 'sdk');
});

test('앱 초기 스타일은 적용 순서와 편집 내용을 보존하며 묶어서 전송한다', async t => {
  const f = await fixture(t, () => { throw Error('원격 자산 요청 금지'); });
  const markup = '<!-- local-preview:styles -->\n'
    + '<link rel="stylesheet" href="styles/example.css?v=1">\n'
    + '<link href="/styles/second.css" rel="stylesheet">\n<!-- /local-preview:styles -->';
  await fs.writeFile(path.join(f.webRoot, 'index.html'), markup);
  const second = path.join(f.webRoot, 'styles/second.css');
  await fs.writeFile(second, 'body { color: blue; }');
  const extract = html => html.match(/href="([^"]+)"/)[1];
  const first = extract(await (await fetch(f.origin)).text());
  assert.match(first, /^\/styles\/local-preview-[a-f0-9]{20}\.css$/);
  const stylesheet = await fetch(f.origin + first, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(stylesheet.headers.get('content-encoding'), 'gzip');
  const br = await fetch(f.origin + first, { headers: { 'accept-encoding': 'br, gzip' } });
  assert.equal(br.headers.get('content-encoding'), 'br');
  assert.equal(await br.text(), 'body { color: red; }\nbody { color: blue; }');
  assert.equal(await stylesheet.text(), 'body { color: red; }\nbody { color: blue; }');
  await fs.writeFile(second, 'body { color: green; }');
  const changed = extract(await (await fetch(f.origin + '/index.html')).text());
  assert.notEqual(changed, first);
  assert.match(await (await fetch(f.origin + changed)).text(), /green/);
  assert.match(await (await fetch(f.origin + first)).text(), /blue/);
  await fs.writeFile(second, '@import "./third.css";');
  assert.equal(await (await fetch(f.origin)).text(), markup);
});

test('5005 전체 색인 응답은 브라우저 압축을 협상하고 매니페스트가 바뀌면 새 파일을 읽는다', async t => {
  const f = await fixture(t, () => { throw Error('원격 자산 요청 금지'); });
  const directory = path.join(f.webRoot, '_local-card-suggestions');
  await fs.mkdir(directory);
  const asset = f.origin + '/_local-card-suggestions/startup-index';
  const publish = async (id, payload) => {
    const indexColumns = `index-columns-${id.repeat(20)}.txt`;
    await fs.writeFile(path.join(directory, indexColumns), gzipSync(payload));
    await fs.writeFile(path.join(directory, indexColumns.replace('index-columns-', 'index-columns-br-')), brotliCompressSync(payload));
    await fs.writeFile(path.join(directory, 'manifest.json'), JSON.stringify({ indexColumns }));
    return indexColumns;
  };
  const first = await publish('a', '공개 카드 색인');
  let response = await fetch(asset, { headers: { 'accept-encoding': 'br, gzip' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-encoding'), 'br');
  assert.equal(response.headers.get('vary'), 'Accept-Encoding');
  assert.equal(response.headers.get('x-ygo-suggestion-index'), first);
  assert.equal(await response.text(), '공개 카드 색인');
  const etag = response.headers.get('etag');
  response = await fetch(asset, { headers: { 'accept-encoding': 'br, gzip', 'if-none-match': etag } });
  assert.equal(response.status, 304);
  response = await fetch(asset, { headers: { 'accept-encoding': 'br;q=0, gzip' } });
  assert.equal(response.headers.get('content-encoding'), 'gzip');
  assert.equal(await response.text(), '공개 카드 색인');
  const second = await publish('b', '갱신된 색인');
  response = await fetch(asset, { headers: { 'accept-encoding': 'br', 'if-none-match': etag } });
  assert.equal(response.headers.get('x-ygo-suggestion-index'), second);
  assert.equal(await response.text(), '갱신된 색인');
  assert.equal(f.requests.length, 0);
});

test('우선 후보 gzip 파일의 원본 바이트를 보내고 ETag로 재검증한다', async t => {
  const f = await fixture(t, () => { throw Error('원격 자산 요청 금지'); });
  const directory = path.join(f.webRoot, '_local-card-suggestions');
  await fs.mkdir(directory);
  const file = path.join(directory, 'priority-gzip.txt');
  const asset = f.origin + '/_local-card-suggestions/priority-gzip.txt';
  const publish = async content => {
    await fs.writeFile(file + '.tmp', content);
    await fs.rename(file + '.tmp', file);
  };
  await fs.writeFile(path.join(directory, 'manifest.json'), '{}');
  const initialBody = gzipSync('AAAA');
  await publish(initialBody);

  const initial = await fetch(asset, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get('content-encoding'), null);
  assert.equal(initial.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(initial.headers.get('cache-control'), 'no-cache');
  assert.deepEqual(Buffer.from(await initial.arrayBuffer()), initialBody);
  const etag = initial.headers.get('etag');
  assert.ok(etag);

  await publish(initialBody);
  const unchanged = await fetch(asset, { headers: { 'if-none-match': `"older", W/${etag}` } });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.get('etag'), etag);
  assert.equal(unchanged.headers.get('cache-control'), 'no-cache');
  assert.equal(await unchanged.text(), '');

  const head = await fetch(asset, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('etag'), etag);
  assert.equal(head.headers.get('content-length'), String(initialBody.length));
  assert.equal(await head.text(), '');
  assert.equal((await fetch(asset, { method: 'HEAD', headers: { 'if-none-match': etag } })).status, 304);

  const changedBody = gzipSync('BBBB');
  assert.equal(changedBody.length, initialBody.length);
  await publish(changedBody);
  const changed = await fetch(asset, { headers: { 'if-none-match': etag } });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get('etag'), etag);
  assert.deepEqual(Buffer.from(await changed.arrayBuffer()), changedBody);
  assert.equal((await fetch(f.origin + '/_local-card-suggestions/manifest.json')).headers.get('cache-control'), 'no-store');
  assert.equal(f.requests.length, 0);
});

test('대체 카드 조회는 같은 매니페스트에서 나중에 제공되거나 교체된 우선 후보를 읽는다', async t => {
  const f = await fixture(t, () => { throw Error('시험 API 요청 금지'); });
  const publicSource = process.env.TRANSITION_WEB_ROOT || path.resolve(__dirname, '../../../public');
  const modules = [
    'card-name-autocomplete.js',
    'card-suggestion-index-data.js',
    'vendor/ui/1c892e8a26f8b37e51cd118e4cc61d864de6e4fc1f1df5d3386bdfe5277a0b7f.js',
  ];
  for (const module of modules) {
    const target = path.join(f.webRoot, module);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(path.join(publicSource, module), target);
  }
  const directory = path.join(f.webRoot, '_local-card-suggestions');
  await fs.mkdir(directory);
  const manifest = {
    version: 4, priority: 1, hot: 'hot-fixture.txt', prefix: 'prefix-fixture.txt',
    counts: { names: 1, numbers: 1, hot: 1, prefix: 0 },
  };
  await fs.writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
  const endpoint = new URL('/api/v2/search?mode=autocomplete&view=candidates&source=local', f.origin);
  endpoint.searchParams.set('q', '블랙 맺');
  const query = async () => (await (await fetch(endpoint)).json()).suggestions;
  assert.equal(await query(), null);

  const file = path.join(directory, 'priority-gzip.txt');
  const publish = async snapshot => {
    await fs.writeFile(file + '.tmp', gzipSync(JSON.stringify(snapshot)));
    await fs.rename(file + '.tmp', file);
  };
  await publish({ version: 1 });
  assert.equal(await query(), null);
  const snapshot = {
    version: 1, hot: manifest.hot, prefix: manifest.prefix, queries: { 블랙맺: 0 },
    rows: [[0, '블랙 매지션', 1, 0]], groups: [[0, 0, 0]], lists: [[0]],
  };
  await publish(snapshot);
  assert.deepEqual(await query(), [{ type: 'name', value: '블랙 매지션', cid: '1' }]);
  await publish({ ...snapshot, rows: [[0, '블랙 매지션 걸', 2, 0]] });
  assert.deepEqual(await query(), [{ type: 'name', value: '블랙 매지션 걸', cid: '2' }]);
  assert.equal(f.requests.length, 0);
});

test('공개 고지 Markdown은 원본 바이트를 제공하고 비공개 경로는 차단한다', async t => {
  const f = await fixture(t);
  const content = '# 공개 고지\n';
  for (const folder of ['legal', 'private', 'docs']) {
    await fs.mkdir(path.join(f.webRoot, folder));
    await fs.writeFile(path.join(f.webRoot, folder, 'notice.md'), content);
  }
  const notice = await fetch(f.origin + '/legal/notice.md');
  assert.equal(notice.status, 200);
  assert.equal(notice.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(await notice.text(), content);
  for (const folder of ['private', 'docs']) assert.equal((await fetch(f.origin + `/${folder}/notice.md`)).status, 404);
  assert.equal(f.requests.length, 0);
});

test('5005의 로컬 사진 검출 워커에만 실행 권한과 정책 버전을 부여한다', async t => {
  const f = await fixture(t, undefined, undefined, undefined, { allowedOrigins: ['https://example.local:5005'] });
  const workers = [
    ['/photo-card-model-worker.js', "script-src 'self' 'wasm-unsafe-eval'"],
    ['/photo-card-worker.js', "script-src 'self' 'unsafe-eval'"],
  ];
  await fs.mkdir(path.join(f.webRoot, 'i18n/messages'), { recursive: true });
  await fs.mkdir(path.join(f.webRoot, 'vendor'));
  for (const name of ['opencv.js', 'ort.min.js']) await fs.writeFile(path.join(f.webRoot, 'vendor', name), '');
  await fs.writeFile(path.join(f.webRoot, 'photo-card-worker.js'), "importScripts('vendor/opencv.js')");
  await fs.writeFile(path.join(f.webRoot, 'photo-card-model-worker.js'), "importScripts('vendor/ort.min.js')");
  await fs.writeFile(path.join(f.webRoot, 'index.html'),
    '<html data-page-build="local"><script id="page-dictionaries" type="application/json">{}</script>' +
    workers.map(([name]) => `<script src="${name}"></script>`).join('') +
    '<script src="/vendor/opencv.js"></script>');
  const html = await (await fetch(f.origin)).text();
  const hashed = name => Array.from(html.matchAll(/src="([^"]+)"/g), m => m[1])
    .find(url => url.startsWith('/_page/') && url.split('?')[0].endsWith(name));
  assert.doesNotMatch(hashed('/vendor/opencv.js'), /[?]/);
  for (const [pathname] of workers) assert.ok(hashed(pathname).endsWith('?policy=5005-v1'));
  const scriptPolicy = async (pathname, host) => {
    const response = await new Promise((resolve, reject) => {
      const request = http.request(new URL(pathname, f.origin), { method: 'HEAD', headers: { host } }, resolve);
      request.once('error', reject);
      request.end();
    });
    response.resume();
    assert.equal(response.statusCode, 200);
    return response.headers['content-security-policy'].match(/script-src [^;]+/)[0];
  };
  for (const hostname of ['localhost', '127.0.0.1']) {
    const host = `${hostname}:5005`;
    assert.doesNotMatch(await scriptPolicy('/', host), /unsafe-eval/);
    assert.doesNotMatch(await scriptPolicy(hashed('/vendor/opencv.js'), host), /unsafe-eval/);
    for (const [pathname, expected] of workers) {
      assert.equal(await scriptPolicy(pathname + '?v=2', host), expected);
      assert.equal(await scriptPolicy(hashed(pathname), host), expected);
    }
  }
  for (const [pathname] of workers) {
    for (const host of ['localhost:5060', 'example.local:5005']) {
      assert.doesNotMatch(await scriptPolicy(pathname, host), /unsafe-eval/);
      assert.doesNotMatch(await scriptPolicy(hashed(pathname), host), /unsafe-eval/);
    }
  }
});

test('검색 준비는 검색과 동일한 시험 서버의 공개 환경만 요청한다', async t => {
  const saved = { TRANSITION_LOCAL_INVENTORY: process.env.TRANSITION_LOCAL_INVENTORY, TRANSITION_ENV: process.env.TRANSITION_ENV };
  process.env.TRANSITION_LOCAL_INVENTORY = '1';
  process.env.TRANSITION_ENV = 'local';
  let f;
  try {
    f = await fixture(t, undefined, undefined, 'https://firebase-login---ygo-supabase-transition-e4pt3uwcya-du.a.run.app');
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  const local = await fetch(f.origin + '/api/v2/environment');
  assert.equal(local.headers.get('X-Local-Inventory'), '1');
  assert.equal(f.requests.length, 0);
  await fetch(f.origin + '/api/v2/environment?prepare=search', {headers: {cookie:'fixture', 'x-firebase-appcheck':'fixture'}});
  await fetch(f.origin + '/api/v2/search?q=test');
  const [warmup, search] = f.requests;
  assert.equal(warmup.url.href, search.url.origin + '/api/v2/environment');
  assert.deepEqual(Object.keys(warmup.options.headers), ['Accept']);
});

test('검색·health 요청은 고정 시험 API로만 연결한다', async t => {
  const f = await fixture(t, () => Response.json({ success:true, environment:'preview' }));
  for (const endpoint of ['/api/v2/search?q=%ED%91%B8%EB%A5%B8&locale=ko', '/api/v2/cards/4007', '/healthz']) {
    const response = await fetch(f.origin + endpoint);
    assert.equal(response.status, 200); assert.equal((await response.json()).success, true);
    const request = f.requests.at(-1);
    assert.equal(request.url.origin, previewOrigin);
    assert.equal(request.url.pathname + request.url.search, endpoint === '/healthz' ? '/api/v2/environment' : endpoint);
    assert.equal(request.options.redirect, 'manual'); assert.ok(request.options.signal instanceof AbortSignal);
  }
});

test('기존 인증 응답을 유지하고 요청 본문·Authorization만 전달한다', async t => {
  const f = await fixture(t, () => Response.json({ success: false, code: 'UNAUTHORIZED' }, { status: 401 }));
  const body = JSON.stringify({ theme: 'dark' });
  const response = await fetch(f.origin + '/api/v2/preferences', { method: 'POST', headers: {
    'Content-Type': 'application/json', Origin: 'http://localhost:5005', Authorization: 'Bearer test-only', Cookie: 'private=test-only',
  }, body });
  assert.equal(response.status, 401); assert.equal((await response.json()).code, 'UNAUTHORIZED');
  const request = f.requests[0];
  assert.equal(request.options.headers.Authorization, 'Bearer test-only');
  assert.equal(request.options.headers.Origin, 'https://ygo-synapse--supabase-transition-k3pcjmzo.web.app');
  assert.equal(request.options.headers.Cookie, undefined);
  assert.equal(request.options.headers.Host, undefined);
  assert.equal(request.options.body.toString(), body);
  assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:5005');
});

test('공개 자동완성 GET의 Cloud Run 단계만 요청 ID로 기록한다', async t => {
  const f = await fixture(t, async () => {
    await delay(12);
    return Response.json({ success: true, cards: [] }, { headers: { 'Server-Timing': 'api;dur=5.0' } });
  });
  const endpoint = '/api/v2/search?q=%EB%B8%94%EB%9E%99&locale=ko&after=0&limit=5&mode=autocomplete';
  const origin = 'http://localhost:5005';
  const response = await fetch(f.origin + endpoint, { headers: { Origin: origin, Cookie: 'test=only' } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, cards: [] });
  assert.equal(response.headers.get('server-timing'), 'api;dur=5.0');
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.equal(f.requests[0].url.href, 'https://ygo-supabase-transition-271248187848.asia-northeast3.run.app' + endpoint);
  assert.deepEqual(f.requests[0].options.headers, { Accept: '*/*', 'X-Preview-Trace-Id':response.headers.get('x-preview-trace-id') });
  const authenticated = await fetch(f.origin + endpoint, { headers: { Authorization: 'Bearer test-only' } });
  assert.equal(authenticated.headers.get('x-preview-trace-id'), null);
  assert.equal(f.requests[1].url.origin, previewOrigin);
  assert.equal(f.requests[1].options.headers.Authorization, 'Bearer test-only');
  const post = await fetch(f.origin + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(post.headers.get('x-preview-trace-id'), null);
  assert.equal(f.requests[2].url.origin, previewOrigin);
  assert.equal(f.traces.length, 1);
  const [timing] = f.traces;
  assert.match(timing.traceId, /^[0-9a-f-]{36}$/);
  assert.equal(response.headers.get('x-preview-trace-id'), timing.traceId);
  assert.ok(timing.receivedAt <= timing.upstreamStartedAt);
  assert.ok(timing.upstreamStartedAt <= timing.upstreamHeadersAt);
  assert.ok(timing.upstreamHeadersAt <= timing.headersSentAt);
  assert.ok(timing.upstreamWaitMs >= 10);
  assert.doesNotMatch(JSON.stringify(timing), /블랙|%EB%B8%94|test-only|cookie|\/api\/v2/i);
});

test('자동완성의 헤더 시각은 원격 본문이 지연돼도 먼저 기록한다', async t => {
  let sendBody;
  const f = await fixture(t, () => new Response(new ReadableStream({
    start(controller) {
      sendBody = () => {
        controller.enqueue(new TextEncoder().encode('{"cards":[]}'));
        controller.close();
      };
    },
  })));
  const response = await fetch(f.origin + '/api/v2/search?mode=autocomplete&q=Q', {
    signal: AbortSignal.timeout(2000),
  });
  assert.ok(response.headers.get('x-preview-trace-id'));
  const receivedHeadersAt = Date.now();
  sendBody();
  assert.deepEqual(await response.json(), { cards: [] });
  assert.ok(f.traces[0].headersSentAt <= receivedHeadersAt);
});

test('공개 팩 GET과 인증 요청을 시험 API에 연결한다', async t => {
  const f = await fixture(t);
  for (const endpoint of [
    '/api/v2/packs/suggestions?q=%EC%BB%AC%EB%A0%89%EC%85%98',
    '/api/v2/packs/20/cards?locale=ko',
    '/api/v2/packs?name=TEST',
    '/api/v2/packs/20/cids?locale=ko',
  ]) {
    assert.equal((await fetch(f.origin + endpoint, { headers: { Cookie: 'test=only' } })).status, 200);
    const direct = f.requests.at(-1);
    assert.equal(direct.url.href, 'https://ygo-supabase-transition-271248187848.asia-northeast3.run.app' + endpoint);
    assert.equal(direct.options.headers.Authorization, undefined);
    assert.equal(direct.options.headers.Cookie, undefined);
    await fetch(f.origin + endpoint, { headers: { Authorization: 'Bearer test-only' } });
    const authenticated = f.requests.at(-1);
    assert.equal(authenticated.url.origin, previewOrigin);
    assert.equal(authenticated.options.headers.Authorization, 'Bearer test-only');
    await fetch(f.origin + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(f.requests.at(-1).url.origin, previewOrigin);
  }
});

test('팩 상세는 브라우저가 허용한 gzip 본문과 헤더를 그대로 전달한다', async t => {
  const payload = JSON.stringify({ cards: [{ cid: '20' }, { cid: '10' }] });
  const zipped = gzipSync(payload);
  const f = await fixture(t, () => { throw Error('자동 압축 해제 경로 사용 금지'); }, (_, { headers }) => {
    const gzip = headers['Accept-Encoding'] === 'gzip';
    return new Response(gzip ? zipped : payload, { headers: {
      'Content-Type': 'application/json',
      ...(gzip ? { 'Content-Encoding': 'gzip', 'Content-Length': String(zipped.length) } : {}),
    } });
  });
  const get = encoding => new Promise((resolve, reject) => {
    const headers = { Origin: 'http://localhost:5005' };
    if (encoding) headers['Accept-Encoding'] = encoding;
    http.get(f.origin + '/api/v2/packs/20/cards?locale=ko', { headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status:res.statusCode, headers:res.headers, body:Buffer.concat(chunks) }));
      res.on('error', reject);
    }).on('error', reject);
  });
  const compressed = await get('gzip');
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers['content-encoding'], 'gzip');
  assert.equal(compressed.headers['content-length'], String(zipped.length));
  assert.match(compressed.headers.vary, /Origin,\s*Accept-Encoding/i);
  assert.deepEqual(compressed.body, zipped);
  const identity = await get();
  assert.equal(identity.status, 200);
  assert.equal(identity.headers['content-encoding'], undefined);
  assert.equal(identity.body.toString(), payload);
  assert.equal(f.requests[1].options.headers['Accept-Encoding'], 'identity');
});

test('카탈로그 POST와 가입 GET은 App Check 및 압축 본문·길이·Origin을 보존한다',async t=>{
 const payload=Buffer.from(JSON.stringify({success:true,groups:[{index:0,cards:[{cid:'1',name:'합성'.repeat(1000)}]}]}));
 const f=await fixture(t,()=>{throw Error('자동 압축 해제 경로 사용 금지');},(_,options)=>{
  const encoding=options.headers['Accept-Encoding'];
  const body=encoding==='gzip'?gzipSync(payload):encoding==='br'?brotliCompressSync(payload):payload;
  return new Response(body,{headers:{'Content-Type':'application/json','Cache-Control':'no-store','Content-Length':String(body.length),...(encoding!=='identity'?{'Content-Encoding':encoding}:{})}});
 });
 const send=(path,method,encoding)=>new Promise((resolve,reject)=>{
  const body=method==='POST'?JSON.stringify({locale:'ko',groups:[{index:0,cids:['1'] }]}):undefined;
  const request=http.request(f.origin+path,{method,headers:{Origin:'http://localhost:5005','X-Firebase-AppCheck':'synthetic-check','Accept-Encoding':encoding,
   Authorization:'Bearer synthetic-user',...(body?{'Content-Type':'application/json'}:{})}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({headers:res.headers,body:Buffer.concat(chunks),status:res.statusCode}));res.on('error',reject);});
  request.on('error',reject);request.end(body);
 });
 for(const [path,method] of [['/api/v2/catalog/inventory-batches','POST'],['/api/v2/catalog/registration','POST'],['/api/v2/registration?includeUserData=true','GET']]){
  for(const encoding of ['identity','gzip','br']){
   const response=await send(path,method,encoding),outbound=f.requests.at(-1);
   assert.equal(response.status,200);assert.equal(outbound.url.origin,previewOrigin);assert.equal(outbound.options.method,method);
   assert.equal(outbound.options.headers['X-Firebase-AppCheck'],'synthetic-check');assert.equal(outbound.options.headers.Authorization,'Bearer synthetic-user');
   assert.equal(outbound.options.headers['Accept-Encoding'],encoding);assert.equal(response.headers['content-length'],String(response.body.length));
   assert.equal(response.headers['cache-control'],'no-store');assert.match(response.headers.vary,/Origin,\s*Accept-Encoding/i);
   const expected=encoding==='gzip'?gzipSync(payload):encoding==='br'?brotliCompressSync(payload):payload;
   assert.deepEqual(response.body,expected);assert.equal(response.headers['content-encoding'],encoding==='identity'?undefined:encoding);
   if(method==='POST')assert.deepEqual(JSON.parse(outbound.options.body.toString()),{locale:'ko',groups:[{index:0,cids:['1']}]});
  }
 }
});

test('실제 HTTPS 압축 전송기는 POST 본문을 보내고 자동 압축 해제를 하지 않는다',async t=>{
 const https=require('node:https'),{Writable,Readable}=require('node:stream');let sent;
 const zipped=gzipSync(Buffer.from('{"success":true}'));
 t.mock.method(https,'request',(url,options,callback)=>{
  const chunks=[];const request=new Writable({write(chunk,_encoding,done){chunks.push(chunk);done();},final(done){
   sent={url,options,body:Buffer.concat(chunks)};
   const response=Readable.from([zipped]);response.statusCode=200;response.headers={'content-type':'application/json','content-encoding':'gzip','content-length':String(zipped.length)};
   callback(response);done();
  }});return request;
 });
 const app=createLocalPreview({webRoot:require('node:path').join(__dirname,'../../../public')});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));t.after(()=>app.close());
 const body=JSON.stringify({groups:[{index:0,cids:['1']}]});
 const response=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/v2/catalog/inventory-batches',{method:'POST',headers:{'Content-Type':'application/json','X-Firebase-AppCheck':'synthetic-check','Accept-Encoding':'gzip'},body});
 assert.deepEqual(await response.json(),{success:true});assert.equal(sent.options.method,'POST');assert.equal(sent.body.toString(),body);assert.equal(sent.options.headers['X-Firebase-AppCheck'],'synthetic-check');
});

test('잘못된 Origin·메서드·본문은 원격 요청 전에 거부한다', async t => {
  const f = await fixture(t);
  const checks = [
    [{ method: 'POST', headers: { Origin: 'https://untrusted.invalid', 'Content-Type': 'application/json' }, body: '{}' }, 403],
    [{ method: 'POST', headers: { Origin: 'http://localhost:5095', 'Content-Type': 'application/json' }, body: '{}' }, 403],
    [{ method: 'DELETE' }, 405],
    [{ method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' }, 415],
    [{ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' }, 400],
    [{ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'broken' }, 400],
    [{ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'x'.repeat(16384) }) }, 413],
  ];
  for (const [options, status] of checks) assert.equal((await fetch(f.origin + '/api/v2/preferences', options)).status, status);
  assert.equal((await fetch(f.origin + '/api/transition-unavailable/legacy')).status, 404);
  assert.equal(f.requests.length, 0);
});

test('파일 가져오기만 기존 프록시 본문 한도보다 큰 JSON을 전달한다', async t => {
  const f=await fixture(t);
  const body=JSON.stringify({data:[{name:'x'.repeat(16384)}]});
  const options={method:'POST',headers:{'Content-Type':'application/json'},body};
  assert.equal((await fetch(f.origin+'/api/v2/migrateFromData',options)).status,200);
  assert.equal(f.requests[0].options.body.toString(),body);
  assert.equal((await fetch(f.origin+'/api/v2/migrateFromSheet',options)).status,413);
  assert.equal(f.requests.length,1);
});

test('로그인 SDK와 사진 분석 주소를 분리하고 사용자 자격증명 전달 범위를 제한한다', async t => {
  const f=await fixture(t);
  const origin=f.origin;
  const script='/__/firebase/13.0.0/firebase-app-check-compat.js';
  const sdk=await fetch(origin+script+'?extra=ignored',{headers:{Authorization:'Bearer private-fixture'}});
  assert.match(sdk.headers.get('content-security-policy'), /connect-src [^;]*https:\/\/content-firebaseappcheck\.googleapis\.com(?: |;)/);
  assert.equal(f.requests[0].url.origin,'https://ygo-synapse.firebaseapp.com');
  assert.equal(f.requests[0].url.pathname,script);
  assert.equal(f.requests[0].url.search,'');
  assert.equal(f.requests[0].options.headers.Authorization,undefined);
  await fetch(origin+'/__photo/firebase/init.json?extra=ignored',{headers:{Authorization:'Bearer private-fixture'}});
  assert.equal(f.requests[1].url.href,'https://ygo-synapse.web.app/__/firebase/init.json');
  assert.equal(f.requests[1].options.headers.Authorization,undefined);
  assert.equal((await fetch(origin+'/__photo/firebase/other.json')).status,404);
  const headers={'Content-Type':'application/json','X-Firebase-AppCheck':'synthetic-check',Authorization:'Bearer private-fixture'};
  await fetch(origin+'/api/v2/searchCardByImage?extra=ignored',{method:'POST',headers,body:JSON.stringify({images:['data:image/jpeg;base64,AA==']})});
  assert.equal(f.requests[2].url.href,'https://ygo-synapse.web.app/api/v2/searchCardByImage');
  assert.equal(f.requests[2].options.headers.Origin,'https://ygo-synapse.web.app');
  assert.equal(f.requests[2].options.headers.Authorization,undefined);
  assert.equal(f.requests[2].options.headers['X-Firebase-AppCheck'],'synthetic-check');
  await fetch(origin+'/api/v2/preferences',{method:'POST',headers,body:'{}'});
  assert.equal(f.requests[3].url.origin,previewOrigin);
  assert.equal(f.requests[3].options.headers.Authorization,'Bearer private-fixture');
  assert.equal(f.requests[3].options.headers['X-Firebase-AppCheck'],undefined);
});

test('시험 Firebase 리비전은 가입·보유 API만 받고 공개 카탈로그와 인증 설정은 각 원본을 유지한다', async t => {
  const trialFirebase = 'https://firebase-login---ygo-supabase-transition-e4pt3uwcya-du.a.run.app';
  const f = await fixture(t, undefined, undefined, trialFirebase);
  const headers = {Authorization:'Bearer synthetic-a','X-Firebase-AppCheck':'synthetic-check'};
  await fetch(f.origin + '/__/firebase/init.js', {headers});
  await fetch(f.origin + '/api/v2/registration?includeUserData=true', {headers});
  await fetch(f.origin + '/api/v2/bootstrap', {headers});
  await fetch(f.origin + '/api/v2/search?mode=autocomplete&q=blue');
  assert.deepEqual(f.requests.map(call=>call.url.origin), ['https://ygo-synapse.firebaseapp.com',trialFirebase,trialFirebase,previewOrigin]);
  assert.equal(f.requests[0].options.headers.Authorization, undefined);
  assert.equal(f.requests[1].options.headers.Authorization, headers.Authorization);
  assert.equal(f.requests[1].options.headers['X-Firebase-AppCheck'], headers['X-Firebase-AppCheck']);
  await fetch(f.origin + '/__/firebase/init.json?ignored=1', {headers});
  assert.equal(f.requests.at(-1).url.href, 'https://ygo-synapse.firebaseapp.com/__/firebase/init.json');
  assert.equal(f.requests.at(-1).options.headers.Authorization, undefined);
  assert.throws(() => createLocalPreview({upstreamOrigin:'https://ygo-synapse.web.app'}), /INVALID_PREVIEW_API_ORIGIN/);
});

test('5005의 사진 후보 이름만 실제 시험 카탈로그에서 공개 조회한다', async t => {
  const cards = [{ cid:'4007', name:'푸른 눈의 백룡' }];
  const f = await fixture(t, () => Response.json({ success:true, cards }));
  const send = (host, params, method = 'POST') => new Promise((resolve, reject) => {
    const request = http.request(f.origin + '/api/v2/photo/card-names?target=ignored', {
      method, headers:{ Host:host, 'Content-Type':'application/json', Authorization:'Bearer fixture', 'X-Firebase-AppCheck':'fixture-check' },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status:response.statusCode, body:JSON.parse(Buffer.concat(chunks)) }));
    });
    request.once('error', reject);
    request.end(method === 'POST' ? JSON.stringify(params) : undefined);
  });
  const input = { locale:'ko', cids:['4007'] };
  for (const host of ['localhost:5005','127.0.0.1:5005']) {
    const response = await send(host, input);
    assert.deepEqual(response, { status:200, body:{success:true,cards} });
    const request = f.requests.at(-1);
    assert.equal(request.url.href, 'https://ygo-supabase-transition-271248187848.asia-northeast3.run.app/api/v2/catalog/registration');
    assert.equal(request.options.method, 'POST');
    assert.deepEqual(JSON.parse(request.options.body), input);
    for (const name of ['Authorization','X-Firebase-AppCheck','Origin']) assert.equal(request.options.headers[name], undefined);
  }
  assert.equal((await send('localhost:5060', input)).status, 404);
  assert.equal((await send('localhost:5005', input, 'GET')).status, 405);
  assert.equal((await send('localhost:5005', { ...input, includeDetails:true })).status, 400);
  assert.equal(f.requests.length, 2);
});

test('리다이렉트·통신 실패는 오류로 반환하며 로컬 DB로 폴백하거나 재시도하지 않는다', async t => {
  let count = 0;
  const f = await fixture(t, () => {
    if (++count === 1) return new Response(null, { status: 302, headers: { Location: 'https://untrusted.invalid' } });
    throw Error('test-only upstream failure');
  });
  const redirect = await fetch(f.origin + '/api/v2/cards/4007');
  assert.equal(redirect.status, 502); assert.equal((await redirect.json()).code, 'PREVIEW_API_REDIRECT');
  assert.equal(redirect.headers.get('location'), null);
  const failure = await fetch(f.origin + '/api/v2/cards/4007');
  assert.equal(failure.status, 502); assert.equal((await failure.json()).code, 'PREVIEW_API_UNAVAILABLE');
  assert.equal(f.requests.length, 2);
});

test('원격 목적지를 임의 주소로 바꿀 수 없다', () => {
  assert.throws(() => createLocalPreview({ upstreamOrigin: 'http://127.0.0.1:5432' }), /INVALID_PREVIEW_API_ORIGIN/);
  assert.throws(() => createLocalPreview({ upstreamOrigin: 'https://untrusted.invalid' }), /INVALID_PREVIEW_API_ORIGIN/);
});

test('응답 대기 중 브라우저가 떠나면 원격 요청과 늦게 도착한 본문을 취소하고 다음 조회를 제공한다', async t => {
  let started, release, cancelled, bodyCancelled = false;
  const entered = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const aborted = new Promise(resolve => { cancelled = resolve; });
  let count = 0;
  const f = await fixture(t, async (_, options) => {
    if (++count > 1) return Response.json({ success: true });
    options.signal.addEventListener('abort', cancelled, { once: true });
    started(); await gate;
    let timer;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('partial'));
        timer = setTimeout(() => controller.error(new DOMException('test-only timeout', 'TimeoutError')), 30);
      },
      cancel() { bodyCancelled = true; clearTimeout(timer); },
    }));
  });
  const controller = new AbortController();
  const request = fetch(f.origin + '/api/v2/cards/4007', { signal: controller.signal });
  const rejected = assert.rejects(request, { name: 'AbortError' });
  await entered; controller.abort(); await rejected;
  await Promise.race([aborted, delay(1000).then(() => { throw Error('원격 요청 취소 누락'); })]);
  release(); await delay(60);
  assert.equal(bodyCancelled, true);
  assert.equal((await fetch(f.origin + '/healthz')).status, 200);
});

test('본문 전송 도중 시간 초과가 발생해도 요청만 종료하고 다음 조회를 제공한다', async t => {
  let count = 0;
  const f = await fixture(t, () => {
    if (++count > 1) return Response.json({ success: true });
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('partial'));
      setTimeout(() => controller.error(new DOMException('test-only timeout', 'TimeoutError')), 30);
    } }));
  });
  const response = await fetch(f.origin + '/api/v2/cards/4007');
  await assert.rejects(response.text());
  assert.equal((await fetch(f.origin + '/healthz')).status, 200);
});


test('마운트한 원본 수정·새 자산을 재생성 없이 제공하고 내부 파일·루트 밖 링크는 차단한다', async t => {
  const f = await fixture(t);
  assert.equal(await (await fetch(f.origin + '/styles/example.css?v=1')).text(), 'body { color: red; }');
  await fs.writeFile(path.join(f.webRoot, 'styles/example.css'), 'body { color: blue; }');
  assert.equal(await (await fetch(f.origin + '/styles/example.css?v=1')).text(), 'body { color: blue; }');
  await fs.mkdir(path.join(f.webRoot, 'palette'));
  await fs.writeFile(path.join(f.webRoot, 'palette/index.html'), '<main>팔레트</main>');
  await fs.writeFile(path.join(f.webRoot, 'palette/specimen.html'), '<main>견본</main>');
  assert.equal(await (await fetch(f.origin + '/palette/')).text(), '<main>팔레트</main>');
  assert.match((await fetch(f.origin + '/palette/specimen.html')).headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.match((await fetch(f.origin + '/palette/')).headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await fetch(f.origin + '/styles/example.css', { method: 'HEAD' })).status, 200);
  await fs.writeFile(path.join(f.webRoot, 'asset-manifest.json'), '{}');
  await fs.writeFile(path.join(f.webRoot, '.secret.json'), '{}');
  await fs.mkdir(path.join(f.webRoot, 'private')); await fs.writeFile(path.join(f.webRoot, 'private/test.json'), '{}');
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-outside-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  await fs.writeFile(path.join(outside, 'hidden.json'), '{}');
  await fs.symlink(path.join(outside, 'hidden.json'), path.join(f.webRoot, 'link.json'));
  for (const name of ['/.secret.json', '/private/test.json', '/link.json', '/styles/%2e%2e%5c.secret.json', '/asset-manifest.json']) {
    assert.equal((await fetch(f.origin + name)).status, 404, name);
  }
  assert.equal(f.requests.length, 0);
});

test('로컬 공지 조회는 같은 출처 경로로 고정 공개 원본을 읽고 인증정보·사용자 쿼리는 전달하지 않는다', async t => {
  const f = await fixture(t, () => Response.json({notices:[{id:'2026.11.04T12:00',title:'공지',content:'본문'}]}));
  const response=await fetch(f.origin+'/api/v2/notices?url=https://untrusted.invalid',{headers:{Authorization:'Bearer test-only',Origin:'http://localhost:5005'}});
  assert.equal(response.status,200);assert.equal((await response.json()).notices.length,1);
  assert.equal(f.requests[0].url.href,'https://storage.googleapis.com/ygo-synapse.firebasestorage.app/public/notices.json');
  assert.equal(f.requests[0].options.headers.Authorization,undefined);
  assert.equal((await fetch(f.origin+'/api/v2/notices',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,405);
  assert.equal(f.requests.length,1);
});
test('로컬 공지 원본 실패는503이고 서버는 다음 요청을 계속 처리한다',async t=>{
 const f=await fixture(t,()=>new Response('',{status:503}));
 const response=await fetch(f.origin+'/api/v2/notices');assert.equal(response.status,503);assert.equal((await response.json()).code,'NOTICE_UNAVAILABLE');
 assert.equal((await fetch(f.origin+'/')).status,200);
});

test('5005 영구 저장 요청은 가입 여부만 원격으로 확인하고 인증 실패 시 중단한다', async () => {
  const {verifyRegistration} = require('../local-inventory.cjs');
  const headers = {authorization:'Bearer test', 'x-firebase-appcheck':'test-check', cookie:'ignore'};
  let calls = 0;
  const check = async (url, options) => {
    calls++;
    assert.equal(url,'https://firebase-login---ygo-supabase-transition-e4pt3uwcya-du.a.run.app/api/v2/registration');
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'error');
    assert.equal(options.body,undefined);
    assert.deepEqual(options.headers,{Authorization:'Bearer test','X-Firebase-AppCheck':'test-check',Accept:'application/json'});
    return Response.json({success:true,registered:true});
  };
  await assert.rejects(verifyRegistration({},check),{status:401});
  await assert.rejects(verifyRegistration({authorization:headers.authorization},check),{status:401});
  assert.equal(await verifyRegistration(headers,check),true);
  assert.equal(calls,1);
  for (const status of [401,403,503]) {
    await assert.rejects(verifyRegistration(headers,async()=>Response.json({success:false},{status})),{status});
  }
  await assert.rejects(verifyRegistration(headers,async()=>Response.json({success:true,registered:false})),{status:503});
});

test('배포 색인을 쓰는 5005는 스타일 링크와 문의 표시를 보존하고 수정된 원본만 다시 보낸다', async t => {
  const suggestions = { find: () => undefined, rewrite: html => html.replace('MARKER', 'published') };
  const f = await fixture(t, undefined, undefined, previewOrigin, { suggestions });
  const html = '<html data-backend="supabase">MARKER<!-- local-preview:styles --><link rel="stylesheet" href="/styles/example.css"><!-- /local-preview:styles -->';
  await fs.writeFile(path.join(f.webRoot, 'index.html'), html);
  const page = await fetch(f.origin);
  assert.equal(await page.text(), html.replace('MARKER', 'published').replace('supabase"', 'supabase" data-inquiries-disabled'));
  const headers = { 'If-None-Match': page.headers.get('etag') };
  assert.equal((await fetch(f.origin, { headers })).status, 304);
  await fs.writeFile(path.join(f.webRoot, 'index.html'), html + '변경');
  assert.match(await (await fetch(f.origin, { headers })).text(), /변경$/);
});

const grantRoute = '/api/v2/artwork-urls';
const origin = 'http://localhost:5005';
const headers = { Origin:origin, Authorization:'Bearer ignored', Cookie:'private=test-only' };
const source = '/api/v2/artwork-sources/25.webp';
const versioned = '/api/v2/artwork-sources/25/' + 'd'.repeat(64) + '.webp';
const legacy = '/api/illustrations/123_1.webp';
const index = '/api/illustrations/123.json';
const signature = '?expires=1999999999&sig=' + 'a'.repeat(43);
const production = 'https://ygo-synapse.web.app';
const issue = (f,paths,token='test') => fetch(f.origin+grantRoute,{ method:'POST', headers:{
  ...headers,'Content-Type':'application/json','X-Firebase-AppCheck':token,
},body:JSON.stringify({paths}) });
const grantResponse = paths => Response.json({success:true,urls:paths.map(path=>path+signature),validFor:480});

test('카드·팩·등록·보유 묶음은 로컬 확정 이력이나 배포본으로 덮어쓰지 않는다',async t=>{
  const card={cid:'123',artworks:[{sources:[{id:'25',locale:'ko',ciid:1}]}]};
  const payload={card,cards:[card],groups:[{cards:[card]}]};
  const f=await fixture(t,()=>Response.json(payload),undefined,previewOrigin,{
    artwork:{decorate:()=>assert.fail('로컬 판본 덮어쓰기 금지')},
  });
  for (const route of ['cards/123','packs/20/cards','catalog','catalog/registration','catalog/inventory-batches']) {
    const response=await fetch(f.origin+'/api/v2/'+route,route.startsWith('catalog/') ? {
      method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}',
    } : {});
    assert.deepEqual(await response.json(),payload);
  }
});

test('최초 요청부터 현재 운영 판본·구형 WebP·목록만 받고 로컬 파일과 로그인 정보는 사용하지 않는다',async t=>{
  const paths=[versioned,source,legacy,index];
  const targets=[source,source,legacy,index];
  const f=await fixture(t,(url,options)=>{
    assert.equal(options.redirect,'error');
    if (options.method==='POST') {
      assert.equal(url,production+grantRoute);
      assert.deepEqual(options.headers,{Origin:production,'Content-Type':'application/json','X-Firebase-AppCheck':'test'});
      assert.deepEqual(JSON.parse(options.body),{paths:targets});
      return grantResponse(targets);
    }
    assert.deepEqual(options.headers,{Origin:'https://localhost:5005'});
    return url.includes('.json?') ? Response.json({files:{}}) :
      new Response('production',{headers:{'Content-Type':'image/webp'}});
  },undefined,previewOrigin,{artwork:{hasSource:()=>true,deliver:()=>assert.fail('로컬 이미지 사용 금지')}});
  assert.equal((await issue(f,paths,'')).status,401);
  assert.equal((await issue(f,['/other'])).status,400);
  assert.equal(f.requests.length,0);
  const grant=await issue(f,paths);
  assert.equal(grant.headers.get('cache-control'),'no-store');
  const {urls,validFor}=await grant.json();
  assert.equal(validFor,480);
  assert.equal((await fetch(f.origin+source,{headers})).status,403);
  assert.equal((await fetch(f.origin+urls[0])).status,403);
  assert.equal(f.requests.length,1);
  for(const [i,url] of urls.entries()){
    assert.ok(url.startsWith(paths[i]+'?expires='));
    assert.notEqual(url,paths[i]+signature);
    const result=await fetch(f.origin+url,{headers});
    assert.equal(result.status,200);
    assert.equal(result.headers.get('cache-control'),'private, no-store');
    assert.equal(await result.text(),paths[i]===index?'{"files":{}}':'production');
    assert.equal(f.requests.at(-1).url,production+targets[i]+signature);
  }
});

test('운영 서명·조회 오류, 잘못된 응답과 로컬 요청량 제한에서 다른 이미지로 대체하지 않는다',async t=>{
  let reply,allow=true;
  const f=await fixture(t,()=>reply,undefined,previewOrigin,{allowRemoteImage:()=>allow});
  for(const status of [401,403,429,503]){
    reply=new Response(null,{status});
    assert.equal((await issue(f,[source])).status,status);
  }
  reply=grantResponse([legacy]);
  assert.equal((await issue(f,[source])).status,502);
  reply=grantResponse([source]);
  const {urls}=await (await issue(f,[source])).json();
  const get=()=>fetch(f.origin+urls[0],{headers});
  for(const status of [404,429,503,200,403]){
    reply=new Response('html',{status});
    assert.equal((await get()).status,status===200?503:status);
  }
  const calls=f.requests.length;
  assert.equal((await get()).status,403);
  assert.equal(f.requests.length,calls);
  reply=grantResponse([source]);
  const next=await (await issue(f,[source])).json();
  allow=false;
  assert.equal((await fetch(f.origin+next.urls[0],{headers})).status,429);
  assert.equal(f.requests.length,calls+1);
});
