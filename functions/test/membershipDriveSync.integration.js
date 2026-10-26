'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { fixture } = require('./commonWriterFixture.cjs');
const { createMembershipDriveSync } = require('../services/membershipDriveSync');
const { fileValue } = require('../services/membershipDriveClient');
const folderId = 'synthetic-drive-folder', channel = n => 'UC' + String(n).padStart(22, '0');
const csv = n => `회원,프로필에 연결,현재 등급\n합성 회원,https://youtube.com/channel/${channel(n)},합성 등급`;
const file = (n, at) => fileValue({ id: `synthetic-file-${n}`, name: '합성.csv', mimeType: 'text/csv',
  modifiedTime: new Date(at).toISOString(), size: String(Buffer.byteLength(csv(n))), version: '1',
  md5Checksum: createHash('md5').update(csv(n)).digest('hex'), parents: [folderId], trashed: false }, folderId);
async function flip(f) {
  const writer = await f.binding.transition.route();
  await f.binding.transition.copy(writer); await f.binding.transition.drain(writer); await f.binding.transition.activate(writer);
}
function drive(n, at) { return { latest: async () => file(n, at), download: async () => csv(n) }; }
for (const backend of ['legacy', 'rtdb']) test(`${backend} 실제 CSV 저장·원본 지문·중복·양방향 전환과 사용자 보존`, async () => {
  const f = await fixture(), at = Date.now() - 1000;
  try {
    await f.binding.transition.initialize(); await f.binding.repository.completeRegistration(f.uid, { terms: 'test', privacy: 'test' });
    await f.binding.repository.updateSettings(f.uid, { theme: 'dark', membership: { type: 'discord', status: 'active', levelName: '합성 Discord' } });
    if (backend === 'rtdb') await flip(f);
    const before = await f.binding.repository.read(f.uid);
    const run = createMembershipDriveSync({ store: f.binding.membershipCsv, drive: drive(1, at), folderId });
    assert.deepEqual(await run(), { status: 'applied', count: 1 });
    const revision = (await f.binding.membershipCsv.read()).revision;
    const operation = await f.binding.membershipCsv.status(revision);
    assert.equal(operation.status, 'completed'); assert.match(operation.actor, /^drivecsv1:/);
    assert.deepEqual(await run(), { status: 'unchanged' });
    await flip(f); assert.deepEqual(await run(), { status: 'unchanged' });
    const newer = createMembershipDriveSync({ store: f.binding.membershipCsv, drive: drive(2, at + 1), folderId });
    await newer();
    assert.equal(await f.binding.membershipCsv.readMember(channel(1)), null);
    assert.equal((await f.binding.membershipCsv.readMember(channel(2))).levelName, '합성 등급');
    await flip(f); assert.deepEqual(await newer(), { status: 'unchanged' });
    assert.deepEqual(await f.binding.repository.read(f.uid), before);
    assert.equal((await f.binding.membershipCsv.status(revision)).status, 'completed');
    assert.equal((await f.binding.transition.inspect()).unresolved, 0);
    assert.equal((await f.binding.transition.inspect()).externalUnresolved, 0);
  } finally { await f.close(); }
});
test('실제 공통 writer의 동시 자동 실행은 최신 파일을 보존하고 실패 후보를 활성화하지 않는다', async () => {
  const f = await fixture(), at = Date.now() - 1000;
  try {
    await f.binding.transition.initialize(); await flip(f);
    const older = createMembershipDriveSync({ store: f.binding.membershipCsv, drive: drive(1, at), folderId });
    const newer = createMembershipDriveSync({ store: f.binding.membershipCsv, drive: drive(2, at + 1), folderId });
    await Promise.all([older(), newer()]);
    assert.equal((await f.binding.membershipCsv.read()).members[0].channelId, channel(2));
    const revision = (await f.binding.membershipCsv.read()).revision;
    const broken = createMembershipDriveSync({ store: { ...f.binding.membershipCsv,
      stage: async () => { throw Error('합성 후보 저장 실패'); } }, drive: drive(3, at + 2), folderId });
    await assert.rejects(broken());
    assert.equal((await f.binding.membershipCsv.read()).revision, revision);
    assert.equal((await f.binding.transition.inspect()).unresolved, 0);
    assert.equal((await f.binding.transition.inspect()).externalUnresolved, 0);
  } finally { await f.close(); }
});
test('실제 selector를 사용하는 예약 handler는 안전한 집계만 기록하고 실패도 원문 없이 종료한다', async () => {
  const f = await fixture(), events = [], at = Date.now() - 1000; let closes = 0;
  try {
    await f.binding.transition.initialize(); await flip(f);
    const { createMembershipDriveSyncHandler } = f.load('functions/services/membershipDriveSync.js');
    const env = { ...f.env, MEMBERSHIP_DRIVE_SYNC_ENABLED: 'true', MEMBERSHIP_DRIVE_FOLDER_ID: folderId,
      MEMBERSHIP_DRIVE_READER_SERVICE_ACCOUNT: `drive-reader@${f.env.GCLOUD_PROJECT}.iam.gserviceaccount.com` };
    const options = { env, createRuntime: () => ({ getProfileWriterBinding: () => f.binding,
      closeProfileWriterRuntime: async () => { closes++; } }), createDrive: () => drive(1, at), log: event => events.push(event) };
    assert.equal((await createMembershipDriveSyncHandler(options)()).status, 'applied');
    assert.deepEqual(events, [{ event: 'membership_drive_sync', status: 'applied', count: 1 }]);
    const failure = createMembershipDriveSyncHandler({ ...options,
      createDrive: () => ({ latest: async () => { throw Error('합성 원문/토큰/회원'); } }) });
    await assert.rejects(failure(), error => error.code === 'MEMBERSHIP_DRIVE_SYNC_FAILED' && error.message === error.code);
    assert.equal(closes, 2); assert.equal(events.length, 1);
  } finally { await f.close(); }
});
