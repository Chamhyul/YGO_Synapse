'use strict';
const { createHash, randomBytes } = require('node:crypto');
const { membershipCsvParseMembers, membershipCsvValidateMembers, createMembershipCsvService } = require('./membershipCsvService');
const { resolveMembershipDriveSyncConfig, resolveSupabaseRosterConfig, rosterSwitch } = require('../config/membershipDriveSync');
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = code => Object.assign(new Error(code), { code });
function createMembershipDriveSync({ store, drive, folderId, now = Date.now }) {
  const folder = digest(folderId).slice(0, 16), service = createMembershipCsvService({ store, now });
  async function compare(previous, file) {
    if (/^[a-f0-9]{32}$/.test(previous.revision)) {
      const record = await store.status(previous.revision);
      if (record?.status !== 'completed') throw fail('MEMBERSHIP_DRIVE_STATE_INVALID');
      const source = /^drivecsv1:([a-f0-9]{16}):([a-f0-9]{32}):(\d+)$/.exec(record.actor);
      if (source && source[1] === folder) {
        const modifiedAt = Number(source[3]);
        if (!Number.isSafeInteger(modifiedAt)) throw fail('MEMBERSHIP_DRIVE_STATE_INVALID');
        if (file.modifiedAt < modifiedAt) return 'older';
        if (file.modifiedAt === modifiedAt) {
          if (source[2] !== file.signature.slice(0, 32)) throw fail('MEMBERSHIP_DRIVE_LATEST_AMBIGUOUS');
          return 'unchanged';
        }
        return null;
      }
    }
    // 원본 시각을 모르는 수동 적용은 서버 적용 시각을 보수적인 기준으로 삼는다.
    const cutoff=previous.updatedAt ?? previous.sourceCutoff;
    if (cutoff !== null && cutoff !== undefined) {
      if (!Number.isSafeInteger(cutoff) || cutoff < 0) throw fail('MEMBERSHIP_DRIVE_STATE_INVALID');
      if (file.modifiedAt <= cutoff) return 'older';
    }
    return null;
  }
  return async () => {
    const file = await drive.latest();
    if (!file) return { status: 'no_file' };
    const early = await compare(await store.read(), file);
    if (early) return { status: early };
    const members = membershipCsvParseMembers(await drive.download(file));
    const fingerprint = digest(JSON.stringify(members));
    const apply = async () => {
      // CSV 자원 대기 중 새 파일이 생겨도 저장 직전 다시 확인한다.
      const latest = await drive.latest();
      if (latest?.signature !== file.signature) throw fail('MEMBERSHIP_DRIVE_SOURCE_CHANGED');
      const previous = await store.read(), skip = await compare(previous, file);
      if (skip) return { status: skip };
      const old = previous.members.length ? membershipCsvValidateMembers(previous.members) : [];
      if (digest(JSON.stringify(old)) === fingerprint) return { status: 'same_content', count: members.length };
      const actor = `drivecsv1:${folder}:${file.signature.slice(0, 32)}:${file.modifiedAt}`;
      const result = await service.apply({ members, fingerprint, revision: previous.revision,
        operationId: randomBytes(16).toString('hex') }, actor);
      return { status: 'applied', count: result.count };
    };
    // 공통 writer는 수동 업로드와 같은 CSV 잠금·epoch를 사용한다.
    return store.withRequest ? store.withRequest(null, apply) : apply();
  };
}
function createMembershipDriveSyncHandler({ env = process.env,
  createRuntime = () => require('./userProfileWriterRuntime').createUserWriterRuntime(),
  createDrive = config => require('./membershipDriveClient').createManagedMembershipDriveClient(config),
  createSupabase = config => require('./supabaseYoutubeRoster').createManagedSupabaseYoutubeRoster(
    config, require('../config/firebase').admin.auth()),
  log = value => console.log(JSON.stringify(value)), now = Date.now, report = require('../utils/serverTaskLog').reportTask } = {}) {
  return ({ checkDrive = true } = {}) => report({job:'membership.drive',trigger:'schedule'}, async () => {
    let runtime, supabase;
    try {
      const config = checkDrive ? resolveMembershipDriveSyncConfig(env) : { enabled: false };
      if (!config.enabled) {
        if (!rosterSwitch(env)) return { status: 'disabled' };
        const claimsConfig=resolveSupabaseRosterConfig(env);
        if(!claimsConfig)throw fail('MEMBERSHIP_DRIVE_CONFIG_INVALID');
        supabase=createSupabase(claimsConfig);
        await supabase.ready?.();
        if(await supabase.syncClaims())throw fail('MEMBERSHIP_DRIVE_CLAIMS_PENDING');
        return {status:'claims_drained'};
      }
      let store;
      if (config.backend==='supabase') {
        supabase=createSupabase(config);
        await supabase.ready?.();
        store=supabase.store;
      } else {
        runtime=createRuntime();
        store=require('./membershipCsvRepository').getMembershipCsvStore({env,writerBinding:runtime.getProfileWriterBinding()});
      }
      let result;
      try {
        result=await createMembershipDriveSync({store,drive:createDrive(config),folderId:config.folderId,now})();
      } finally {
        if(supabase && await supabase.syncClaims())throw fail('MEMBERSHIP_DRIVE_CLAIMS_PENDING');
      }
      // 파일명·폴더/채널/계정 ID·CSV 본문·원문 오류는 기록하지 않는다.
      try { log({ event: 'membership_drive_sync', ...result }); } catch (_) { /* 관측 실패로 재적용하지 않는다. */ }
      return result;
    } catch (error) {
      const code = /^(MEMBERSHIP_DRIVE_|MEMBERSHIP_CSV_|CSV_WRITER_|WRITER_|USER_STORAGE_)[A-Z_]+$/.test(error?.code || '')
        ? error.code : 'MEMBERSHIP_DRIVE_SYNC_FAILED';
      throw fail(code);
    } finally {
      if (runtime || supabase) {
        try { await (supabase ? supabase.close() : runtime.closeProfileWriterRuntime()); }
        catch (_) { throw fail('MEMBERSHIP_DRIVE_CLOSE_FAILED'); }
      }
    }
  }, result => {
    const completed = ['applied', 'claims_drained'].includes(result.status);
    return {outcome:completed?'completed':['disabled','no_file','older','unchanged','same_content'].includes(result.status)?'skipped':'failed',
      reason:completed?'finished':result.status,memberCount:result.count};
  });
}
module.exports = { createMembershipDriveSync, createMembershipDriveSyncHandler };
