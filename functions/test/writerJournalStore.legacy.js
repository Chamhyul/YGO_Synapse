'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { encodeValue, encodeKey } = require('../services/user-storage/codec');
const { createWriterJournalStore, projection, encodeJournalRecord } = require('../services/user-storage/writerJournalStore');
const { pack, unpack } = require('../services/user-storage/writerHistoryPayload');
const { createUserWriterTransition } = require('../services/userWriterTransition');
const { checkInventoryKey } = require('../services/userInventoryWriterAdapters');
const { fingerprint } = require('../services/userMigrationRehearsal');
const id = 'a'.repeat(32), path = `synthetic/${encodeKey(id)}`;
const state = () => ({ format: 1, backend: 'legacy', epoch: 1, phase: 'accepting', sequence: 0,
  operations: {}, events: [], frozen: {} });
function fixture(value = state(), legacy = false) {
  const record = { format: 1, revision: 1, generation: 0, tombstone: false,
    payload: legacy ? encodeValue(value) : { version: 2, value: encodeValue(value).value, control: projection(value, 1, id) } };
  let raw = legacy ? record : encodeJournalRecord(record, id, path);
  const database = { ref: key => ({ get: async () => {
    assert.equal(key, path);
    const saved = structuredClone(raw);
    return { val: () => saved };
  } }) };
  const store = createWriterJournalStore({ database, path: 'synthetic' });
  return { store, get raw() { return raw; }, set raw(v) { raw = v; } };
}

test('손상 헤더·지문·주소·세대·원문 불일치는 거부하고 누락 헤더로 새 기록을 숨기지 않는다', async () => {
  for (const mutate of [r => { r.head.format = 9; }, r => { r.head.generation = -1; }, r => { r.head.digest = '0'.repeat(64); },
    r => { r.head.epoch = 0; }, r => { r.head.revision = 2; }, r => { r.head.key = encodeKey('other'); }, r => { delete r.head; }]) {
    const f = fixture(); mutate(f.raw); await assert.rejects(f.store.read(id), { code: 'WRITER_STATE_INVALID' });
  }
  const f = fixture(), s = { ...state(), backend: 'rtdb' };
  f.raw.body = encodeValue(s); await assert.rejects(f.store.read(id), { code: 'WRITER_STATE_INVALID' });
  assert.equal(projection({ ...state(), historyVersion: 0 }, 1, id).requiresHistory, true);
  assert.equal(projection({ ...state(), frozen: { rtdb: { format: 1 } } }, 1, id).requiresPlans, true);
});

test('기존 모든 저널 형식은 원본 변경 없이 읽고 삭제 표식의 세대를 보존한다', async () => {
  const f = fixture();
  const version2 = { format: 1, revision: 2, generation: 0, tombstone: false,
    payload: { version: 2, value: encodeValue(state()).value, control: projection(state(), 2, id) } };
  for (const [raw, revision] of [[fixture(state(), true).raw, 1], [f.raw, 1], [version2, 2]]) {
    const before = structuredClone(raw);
    f.raw = raw;
    assert.deepEqual(await f.store.read(id), { exists: true, value: state(), revision, generation: 0 });
    assert.deepEqual(f.raw, before);
  }
  f.raw.payload.control.revision = 1; await assert.rejects(f.store.read(id), { code: 'WRITER_STATE_INVALID' });
  f.raw = encodeJournalRecord({ format: 1, revision: 3, generation: 1, tombstone: true }, id, path);
  assert.deepEqual(await f.store.read(id), { exists: false, value: undefined, revision: 3, generation: 1 });
});

test('지문을 다시 만든 잘못된 제어 필드도 판독에서 거부한다', async () => {
  for (const fields of [{ backend: 'other' }, { epoch: 0 }, { phase: 'other' },
    { requiresPlans: 1 }, { requiresHistory: 'false' }]) {
    const f = fixture(); Object.assign(f.raw.head, fields);
    const { digest, ...body } = f.raw.head; f.raw.head.digest = fingerprint(body);
    await assert.rejects(f.store.read(id), { code: 'WRITER_STATE_INVALID' });
  }
});

