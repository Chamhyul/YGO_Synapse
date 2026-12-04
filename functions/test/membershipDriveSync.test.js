'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createMembershipDriveClient, fileValue } = require('../services/membershipDriveClient');
const { createMembershipDriveSync, createMembershipDriveSyncHandler } = require('../services/membershipDriveSync');
const { resolveMembershipDriveSyncConfig } = require('../config/membershipDriveSync');
const folderId = 'synthetic-folder-id', channel = letter => 'UC' + letter.repeat(22);
const csv = (letter = 'a', tier = '합성 등급') => `회원,프로필에 연결,현재 등급\n합성 회원,https://youtube.com/channel/${channel(letter)},${tier}`;
const hash = text => createHash('sha256').update(text).digest('hex');
const env = { MEMBERSHIP_DRIVE_SYNC_ENABLED: 'true', MEMBERSHIP_DRIVE_FOLDER_ID: folderId,
  MEMBERSHIP_DRIVE_READER_SERVICE_ACCOUNT: 'drive-reader@synthetic-project.iam.gserviceaccount.com',
  K_SERVICE: 'synthetic', K_REVISION: 'synthetic', GCLOUD_PROJECT: 'synthetic-project',
  USER_PROFILE_WRITER_MODE: 'production', USER_STORAGE_MODE: 'production' };
const raw = (text = csv(), extra = {}) => ({ id: 'synthetic-file', name: '회원.csv', mimeType: 'text/csv',
  modifiedTime: '2026-10-27T00:00:00.000Z', size: String(Buffer.byteLength(text)), version: '1',
  md5Checksum: createHash('md5').update(text).digest('hex'), parents: [folderId], trashed: false, ...extra });
