'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { gunzipSync, brotliDecompressSync } = require('node:zlib');
const { createServer } = require('../server.cjs');

async function fixture(t, observe = () => {}, environment) {
  const card = { cid: '4007', localizations: [{ locale: 'ko', name: '합성 카드', text: '합성 본문'.repeat(300) }],
    printings: Array.from({ length: 404 }, (_, i) => ({ id: String(i + 1), pid: 'test', locale: i % 2 ? 'ja' : 'ko', number: 'TEST-' + i })),
    variants: Array.from({ length: 550 }, (_, i) => ({ id: String(i + 1), printingId: String(i % 404 + 1), rarityId: '3', artworkId: '1' })),
    artworks: [{ id: '1', locales: ['ko', 'ja'], sources: [{ id: '1', ciid: 3, imageCiid: 3, imageVariant: 'base' }] }],
    rarities: [{ id: '3', labels: { ko: '울트라', ja: 'ウルトラ' } }] };
  const app = createServer({
    config: { mode: 'firebase', webRoot: '/missing', environment }, database: { close: async () => {} },
    authentication: {
      verify: async header => {
        if (header !== 'Bearer synthetic-user') throw Object.assign(Error('UNAUTHORIZED'), { status: 401 });
        return 'synthetic';
      },
      verifyAppCheck: async token => {
        observe(token);
        if (token === 'held') return new Promise(() => {});
        if (token !== 'synthetic-check') throw Object.assign(Error(token ? 'APPCHECK_INVALID' : 'APPCHECK_REQUIRED'), { status: 401 });
      },
      currentAccount: async uid => ({ uid, customClaims: {} }),
    },
    membershipWriter: { database: { withUser: async (_uid, work) => work({ query: async () => ({ rows: [] }) }) }, providers: {} },
    repository: {
      findPacks: async () => [],
      findPackSuggestions: async () => [],
      packCards: async () => ({ cards: [], cids: [] }),
      card: async () => card,
      catalog: async () => [card],
      search: async query => ({ cards: query === 'none' ? [] : Array.from({ length: 50 }, (_, i) => ({ cid: String(4007 + i), name: '합성 카드', matchedNames: ['합성 카드'], matchedNumbers: ['TEST-' + i] })), next: null }),
      registrationCards: async () => ({ cards: [card] }),
      bootstrap: async () => ({ profile: { userId: 'synthetic' }, items: [], preferences: { nickname: '합성'.repeat(1000) } }),
    },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const request = (path, { encoding = 'identity', body, token, appCheck, origin, preflight } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const method = preflight ? 'OPTIONS' : payload ? 'POST' : 'GET';
    const req = http.request({ hostname: '127.0.0.1', port: app.server.address().port, path, method, headers: {
      'Accept-Encoding': encoding,
      ...(preflight && { 'Access-Control-Request-Method': preflight.method, 'Access-Control-Request-Headers': preflight.headers }),
      ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      ...(token ? { Authorization: token } : {}), ...(appCheck ? { 'X-Firebase-AppCheck': appCheck } : {}), ...(origin ? { Origin: origin } : {}),
    } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject); req.end(payload);
  });
  return { request };
}

for (const path of [
  '/api/v2/search?q=test&locale=ko&after=0&limit=100',
  '/api/v2/cards/4007?locale=ko',
  '/api/v2/cards/-8',
]) {
  test(path + ' 허용한 출처의 GET 앱 증명 사전 요청만 캐시하고 응답마다 시간을 공개한다', async t => {
    const calls = [];
    const { request } = await fixture(t, token => calls.push(token), 'production');
    const origin = 'https://ygo-synapse.web.app';
    const preflight = { method: 'GET', headers: 'x-firebase-appcheck' };
    const result = await request(path, { origin, preflight });
    assert.equal(result.status, 204);
    assert.equal(result.headers['access-control-allow-origin'], origin);
    assert.equal(result.headers['access-control-max-age'], '600');
    assert.equal(result.headers['access-control-allow-methods'], 'GET');
    assert.equal(result.headers['access-control-allow-headers'], 'X-Firebase-AppCheck');
    assert.deepEqual(result.headers.vary.split(/, */), ['Origin', 'Access-Control-Request-Method', 'Access-Control-Request-Headers']);
    assert.deepEqual(calls, []);
    for (const allowed of [origin, 'https://ygosynapse.com', 'https://ygo-synapse.firebaseapp.com']) {
      const { status, headers } = await request(path, { origin: allowed, appCheck: 'synthetic-check', encoding: 'br' });
      assert.equal(status, 200);
      assert.equal(headers['cache-control'], 'no-store');
      assert.equal(headers['timing-allow-origin'], allowed);
      assert.equal(headers['access-control-expose-headers'], 'Server-Timing');
      assert.match(headers['server-timing'], /^api;dur=\d+\.\d+/);
      assert.match(headers['server-timing'], /,\s*appcheck;dur=\d+\.\d+/);
      assert.equal(headers['access-control-max-age'], undefined);
      assert.doesNotMatch(headers['server-timing'], /synthetic-check/);
    }
    assert.deepEqual(calls, Array(3).fill('synthetic-check'));
    const sameOrigin = await request(path);
    assert.equal(sameOrigin.headers['timing-allow-origin'], undefined);
    assert.equal(sameOrigin.headers['access-control-expose-headers'], undefined);
    assert.match(sameOrigin.headers['server-timing'], /appcheck_missing/);
  });

  test(path + ' 허용하지 않은 출처와 다른 요청 조건에는 캐시를 추가하지 않는다', async t => {
    const { request } = await fixture(t, undefined, 'production');
    const origin = 'https://ygosynapse.com';
    const preflight = { method: 'GET', headers: 'X-Firebase-AppCheck' };
    for (const options of [{}, { preflight }]) {
      const denied = await request(path, { ...options, origin: 'https://invalid.example' });
      assert.equal(denied.status, 403);
      for (const name of ['access-control-allow-origin','access-control-max-age','timing-allow-origin','access-control-expose-headers'])
        assert.equal(denied.headers[name], undefined);
    }
    const local = await request(path, { origin: 'http://localhost:5005', preflight });
    assert.equal(local.status, 403);
    assert.equal(local.headers['access-control-max-age'], undefined);
    for (const options of [{ preflight }, { origin, preflight: { ...preflight, method: 'POST' } },
      { origin, preflight: { ...preflight, headers: 'Authorization,X-Firebase-AppCheck' } }]) {
      assert.equal((await request(path, options)).headers['access-control-max-age'], undefined);
    }
  });
}

test('다른 조회와 로그인은 기존 CORS 계약을 유지한다', async t => {
  const { request } = await fixture(t, undefined, 'production');
  const origin = 'https://ygosynapse.com';
  const preflight = { method: 'GET', headers: 'X-Firebase-AppCheck' };
  const path = '/api/v2/search?q=test';
  for (const other of [path+'&mode=autocomplete', path+'&view=candidates', path+'&field=name', '/api/v2/cards/0',
    '/api/v2/cards/2147483648', '/api/v2/cards/4007/extra', '/api/v2/catalog/registration', '/api/v2/packs']) {
    const get = await request(other, { origin });
    assert.equal(get.headers['timing-allow-origin'], undefined);
    assert.equal(get.headers['access-control-expose-headers'], undefined);
    assert.equal((await request(other, { origin, preflight })).headers['access-control-max-age'], undefined);
  }
  const login = await request('/api/v2/registration?includeUserData=true&initialView=inventory-v1',
    { origin, preflight: { ...preflight, headers: 'authorization,x-firebase-appcheck' } });
  assert.equal(login.status, 204);
  assert.equal(login.headers['access-control-max-age'], '600');
  assert.equal(login.headers['access-control-allow-headers'], 'Content-Type,Authorization,X-Firebase-AppCheck');
  assert.equal(login.headers['timing-allow-origin'], origin);
});

test('공개 카드·팩은 앱 증명만 한 번 검증하고 누락·실패·지연에도 같은 응답을 보낸다', async t => {
  const calls = [];
  const f = await fixture(t, token => calls.push(token));
  for (const path of ['search?q=test','search?mode=autocomplete','catalog','cards/4007',
    'packs','packs/suggestions','packs/1/cids','packs/1/cards','catalog/registration']) {
    const body = path === 'catalog/registration' ? { cids: ['4007'] } : undefined;
    const get = appCheck => f.request('/api/v2/'+path, { body, appCheck, encoding:'br' });
    const plain = await get();
    assert.equal(plain.status,200);
    assert.match(plain.headers['server-timing'],/appcheck_missing/);
    for (const token of ['synthetic-check','invalid','held']) {
      const response = await get(token);
      assert.equal(response.status,200);
      assert.deepEqual(response.body,plain.body);
      assert(!response.headers['server-timing'].includes(token));
      if (token==='held') assert.match(response.headers['server-timing'],/appcheck_pending/);
      if (path==='cards/4007' && token!=='held') assert.match(response.headers['server-timing'],
        token==='invalid' ? /appcheck_failed;dur=/ : /appcheck;dur=/);
    }
    assert.deepEqual(calls.splice(0),['synthetic-check','invalid','held']);
  }
  for (const appCheck of [undefined,'invalid']) {
    const response = await f.request('/api/v2/catalog/registration',{body:{includeDetails:true,cids:['4007']},appCheck});
    assert.equal(response.status,401);
  }
});

test('카드·검색·보호된 상세 묶음의 압축은 필드·식별자·순서를 바꾸지 않는다', async t => {
  const f = await fixture(t);
  for (const [path, options] of [
    ['/api/v2/cards/4007', {}], ['/api/v2/catalog', {}], ['/api/v2/search?q=test', {}],
    ['/api/v2/catalog/registration', { body: { cids: ['4007'], includeDetails: true }, appCheck: 'synthetic-check' }],
  ]) {
    const plain = await f.request(path, options);
    assert.equal(plain.status, 200); assert.equal(plain.headers['content-encoding'], undefined);
    for (const [encoding, decode] of [['gzip', gunzipSync], ['br', brotliDecompressSync]]) {
      const response = await f.request(path, { ...options, encoding, origin: 'http://localhost:5005' });
      assert.equal(response.status, 200); assert.equal(response.headers['content-encoding'], encoding);
      assert.deepEqual(decode(response.body), plain.body);
      assert(response.body.length < plain.body.length / 2);
      assert.equal(Number(response.headers['content-length']), response.body.length);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.match(response.headers.vary, /Origin/i); assert.match(response.headers.vary, /Accept-Encoding/i);
    }
  }
});

test('압축 지원·우선순위·명시적 거부와 identity 요청을 존중한다', async t => {
  const f = await fixture(t);
  for (const [encoding, expected] of [
    ['gzip, br', 'br'], ['gzip;q=0.8, br;q=0.5', 'gzip'], ['br;q=0, gzip', 'gzip'],
    ['gzip;q=0, br', 'br'], ['br;q=0, gzip;q=0, *;q=1', undefined], ['identity', undefined],
    ['unknown', undefined], ['*;q=0', undefined], ['GZIP', 'gzip'],
  ]) assert.equal((await f.request('/api/v2/cards/4007', { encoding })).headers['content-encoding'], expected, encoding);
});

test('작은 응답은 그대로 두고 초기 개인 응답은 압축하되 no-store·원본·출처 검사를 유지한다', async t => {
  const f = await fixture(t);
  const small = await f.request('/api/v2/search?q=none', { encoding: 'br, gzip' });
  assert.equal(small.status, 200); assert.equal(small.headers['content-encoding'], undefined);
  assert.deepEqual(JSON.parse(small.body), { success: true, cards: [], next: null });
  const identity=await f.request('/api/v2/bootstrap',{token:'Bearer synthetic-user',appCheck:'synthetic-check'});
  assert.equal(identity.status,200);assert(identity.body.length>1024);
  for(const encoding of ['br','gzip']){
    const privateResponse = await f.request('/api/v2/bootstrap', { encoding, token: 'Bearer synthetic-user', appCheck: 'synthetic-check' });
    assert.equal(privateResponse.status, 200);assert(privateResponse.body.length<identity.body.length);
    assert.equal(privateResponse.headers['content-encoding'],encoding);
    const decode=encoding==='br'?brotliDecompressSync:gunzipSync;
    assert.deepEqual(JSON.parse(decode(privateResponse.body)),JSON.parse(identity.body));
    assert.equal(privateResponse.headers['cache-control'],'no-store');
    assert.match(privateResponse.headers.vary,/Accept-Encoding/);
    const combined=await f.request('/api/v2/registration?includeUserData=true',{encoding,token:'Bearer synthetic-user',appCheck:'synthetic-check'});
    assert.equal(combined.status,200);assert.equal(combined.headers['content-encoding'],encoding);
    assert.deepEqual(JSON.parse(decode(combined.body)).initialData,JSON.parse(identity.body));
  }
  assert.equal((await f.request('/api/v2/bootstrap',{encoding:'br'})).status,401);
  assert.equal((await f.request('/api/v2/registration?includeUserData=true',{encoding:'br',token:'Bearer synthetic-user'})).status,401);
  assert.equal((await f.request('/api/v2/bootstrap',{encoding:'br',token:'Bearer synthetic-user',origin:'https://invalid.example'})).status,403);
});