test('동일 SDK 객체의 다음 조회에서도 헤더/본문을 검증하고 반환값 변경을 재사용하지 않는다', async () => {
  const f = fixture(), saved = structuredClone(f.raw);
  const first = await f.store.read(id);
  first.value.backend = 'rtdb';
  assert.deepEqual((await f.store.read(id)).value, state());
  f.raw.head.digest = '0'.repeat(64);
  await assert.rejects(f.store.read(id), { code: 'WRITER_STATE_INVALID' });
  f.raw = saved; f.raw.body = encodeValue({ ...state(), epoch: 2 });
  await assert.rejects(f.store.read(id), { code: 'WRITER_STATE_INVALID' });
});

test('유효한 제어 지문도 본문에서 계산한 의존성·주소·버전과 다르면 거부한다', async () => {
  for (const fields of [{ requiresPlans: true }, { requiresHistory: true }, { epoch: 2 }]) {
    const f = fixture(); Object.assign(f.raw.head, fields);
    const { digest, ...body } = f.raw.head; f.raw.head.digest = fingerprint(body);
    await assert.rejects(f.store.read(id), { code: 'WRITER_STATE_INVALID' });
  }
  for (const fields of [{ requiresHistory: true }, { key: encodeKey('other') }, { revision: 2 }]) {
    const f = fixture(); const control = { ...projection(state(), 1, id), ...fields };
    const { digest, ...body } = control; control.digest = fingerprint(body);
    f.raw = { format: 1, revision: 1, generation: 0, tombstone: false,
      payload: { version: 2, value: encodeValue(state()).value, control } };
    await assert.rejects(f.store.read(id), { code: 'WRITER_STATE_INVALID' });
  }
});

test('구형 보관 영수증을 원본에서 검증해 복원하고 누락·불일치·원본 변경은 거부한다', async () => {
  const operationId = 'b'.repeat(32);
  const importDigest = 'c'.repeat(64);
  const changes = [{ key: 'inventory/synthetic', token: '1:0', exists: true, value: { amount: 2 } }];
  const result = { success: true, importedCount: 1, importedQty: 2 };
  const receipt = { id: operationId, digest: 'd'.repeat(64), changes, result };
  let archived = { ...receipt, status: 'completed', details: { kind: 'inventory', importDigest }, receipt };
  const f = fixture({ ...state(), phase: 'draining', historyVersion: 1, historyCounts: { operations: 1, external: 0 } }, true);
  const unexpected = () => assert.fail('읽기 전용 복원에서 저장소에 접근합니다.');
  const source = { snapshot: unexpected, commit: unexpected, receipt: unexpected, apply: unexpected };
  const transition = createUserWriterTransition({
    journal: { read: f.store.read, update: unexpected },
    stores: { legacy: source, rtdb: source }, runId: id, checkKey: checkInventoryKey,
    history: { get: unexpected, put: unexpected, async page(kind, { cursor }) {
      assert.equal(kind, 'operations');
      assert.equal(cursor, undefined);
      if (!archived) return { items: [], cursor: null };
      const packed = pack(archived);
      const value = await unpack({ ...packed, format: 2, digest: fingerprint(archived) }, async digest => packed.bodies.get(digest));
      return { items: [{ id: operationId, value }], cursor: null };
    } },
  });
  const read = () => transition.collectImportReceipts({ backend: 'legacy', epoch: 1 }, { requireDrained: true });
  const restored = await read();
  assert.deepEqual(restored.receipts, [{ user_id: 'synthetic', operation_id: operationId, fingerprint: importDigest, status: 'completed', result }]);
  assert.equal(restored.archived, 1);
  assert.equal(restored.retained, 0);
  assert.deepEqual((await read()).receipts, restored.receipts);

  archived = { ...archived, receipt: { ...receipt, result: { ...result, importedQty: 3 } } };
  await assert.rejects(read(), { code: 'WRITER_RECEIPT_CONFLICT' });
  archived = null;
  await assert.rejects(read(), { code: 'WRITER_HISTORY_CONFLICT' });
  f.raw.revision++;
  await assert.rejects(restored.check(), { code: 'WRITER_IMPORT_SOURCE_CHANGED' });
});
