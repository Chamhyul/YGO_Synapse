'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { gunzipSync, brotliDecompressSync } = require('node:zlib');
const { createServer } = require('../server.cjs');

async function fixture(t) {
  const card = { cid: '4007', localizations: [{ locale: 'ko', name: '합성 카드', text: '합성 본문'.repeat(300) }],
    printings: Array.from({ length: 404 }, (_, i) => ({ id: String(i + 1), pid: 'test', locale: i % 2 ? 'ja' : 'ko', number: 'TEST-' + i })),
    variants: Array.from({ length: 550 }, (_, i) => ({ id: String(i + 1), printingId: String(i % 404 + 1), rarityId: '3', artworkId: '1' })),
    artworks: [{ id: '1', locales: ['ko', 'ja'], sources: [{ id: '1', ciid: 3, imageCiid: 3, imageVariant: 'base' }] }],
    rarities: [{ id: '3', labels: { ko: '울트라', ja: 'ウルトラ' } }] };
  const calls = [];
  const app = createServer({
    config: { mode: 'firebase', webRoot: '/missing' }, database: { close: async () => {} },
    authentication: {
      verify: async header => {
        if (header !== 'Bearer synthetic-user') throw Object.assign(Error('UNAUTHORIZED'), { status: 401 });
        return 'synthetic';
      },
      verifyAppCheck: async token => {
        if (token !== 'synthetic-check') throw Object.assign(Error(token ? 'APPCHECK_INVALID' : 'APPCHECK_REQUIRED'), { status: 401 });
      },
      currentAccount: async uid => ({ uid, customClaims: {} }),
    },
    membershipWriter: { database: { withUser: async (_uid, work) => work({ query: async () => ({ rows: [] }) }) }, providers: {} },
    repository: {
      card: async () => card,
      catalog: async () => [card],
      search: async query => ({ cards: query === 'none' ? [] : Array.from({ length: 50 }, (_, i) => ({ cid: String(4007 + i), name: '합성 카드', matchedNames: ['합성 카드'], matchedNumbers: ['TEST-' + i] })), next: null }),
      registrationCards: async body => { calls.push(body); return { cards: [card] }; },
      bootstrap: async () => ({ profile: { userId: 'synthetic' }, items: [], preferences: { nickname: '합성'.repeat(1000) } }),
    },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const request = (path, { encoding = 'identity', body, token, appCheck, origin } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ hostname: '127.0.0.1', port: app.server.address().port, path, method: payload ? 'POST' : 'GET', headers: {
      'Accept-Encoding': encoding,
      ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      ...(token ? { Authorization: token } : {}), ...(appCheck ? { 'X-Firebase-AppCheck': appCheck } : {}), ...(origin ? { Origin: origin } : {}),
    } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject); req.end(payload);
  });
  return { request, calls };
}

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

test('압축 요청도 App Check 누락·무효·본문 크기·출처 검사를 우회하지 못한다', async t => {
  const f = await fixture(t), path = '/api/v2/catalog/registration', body = { cids: ['4007'], includeDetails: true };
  for (const [appCheck, code] of [[undefined, 'APPCHECK_REQUIRED'], ['invalid', 'APPCHECK_INVALID']]) {
    const response = await f.request(path, { encoding: 'br, gzip', body, appCheck });
    assert.equal(response.status, 401); assert.equal(JSON.parse(response.body).code, code);
    assert.equal(response.headers['content-encoding'], undefined);
  }
  assert.equal(f.calls.length, 0);
  assert.equal((await f.request(path, { body, appCheck: 'synthetic-check', origin: 'https://invalid.example' })).status, 403);
  assert.equal((await f.request(path, { body: { ...body, cids: Array(20000).fill('4007') }, appCheck: 'synthetic-check' })).status, 413);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.request(path, { encoding: 'br', body, appCheck: 'synthetic-check' })).status, 200);
  assert.equal(f.calls.length, 1);
});

test('작은 응답은 그대로 두고 초기 개인 응답은 압축하되 no-store·원본·출처 검사를 유지한다', async t => {
  const f = await fixture(t);
  const small = await f.request('/api/v2/search?q=none', { encoding: 'br, gzip' });
  assert.equal(small.status, 200); assert.equal(small.headers['content-encoding'], undefined);
  assert.deepEqual(JSON.parse(small.body), { success: true, cards: [], next: null });
  const identity=await f.request('/api/v2/bootstrap',{token:'Bearer synthetic-user'});
  assert.equal(identity.status,200);assert(identity.body.length>1024);
  for(const encoding of ['br','gzip']){
    const privateResponse = await f.request('/api/v2/bootstrap', { encoding, token: 'Bearer synthetic-user' });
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
