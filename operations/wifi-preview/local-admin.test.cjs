'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { readFile, mkdtemp, rm } = require('node:fs/promises');
const { createLocalAdmin } = require('./local-admin.cjs');
const { BACKEND_URL } = require('./admin-services/adminTransport');
const origin = 'https://localhost:5005';
const api = '/admin/api/overframes';

async function setup(t, reviewEnabled = true) {
  const dir = await mkdtemp('/tmp/local-review-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [], users = [];
  const handler = createLocalAdmin({ allowedOrigins: [origin], reviewEnabled, reviewOptions: { state: dir },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url === 'https://ygo-synapse.web.app'+api) {
        return Response.json({ success:true, environment:'production', monitor:{}, cases:[{
          id:'1:ja:2', snapshot:'c'.repeat(64), decision:{status:'pending',revision:0},
          candidates:[{id:'1:ja:2',image:'/admin/overframe-media/uploads/'+'a'.repeat(64)+'.webp'}],
        }] });
      }
      const route = new URL(url).searchParams.get('route');
      const uid = users.length ? users.shift() : 'review-test-user';
      const headers = { 'content-type': 'text/html; charset=utf-8' };
      if (uid !== 'unmarked') headers['X-YGO-Admin-Backend'] = '1';
      const content = uid ? '<main id="admin-content" data-admin-uid="' + uid + '" data-admin-role="admin"></main>' : '';
      return new Response('<body data-admin-page="' + route + '"><div id="admin-login"></div>' + content + '</body>', { headers });
    },
  });
  async function request(url, body, headers = {}) {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      method: body ? 'POST' : 'GET', url, socket: { encrypted: true },
      headers: { host: 'localhost:5005', cookie: '__session=test', origin, 'content-type': 'application/json', ...headers },
    });
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; },
      hasHeader(k) { return k in this.headers; }, end(value) { this.bytes = value; this.body = String(value); } };
    await handler(req, res);
    return res;
  }
  return { request, calls, users, dir };
}

test('검수 비활성 시 목록이 있어도 메뉴와 직접 접근을 막고 운영으로 중계하지 않는다', async t => {
  const { request, calls } = await setup(t, false);
  for (const path of ['/admin/overframes', '/admin/overframes/', api, '/admin/overframe-media/' + 'a'.repeat(64) + '.webp']) {
    assert.equal((await request(path)).statusCode, 404);
  }
  assert.equal((await request(api, { status: 'held' })).statusCode, 404);
  assert.equal(calls.length, 0);
  const home = await request('/admin');
  assert.equal(home.statusCode, 200);
  assert.doesNotMatch(home.body, /href="\/admin\/overframes"/);
  assert.match(home.body, /id="inquiries"/);
});

test('5005 관리자 홈에서 문의 화면의 외형은 유지하고 실제 요청만 차단한다', async t => {
  const { request } = await setup(t);
  const home = await request('/admin');
  assert.equal(home.statusCode, 200);
  assert.match(home.body, /admin-inquiries\.js/);
  const $ = require('cheerio').load(home.body);
  assert.equal($('#inquiries').length, 1);
  assert.equal($('#inquiries').is('[hidden]'), false);
  assert.equal($('html[data-inquiries-disabled]').length, 1);
  assert.equal($('#inquiries :disabled').length, 0);
  assert.match(home.body, /href="\/admin\/overframes"/);
  assert.match((await request('/admin/overframes')).body, /id="overframe-list"/);
  assert.doesNotMatch((await request('/admin/overframes', null, { cookie: '' })).body, /id="admin-content"/);
});

test('검수는 실제 중계 표식과 세션이 필요하며 외부 출처와 위조 헤더를 거부한다', async t => {
  const { request, users, calls } = await setup(t);
  assert.equal((await request(api, null, { cookie: '' })).statusCode, 401);
  assert.equal((await request(api, {}, { origin: 'https://example.com' })).statusCode, 403);
  assert.equal((await request(api, {}, { 'x-forwarded-host': 'other' })).statusCode, 403);
  assert.equal((await request('/admin/overframe-media/catalog.json')).statusCode, 404);
  assert.equal(calls.length, 0);
  users.push('unmarked', null);
  assert.equal((await request(api, {})).statusCode, 503);
  assert.equal((await request(api, {})).statusCode, 401);
});

test('검수 결과는 같은 관리자 재확인 뒤 로컬에만 기록하며 충돌과 권한 변경을 거절한다', async t => {
  const { request, users, calls, dir } = await setup(t);
  const item = JSON.parse((await request(api)).body).cases[0];
  assert.equal((await request(item.candidates[0].image, null, { cookie: '' })).statusCode, 401);
  const body = { id: item.id, snapshot:item.snapshot, revision: 0, status: 'confirmed', target: item.id };
  users.push('first', 'second');
  assert.equal((await request(api, body)).statusCode, 401);
  const result = JSON.parse((await request(api, body)).body);
  assert.equal(result.item.decision.revision, 1);
  assert.equal((await request(api, body)).statusCode, 409);
  assert.equal((await request(api, { ...body, status: 'held', revision: 1 })).statusCode, 200);
  const state = await readFile(dir + '/decisions.json', 'utf8');
  assert.doesNotMatch(state, /review-test-user|__session/);
  assert.equal(JSON.parse(state).history.length, 2);
  for (const { url, options } of calls) {
    assert.ok([BACKEND_URL+'?route=%2Fadmin%2Fcards','https://ygo-synapse.web.app'+api].includes(url));
    assert.equal(options.method, 'GET');
    assert.deepEqual(options.headers, { Cookie: '__session=test' });
  }
});
