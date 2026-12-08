'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminPageHandler, createMemoryStore } = require('../services/adminPageSession');
const { deferred, response, req } = require('./authenticationResultFixture.cjs');

test('관리자 결과는 세션 저장 뒤 먼저 전송하고 부모 기록 정리를 기다리지 않는다', async () => {
  const gate = deferred(), store = createMemoryStore(), res = response();
  store.withRequest = async (_req, action) => { try { return await action(); } finally { await gate.promise; } };
  const auth = { verifyIdToken: async () => ({ uid: 'synthetic', auth_time: 100 }),
    getUser: async () => ({ uid: 'synthetic', customClaims: { role: 'owner' } }), createSessionCookie: async () => 'synthetic-cookie' };
  const handler = createAdminPageHandler({ auth, store, template: async () => '<html></html>' });
  const request = handler({ ...req, url: '/admin/session', protocol: 'https', headers: { host: 'synthetic.invalid', origin: 'https://synthetic.invalid',
    authorization: 'Bearer synthetic', 'content-type': 'application/json' } }, res);
  try { assert.equal((await res.first).result.role, 'owner'); assert.equal(res.writableEnded, false); }
  finally { gate.resolve(); await request; }
  assert.equal(res.frames.at(-1).success, true);
});
test('비관리자·철회·비활성 계정의 거부 응답은 스트림 성공으로 바뀌지 않는다', async () => {
  for (const user of [{ customClaims: {} }, { disabled: true, customClaims: { role: 'owner' } },
    { tokensValidAfterTime: new Date(200000).toISOString(), customClaims: { role: 'owner' } }]) {
    const res = response(), handler = createAdminPageHandler({ store: createMemoryStore(), template: async () => '',
      auth: { verifyIdToken: async () => ({ uid: 'synthetic', auth_time: 100 }), getUser: async () => user } });
    await handler({ ...req, url: '/admin/session', protocol: 'https', headers: { host: 'synthetic.invalid', origin: 'https://synthetic.invalid',
      authorization: 'Bearer synthetic', 'content-type': 'application/json' } }, res);
    assert.equal(res.frames.length, 0); assert([401, 403].includes(res.statusCode)); assert.equal(res.body.success, false);
  }
});
test('Hosting 관리자 중계는 첫 결과를 JSON과 HttpOnly 쿠키로 끝내고 backend 기록 요청은 끝까지 회수한다', async () => {
  const { createAdminProxy } = require('../services/adminTransport');
  const first = deferred(); let stream, finished = false;
  const body = new ReadableStream({ start(controller) { stream = controller; } });
  const handler = createAdminProxy({ authenticationResultOnly: true, fetchImpl: async () => new Response(body, { headers: {
    'X-YGO-Admin-Backend': '1', 'Content-Type': 'application/x-ndjson',
    'Set-Cookie': '__session=synthetic; Path=/admin; HttpOnly; SameSite=Strict; Secure' } }) });
  const res = response(), json = res.json;
  res.json = function (value) { this.headersSent = this.writableEnded = true; first.resolve(value); return json.call(this, value); };
  const request = handler({ method: 'POST', url: '/admin/session', protocol: 'https', headers: { host: 'ygo-synapse.web.app',
    origin: 'https://ygo-synapse.web.app', 'content-type': 'application/json', authorization: 'Bearer synthetic' },
    body: { authenticationResultStream: true } }, res).then(() => { finished = true; });
  stream.enqueue(new TextEncoder().encode(JSON.stringify({ v: 1, type: 'result', result: { success: true, role: 'owner' } }) + '\n'));
  assert.equal((await first.promise).success, true); assert.equal(finished, false);
  assert.match(res.headers['Set-Cookie'], /HttpOnly/); assert.match(res.headers['Content-Type'], /application\/json/);
  stream.enqueue(new TextEncoder().encode(JSON.stringify({ v: 1, type: 'recorded', success: true, result: { success: true, role: 'owner' } }) + '\n'));
  stream.close(); await request; assert.equal(finished, true);
});
