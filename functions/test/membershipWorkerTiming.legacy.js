'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { withMembershipWorkerTiming, measure, mark, MAX_SPANS } = require('../services/membershipWorkerTiming');

test('동시 요청·종료 후 작업은 서로 섞이지 않고 계측 크기는 제한된다', async () => {
  const logs = []; let release;
  const first = withMembershipWorkerTiming(async () => {
    await measure('worker.sync', () => new Promise(resolve => { release = resolve; })); mark('synced', 1);
  }, { emit: v => logs.push(v) })({});
  await withMembershipWorkerTiming(async () => {
    for (let i = 0; i < MAX_SPANS + 3; i++) await measure('claims.account', async () => {});
    await measure('untrusted-stage-private-data', async () => {}); mark('unchanged');
  }, { emit: v => logs.push(v) })({});
  release(); await first;
  assert.equal(logs[0].spans.length, MAX_SPANS); assert.equal(logs[0].droppedSpans, 3);
  assert.equal(logs[0].status, 'unchanged'); assert.equal(logs[1].spans.length, 1);
  assert.equal(logs[1].status, 'synced'); assert.doesNotMatch(JSON.stringify(logs), /untrusted-stage-private-data/);
  assert.equal(measure('claims.account', () => 7), 7);
});
