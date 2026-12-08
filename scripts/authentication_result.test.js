'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
function fixture() {
  const sandbox = { TextDecoder }, failures = [], recorded = [];
  vm.runInNewContext(fs.readFileSync('public/authentication-result.js', 'utf8'), sandbox);
  let controller;
  const body = new ReadableStream({ start(value) { controller = value; } });
  const response = new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
  const result = sandbox.YgoAuthenticationResult.read(response, { onRecorded: value => recorded.push(value), onFailure: () => failures.push(true) });
  const send = value => controller.enqueue(new TextEncoder().encode(JSON.stringify(value) + '\n'));
  return { result, recorded, failures, send, controller };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
test('회원·비회원 결과를 기록 종료 전에 반환하고 기록 결과는 별도로 회수한다', async () => {
  for (const status of ['active', 'none']) {
    const f = fixture(), result = { success: true, uid: 'synthetic', membership: { status } };
    f.send({ v: 1, type: 'result', result });
    assert.equal((await f.result).membership.status, status); assert.equal(f.recorded.length, 0);
    f.send({ v: 1, type: 'recorded', success: true, result }); f.controller.close(); await settle();
    assert.equal(f.recorded.length, 1); assert.equal(f.failures.length, 0);
  }
});
test('기록 실패·연결 종료는 이미 받은 인증 결과와 분리한다', async () => {
  for (const mode of ['failure', 'disconnect']) {
    const f = fixture(); f.send({ v: 1, type: 'result', result: { success: true } }); await f.result;
    if (mode === 'failure') f.send({ v: 1, type: 'recorded', success: false });
    f.controller.close(); await settle(); assert.equal(f.failures.length, 1); assert.equal(f.recorded.length, 0);
  }
});
test('인증 결과 없는 종료·위조 형식·중복 결과를 성공으로 적용하지 않는다', async () => {
  const f = fixture(); f.send({ v: 2, type: 'result', result: { success: true } }); f.controller.close(); await assert.rejects(f.result);
  const duplicate = fixture(); duplicate.send({ v: 1, type: 'result', result: { success: true, uid: 'a' } });
  assert.equal((await duplicate.result).uid, 'a'); duplicate.send({ v: 1, type: 'result', result: { success: true, uid: 'b' } });
  duplicate.controller.close(); await settle(); assert.equal(duplicate.failures.length, 1);
});
test('기존 JSON 서버의 응답 계약도 유지한다', async () => {
  const sandbox = { TextDecoder }; vm.runInNewContext(fs.readFileSync('public/authentication-result.js', 'utf8'), sandbox);
  const response = Response.json({ success: false, code: 'AUTH_INVALID' }, { status: 401 });
  assert.equal((await sandbox.YgoAuthenticationResult.read(response)).code, 'AUTH_INVALID');
});