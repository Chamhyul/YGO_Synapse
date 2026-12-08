'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const { pack, unpack, unpackChecked, decodeBody } = require('../services/user-storage/writerHistoryPayload');
const { encodeValue } = require('../services/user-storage/codec');
const { fingerprint } = require('../services/userMigrationRehearsal');
function envelope(value) { const p = pack(value); return { ...p, format: 2, digest: fingerprint(value) }; }
const body = () => ({ text: '한글🙂'.repeat(100), timestamp: new Timestamp(123, 456), date: new Date(1000), zero: -0,
  holes: [null, , []], prototype: Object.assign(Object.create(null), JSON.parse('{"__proto__":"plain"}')) });
test('보관된 요청·확정 본문·인벤토리 조각의 원문과 지문을 복원한다', async () => {
  const requested = body();
  const confirmed = { ...requested, timestamp: new Timestamp(124, 999) };
  const ordered = { first: 'x'.repeat(1000), second: 1 };
  const reordered = { second: 1, first: ordered.first };
  const result = { historyBody: '사용자 값', text: ordered.first };
  const value = {
    changes: [{ token: 'old', value: requested }, { value: ordered }],
    receipt: { changes: [{ token: 'new', value: confirmed }, { value: reordered }], result },
    result,
    details: { blobs: [{ hash: 'keep', value: ordered }] },
  };
  const e = envelope(value);
  const { value: restored, stats } = await unpackChecked(e, async digest => e.bodies.get(digest));
  assert.deepEqual(restored, value);
  assert.equal(stats.digest, fingerprint(value));
  assert.equal(stats.bytes, Buffer.byteLength(JSON.stringify(encodeValue(value))));
  assert.equal(Object.is(restored.changes[0].value.zero, -0), true);
  assert.equal(1 in restored.changes[0].value.holes, false);
  assert.deepEqual(Object.keys(restored.changes[1].value), ['first', 'second']);
  assert.deepEqual(Object.keys(restored.receipt.changes[1].value), ['second', 'first']);
  restored.result.text = 'changed';
  assert.equal(restored.receipt.result.text, result.text);
});
test('누락/손상/중복/임의 경로/인라인 치환/본문 지문 변경은 복원 전에 거부한다', async () => {
  const value = { changes: [{ value: body() }], result: null }, e = envelope(value), load = async digest => e.bodies.get(digest);
  await assert.rejects(unpack(e, async () => undefined), { code: 'WRITER_HISTORY_CONFLICT' });
  await assert.rejects(unpack(e, async digest => ({ ...e.bodies.get(digest), encoded: '{}' })), { code: 'WRITER_HISTORY_CONFLICT' });
  await assert.rejects(unpack({ ...e, refs: [...e.refs, e.refs[0]] }, load), { code: 'WRITER_HISTORY_CONFLICT' });
  await assert.rejects(unpack({ ...e, refs: [{ ...e.refs[0], path: ['__proto__', 'value'] }] }, load), { code: 'WRITER_HISTORY_CONFLICT' });
  await assert.rejects(unpack({ ...e, value, refs: e.refs }, load), { code: 'WRITER_HISTORY_CONFLICT' });
  await assert.rejects(unpack({ ...e, digest: '0'.repeat(64) }, load), { code: 'WRITER_HISTORY_CONFLICT' });
  assert.throws(() => decodeBody({ ...e.bodies.values().next().value, extra: true }, e.refs[0].digest), { code: 'WRITER_HISTORY_CONFLICT' });
});