function memory() {
  let active = { members: [], revision: 'legacy-' + hash('[]'), updatedAt: null }, stages = 0, commits = 0;
  const records = new Map(), candidates = new Map();
  const store = {
    read: async () => structuredClone(active), status: async id => records.get(id),
    begin: async (id, binding, revision, actor) => {
      if (active.revision !== revision) throw Object.assign(Error(), { code: 'MEMBERSHIP_CSV_CONFLICT' });
      records.set(id, { binding, actor, status: 'pending' }); return null;
    },
    stage: async (id, members) => { stages++; candidates.set(id, members); },
    commit: async (id, revision, result) => {
      if (active.revision !== revision) throw Object.assign(Error(), { code: 'MEMBERSHIP_CSV_CONFLICT' });
      commits++; records.set(id, { ...records.get(id), status: 'completed', result });
      active = { members: candidates.get(id), revision: id, updatedAt: result.updatedAt }; return result;
    },
    fail: async id => { const record = records.get(id); if (record.status === 'completed') return record.result;
      records.set(id, { ...record, status: 'failed' }); return null; },
  };
  return { store, records, active: () => active, stages: () => stages, commits: () => commits,
    manual: value => { active = value; } };
}
function setup(text = csv(), data = memory()) {
  let file = fileValue(raw(text), folderId), downloads = 0;
  const drive = { latest: async () => file, download: async () => { downloads++; return text; } };
  const run = createMembershipDriveSync({ store: data.store, drive, folderId, now: () => Date.parse('2026-10-27T00:10:00Z') });
  return { ...data, drive, run, file: () => file, replace: value => { file = value; }, downloads: () => downloads };
}
test('기본 비활성은 Drive·DB·외부 SDK를 만들지 않는다', async () => {
  const forbidden = () => { throw Error('호출 금지'); };
  assert.deepEqual(await createMembershipDriveSyncHandler({ env: {}, createRuntime: forbidden, createDrive: forbidden, log: forbidden })(), { status: 'disabled' });
});
test('운영 활성화는 관리형 공통 writer와 별도 동일 프로젝트 reader만 허용한다', () => {
  assert.equal(resolveMembershipDriveSyncConfig(env).enabled, true);
  for (const patch of [{ MEMBERSHIP_DRIVE_SYNC_ENABLED: 'yes' }, { K_SERVICE: '' }, { K_REVISION: '' },
    { USER_PROFILE_WRITER_MODE: '' }, { USER_STORAGE_MODE: '' }, { FUNCTIONS_EMULATOR: 'true' },
    { GOOGLE_APPLICATION_CREDENTIALS: '/synthetic/key.json' }, { MEMBERSHIP_DRIVE_FOLDER_ID: "bad'folder" },
    { MEMBERSHIP_DRIVE_READER_SERVICE_ACCOUNT: 'drive-reader@outside-project.iam.gserviceaccount.com' },
    { MEMBERSHIP_DRIVE_READER_SERVICE_ACCOUNT: 'user-storage-writer@synthetic-project.iam.gserviceaccount.com' }]) {
    assert.throws(() => resolveMembershipDriveSyncConfig({ ...env, ...patch }), { code: 'MEMBERSHIP_DRIVE_CONFIG_INVALID' });
  }
});
test('전체 명단 적용과 원본 지문/시각이 같은 작업에서 확정되고 다음 실행은 다운로드·쓰기 없이 종료한다', async () => {
  const f = setup();
  assert.deepEqual(await f.run(), { status: 'applied', count: 1 });
  assert.equal(f.active().members[0].channelId, channel('a'));
  assert.match(f.records.get(f.active().revision).actor, /^drivecsv1:[a-f0-9]{16}:[a-f0-9]{32}:\d+$/);
  assert(!JSON.stringify([...f.records.values()]).includes('synthetic-file'));
  assert.deepEqual(await f.run(), { status: 'unchanged' });
  assert.equal(f.downloads(), 1); assert.equal(f.commits(), 1);
});
test('새 전체 명단에서 제외된 채널은 활성 명단에서 빠지고 이전 후보는 보존한다', async () => {
  const data = memory(), first = setup(csv('a'), data); await first.run();
  const next = setup(csv('b'), data);
  next.replace(fileValue(raw(csv('b'), { id: 'next-file', modifiedTime: '2026-10-27T01:00:00Z' }), folderId));
  await next.run(); assert.equal(next.active().members[0].channelId, channel('b'));
  assert.equal(data.records.size, 2);
});
test('이전 파일·동일 시각의 다른 원본·수동 적용보다 오래된 파일은 덮어쓰지 않는다', async () => {
  const f = setup(); await f.run();
  f.replace(fileValue(raw(csv(), { modifiedTime: '2026-10-26T23:00:00Z' }), folderId));
  assert.equal((await f.run()).status, 'older');
  f.replace(fileValue(raw(csv(), { id: 'different-file' }), folderId));
  await assert.rejects(f.run(), { code: 'MEMBERSHIP_DRIVE_LATEST_AMBIGUOUS' });
  f.manual({ ...f.active(), revision: 'legacy-' + hash('manual'), updatedAt: Date.parse('2026-10-27T02:00:00Z') });
  assert.equal((await f.run()).status, 'older'); assert.equal(f.commits(), 1);
});
test('수정 시각만 새롭고 회원 내용은 같으면 새 버전을 만들지 않는다', async () => {
  const f = setup(); await f.run();
  f.replace(fileValue(raw(csv(), { modifiedTime: '2026-10-27T01:00:00Z', version: '2' }), folderId));
  assert.equal((await f.run()).status, 'same_content'); assert.equal(f.commits(), 1);
});
test('빈 폴더·잘못된 CSV·다운로드 중 최신 파일 교체는 현재 명단을 보존한다', async () => {
  const empty = setup(); empty.replace(null); assert.equal((await empty.run()).status, 'no_file');
  const invalid = setup('회원,프로필에 연결,현재 등급\n');
  await assert.rejects(invalid.run(), { code: 'MEMBERSHIP_CSV_INVALID' }); assert.equal(invalid.stages(), 0);
  const changed = setup(); changed.drive.download = async () => { changed.replace(null); return csv(); };
  await assert.rejects(changed.run(), { code: 'MEMBERSHIP_DRIVE_SOURCE_CHANGED' }); assert.equal(changed.stages(), 0);
});
test('후보 저장 실패 후 재실행은 새 작업으로 복구하고 미확정 응답의 완료 기록을 보존한다', async () => {
  const f = setup(), stage = f.store.stage;
  f.store.stage = async () => { throw Error('합성 저장 장애'); };
  await assert.rejects(f.run()); assert.equal(f.active().members.length, 0);
  f.store.stage = stage; await f.run(); assert.equal(f.commits(), 1);
  const lost = setup(), commit = lost.store.commit;
  lost.store.commit = async (...args) => { await commit(...args); throw Error('합성 응답 유실'); };
  assert.equal((await lost.run()).status, 'applied'); assert.equal((await lost.run()).status, 'unchanged');
});
test('수동 업로드 경합은 CAS 충돌로 종료하고 수동 명단을 유지한다', async () => {
  const f = setup(), stage = f.store.stage;
  f.store.stage = async (...args) => { await stage(...args); f.manual({ members: [], revision: 'manual', updatedAt: 1 }); };
  await assert.rejects(f.run(), { code: 'MEMBERSHIP_CSV_CONFLICT' }); assert.equal(f.active().revision, 'manual');
});
test('CSV 잠금 대기 중 새 원본이 생기면 잠금을 얻은 뒤에도 과거 후보를 적용하지 않는다', async () => {
  const f = setup();
  f.store.withRequest = async (_req, action) => { f.replace(null); return action(); };
  await assert.rejects(f.run(), { code: 'MEMBERSHIP_DRIVE_SOURCE_CHANGED' }); assert.equal(f.stages(), 0);
});
test('연결 준비·종료 오류는 원문 없이 고정 코드로 전달한다', async () => {
  for (const closeFails of [false, true]) {
    let closed = 0;
    const run = createMembershipDriveSyncHandler({ env, createRuntime: () => ({
      getProfileWriterBinding() { throw Error('합성 비밀 원문'); },
      async closeProfileWriterRuntime() { closed++; if (closeFails) throw Error('합성 종료 비밀'); },
    }) });
    const code = closeFails ? 'MEMBERSHIP_DRIVE_CLOSE_FAILED' : 'MEMBERSHIP_DRIVE_SYNC_FAILED';
    await assert.rejects(run(), error => error.code === code && error.message === code); assert.equal(closed, 1);
  }
});
test('정각 작업과 수동 호출은 권한만 재처리하고 지정된 CSV 작업만 Drive를 확인한다', async () => {
  const fs = require('node:fs'), vm = require('node:vm'), exports = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../schedules/membershipDriveSync'), 'utf8'), {
    exports, process: { env: { GCLOUD_PROJECT: 'ygo-synapse' } }, require: name => name === 'firebase-functions/v2/scheduler'
      ? { onSchedule: (options, handler) => ({ options, handler }) } : { createMembershipDriveSyncHandler: () => ({ checkDrive }) => checkDrive },
  });
  const { options, handler } = exports.syncYoutubeMembershipCsvFromDrive;
  assert.equal(options.schedule, '0 * * * *'); assert.equal(options.timeZone, 'Asia/Seoul');
  assert.equal(options.maxInstances, 1); assert.equal(options.concurrency, 1);
  assert.equal(options.serviceAccount, 'user-storage-writer@ygo-synapse.iam.gserviceaccount.com');
  assert.equal(handler({ jobName: 'sync-youtube-membership-csv' }), true);
  assert.equal(handler({ jobName: 'projects/ygo-synapse/locations/asia-northeast3/jobs/sync-youtube-membership-csv' }), true);
  assert.equal(handler({ jobName: 'firebase-schedule-syncYoutubeMembershipCsvFromDrive-asia-northeast3' }), false);
  assert.equal(handler({}), false);

  const ref = 'a'.repeat(20);
  const supabaseEnv = { ...env, MEMBERSHIP_DRIVE_ROSTER_BACKEND: 'supabase', SUPABASE_PROJECT_REF: ref,
    MEMBERSHIP_DRIVE_SUPABASE_URL: `postgresql://synapse_roster_api@db.${ref}.supabase.co/postgres?sslmode=verify-full` };
  let syncs = 0, closes = 0;
  const run = createMembershipDriveSyncHandler({ env: supabaseEnv,
    createDrive: () => assert.fail('정각 작업은 Drive를 열지 않는다'),
    createSupabase: () => ({ async syncClaims() { syncs++; return 0; }, async close() { closes++; } }),
    async report(_context, work, summarize) {
      const result = await work();
      assert.equal(summarize(result).outcome, 'completed');
      return result;
    },
  });
  assert.deepEqual(await run({ checkDrive: false }), { status: 'claims_drained' });
  assert.equal(syncs, 1); assert.equal(closes, 1);
});
function clientFixture({ text = csv(), pages, getMeta, media, timeoutMs = 1000, getAccessToken } = {}) {
  const file = raw(text), calls = [], items = pages ? [...pages] : [{ files: [file] }];
  const client = createMembershipDriveClient({ folderId, timeoutMs,
    auth: { getAccessToken: getAccessToken || (async () => ({ token: 'synthetic-token' })) },
    fetchImpl: async (url, options) => {
      calls.push([url.toString(), options]);
      assert.equal(url.origin, 'https://www.googleapis.com'); assert.equal(options.redirect, 'error');
      if (url.pathname.endsWith('/files')) return Response.json(items.shift());
      if (url.searchParams.get('alt') === 'media') return new Response(media || Buffer.from(text));
      if (url.pathname.endsWith('/' + folderId)) return Response.json({ id: folderId, mimeType: 'application/vnd.google-apps.folder', trashed: false });
      return Response.json(getMeta ? getMeta(file) : file);
    } });
  return { client, file, calls };
}
test('Drive는 고정 폴더의 CSV만 페이지 조회하고 본문 전후 원본과 체크섬을 확인한다', async () => {
  const f = clientFixture({ pages: [{ files: [{ name: '다른.txt' }], nextPageToken: 'next' }, { files: [raw()] }] });
  const file = await f.client.latest(); assert.equal(await f.client.download(file), csv());
  assert(f.calls.some(([url]) => new URL(url).searchParams.get('pageToken') === 'next'));
  assert(f.calls.every(([, options]) => options.headers.Authorization === 'Bearer synthetic-token'));
});
test('최신 시각 중복·불완전 검색·가장 최신 CSV의 크기 오류는 옛 파일로 대체하지 않는다', async () => {
  for (const [page, code] of [
    [{ files: [raw(), raw(csv(), { id: 'another-file' })] }, 'MEMBERSHIP_DRIVE_LATEST_AMBIGUOUS'],
    [{ files: [], incompleteSearch: true }, 'MEMBERSHIP_DRIVE_RESPONSE_INVALID'],
    [{ files: [raw(csv(), { size: String(1024 * 1024 + 1) })] }, 'MEMBERSHIP_DRIVE_FILE_INVALID'],
  ]) await assert.rejects(clientFixture({ pages: [page] }).client.latest(), { code });
});
test('다운로드 원본 변경·체크섬 불일치·실제 크기 초과·UTF-8 오류를 거부한다', async () => {
  const changed = clientFixture({ getMeta: file => ({ ...file, version: '2' }) });
  await assert.rejects(changed.client.download(fileValue(changed.file, folderId)), { code: 'MEMBERSHIP_DRIVE_SOURCE_CHANGED' });
  const corrupt = clientFixture({ media: Buffer.from('다른 본문') });
  await assert.rejects(corrupt.client.download(fileValue(corrupt.file, folderId)), { code: 'MEMBERSHIP_DRIVE_SOURCE_CHANGED' });
  const large = clientFixture({ media: Buffer.alloc(1024 * 1024 + 1) });
  await assert.rejects(large.client.download(fileValue(large.file, folderId)), { code: 'MEMBERSHIP_DRIVE_SIZE_LIMIT' });
  const invalid = Buffer.from([0xff]), bad = clientFixture({ text: invalid, media: invalid });
  await assert.rejects(bad.client.download(fileValue(bad.file, folderId)), { code: 'MEMBERSHIP_DRIVE_ENCODING_INVALID' });
});
test('인증 시간초과 뒤 늦은 토큰으로 외부 요청을 보내지 않는다', async () => {
  let resolve;
  const f = clientFixture({ timeoutMs: 5, getAccessToken: () => new Promise(done => { resolve = done; }) });
  await assert.rejects(f.client.latest(), { code: 'MEMBERSHIP_DRIVE_TIMEOUT' });
  resolve({ token: 'late-synthetic' }); await new Promise(done => setImmediate(done)); assert.equal(f.calls.length, 0);
});
