// SPDX-License-Identifier: AGPL-3.0-only
'use strict';

const PREFIX = 'private/illustrations';
const INDEX = 'private/illustrations-index.json';
const localImageOrigin = 'https://localhost:5005';
const imageOrigins = new Set([
  'https://ygosynapse.com',
  'https://ygo-synapse.web.app', 'https://ygo-synapse.firebaseapp.com',
  localImageOrigin, 'https://127.0.0.1:5005',
]);
const emulatorOrigins = new Set([localImageOrigin, 'https://127.0.0.1:5005',
  'http://localhost:5005', 'http://127.0.0.1:5005']);

// 일반 img 요청에는 Origin이 없을 수 있다. 제공된 출처는 모두 일치해야 한다.
// 브라우저의 외부 삽입을 제한하는 용도이며 사용자 인증 근거로 사용하지 않는다.
function allowsImageRequest(headers = {}, accepts = origin => imageOrigins.has(origin)) {
  const { origin, referer } = headers;
  if (origin !== undefined && (typeof origin !== 'string' || !accepts(origin))) return false;
  if (referer === undefined) return origin !== undefined;
  if (typeof referer !== 'string' || !/^https?:\/\//i.test(referer)) return false;
  try {
    const url = new URL(referer);
    return !url.username && !url.password && accepts(url.origin)
      && (origin === undefined || origin === url.origin);
  } catch {
    return false;
  }
}

function parseRequest(path) {
  const match = /^\/api\/illustrations\/([1-9]\d{0,9})(?:_([1-9]\d{0,3})\.webp|\.json)$/.exec(path);
  return match ? { cid: match[1], ciid: match[2] || null } : null;
}

function cardIndex(index, cid) {
  const files = {};
  for (const [key, item] of Object.entries(index.files || {})) {
    if (!key.startsWith(`${cid}_`) || !/^[1-9]\d{0,9}_[1-9]\d{0,3}$/.test(key)) continue;
    // Never send object paths, hashes, download tokens, or other cards to clients.
    files[key] = { sourceImageId: item.sourceImageId, transform: item.transform,
      cdnAvailable: item.cdnAvailable };
  }
  return { files };
}

function createHandler({ download, checkAccess }) {
  let cachedIndex;
  let expires = 0;
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'GET') return res.status(405).end();
    const input = parseRequest(req.path);
    if (!input) return res.status(404).end();
    if (!allowsImageRequest(req.headers)) return res.status(403).end();
    const denied = checkAccess(req);
    if (denied) {
      if (denied.retry) res.setHeader('Retry-After', String(denied.retry));
      return res.status(denied.status).end();
    }
    try {
      if (input.ciid) {
        const bytes = await download(`${PREFIX}/${input.cid}_${input.ciid}.webp`);
        res.setHeader('Content-Type', 'image/webp');
        return res.status(200).send(bytes);
      }
      if (!cachedIndex || Date.now() >= expires) {
        cachedIndex = JSON.parse((await download(INDEX)).toString('utf8'));
        expires = Date.now() + 60000;
      }
      return res.json(cardIndex(cachedIndex, input.cid));
    } catch (error) {
      return res.status(error.code === 404 || /HTTP 404/.test(error.message) ? 404 : 503).end();
    }
  };
}

// Per-instance burst guard, not a distributed anti-scraping guarantee.
function createLimiter(limit = 180, windowMs = 60000) {
  const clients = new Map();
  return ip => {
    const now = Date.now();
    for (const [key, value] of clients) if (value.until <= now) clients.delete(key);
    let value = clients.get(ip);
    if (!value) {
      if (clients.size >= 10000) return false;
      clients.set(ip, value = { count: 0, until: now + windowMs });
    }
    return ++value.count <= limit;
  };
}
module.exports = { PREFIX, INDEX, parseRequest, cardIndex, createHandler, createLimiter, allowsImageRequest, localImageOrigin };

// 이미지 요소에는 App Check 헤더를 붙일 수 없어 기존 카드별 경로·요청량 제한을 유지한다.
function createProductionIllustrationDownload({ fetchImpl = fetch } = {}) {
  return async objectPath => {
    const match = /^private\/illustrations\/([1-9]\d{0,9}_[1-9]\d{0,3})\.webp$/.exec(objectPath);
    if (!match) throw new Error('허용되지 않은 일러스트 경로입니다.');
    const response = await fetchImpl(`https://ygo-synapse.web.app/api/illustrations/${match[1]}.webp`, {
      headers: { Origin: localImageOrigin },
      redirect: 'error', signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw Object.assign(new Error('일러스트 조회 실패'), { code: response.status === 404 ? 404 : 503 });
    if (!response.headers.get('content-type')?.includes('image/webp')) throw new Error('잘못된 일러스트 응답입니다.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 5 * 1024 * 1024) throw new Error('일러스트 크기 제한을 초과했습니다.');
    return bytes;
  };
}
function createProductionIllustrationHandler({ fetchImpl = fetch, allow = createLimiter() } = {}) {
  const download = createProductionIllustrationDownload({ fetchImpl });
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'GET') return res.status(405).end();
    const input = parseRequest(req.path);
    if (!input) return res.status(404).end();
    if (!allowsImageRequest(req.headers, origin => emulatorOrigins.has(origin))) return res.status(403).end();
    if (!allow(req.ip)) return res.status(429).end();
    try {
      if (input.ciid) {
        res.setHeader('Content-Type', 'image/webp');
        return res.send(await download(`private/illustrations/${input.cid}_${input.ciid}.webp`));
      }
      const response = await fetchImpl(`https://ygo-synapse.web.app/api/illustrations/${input.cid}.json`, {
        headers: { Origin: localImageOrigin },
        redirect: 'error', signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw Object.assign(new Error('조회 실패'), { code: response.status });
      if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('응답 오류');
      const data = await response.json();
      if (!data || !data.files || typeof data.files !== 'object' || Array.isArray(data.files)) throw new Error('응답 오류');
      return res.json(cardIndex(data, input.cid));
    } catch (error) { return res.status(error.code === 404 ? 404 : 503).end(); }
  };
}
module.exports.createProductionIllustrationHandler = createProductionIllustrationHandler;
