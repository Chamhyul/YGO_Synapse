'use strict';

const csv = require('./membershipCsvWriterContract');
const { normalizeSourceMembership } = require('./membershipPolicy');
const { lockRoster } = require('./supabaseMembershipLocks');

const fail = code => Object.assign(new Error(code), { code });
const operationId = /^[a-f0-9]{32}$/;
const legacyRevision = /^legacy-[a-f0-9]{64}$/;
const accountPatterns = { youtube: /^UC[A-Za-z0-9_-]{22}$/, discord: /^\d{17,20}$/ };

async function activeRoster(adapter) {
  const control = await adapter.read('csv/control');
  const { active, operations } = csv.controlValue(control.value);
  if (!active) return null;
  const candidate = await adapter.read('csv/candidate/' + active.revision);
  const value = csv.candidateValue(candidate.value);
  if (value.fingerprint !== active.fingerprint || value.members.length !== active.count) {
    throw fail('MEMBERSHIP_CUTOVER_ROSTER_INVALID');
  }

  const publicRevision = csv.revisionOf(control.value);
  if (legacyRevision.test(publicRevision)) {
    const newest = Math.max(0, ...value.members.map(row => row.updatedAt ?? 0));
    return { members: value.members, sourceRevision: publicRevision, sourceCutoff: newest || null, updatedAt: null };
  }
  if (!operationId.test(publicRevision) || publicRevision !== active.revision) throw fail('MEMBERSHIP_CUTOVER_ROSTER_INVALID');
  const saved = operations[publicRevision] || (await adapter.read('csv/operation/' + publicRevision)).value;
  if (saved?.status !== 'completed') throw fail('MEMBERSHIP_CUTOVER_ROSTER_INVALID');
  csv.checkSnapshot([{ ...control, value: { ...control.value, operations: { [publicRevision]: saved } } }, candidate]);
  const tiers = new Map();
  for (const row of value.members) tiers.set(row.levelName, (tiers.get(row.levelName) || 0) + 1);
  const result = saved.legacyResult || {
    revision: publicRevision, updatedAt: saved.completedAt, count: value.members.length,
    tiers: [...tiers].map(([levelName, count]) => ({ levelName, count })),
  };
  return { members: value.members, updatedAt: Object.hasOwn(active,'publicUpdatedAt') ? active.publicUpdatedAt : active.updatedAt,
    operation: { id: publicRevision, binding: saved.binding, actor: saved.actor,
      revision: saved.revision || 'initial', startedAt: saved.startedAt, result } };
}

function membershipRow(entry) {
  const raw = entry.value?.settings?.membership;
  if (raw == null) return null;
  const uid = entry.key?.startsWith('fs/users/') ? entry.key.slice(9) : '';
  if (!uid || uid.length > 128 || uid.includes('/') || uid.includes('\0') || typeof raw !== 'object'
      || Array.isArray(raw) || !['active', 'none'].includes(raw.status)
      || ![undefined, 'none', 'account', 'csv', 'discord'].includes(raw.type)) throw fail('MEMBERSHIP_CUTOVER_PROFILE_INVALID');
  const source = normalizeSourceMembership(raw);
  const provider = source.verificationRequired ? null : raw.type === 'csv' ? 'youtube' : raw.type === 'discord' ? 'discord' : null;
  const accountId = provider === 'youtube' ? source.userChannelId : provider === 'discord' ? source.discordId : null;
  const levelName = source.status === 'active' ? source.levelName : null;
  if (provider && (typeof accountId !== 'string' || !accountPatterns[provider].test(accountId))
      || levelName !== null && (typeof levelName !== 'string' || !levelName.trim() || levelName.length > 200)) {
    throw fail('MEMBERSHIP_CUTOVER_PROFILE_INVALID');
  }
  return { row: { user_id: uid, provider, provider_account_id: accountId, status: source.status, level_name: levelName },
    needsVerification: source.verificationRequired === true };
}

async function inheritMembership({ binding, backend, epoch, pool, apply = false, writersDrained = false }) {
  const { transition, profileAdapters, csvAdapters } = binding;
  const runId = transition.runId;
  if (!['legacy', 'rtdb'].includes(backend) || !/^[a-f0-9]{32}$/.test(runId || '')
      || !Number.isSafeInteger(epoch) || epoch < 1 || apply && (!writersDrained || !pool)) throw fail('MEMBERSHIP_CUTOVER_INVALID');
  async function checkSource() {
    const state = await transition.inspect();
    if (state.backend !== backend || state.epoch !== epoch || apply
        && (state.phase !== 'draining' || state.unresolved !== 0 || state.externalUnresolved !== 0 || state.copying)) {
      throw fail('MEMBERSHIP_CUTOVER_SOURCE_NOT_DRAINED');
    }
  }
  async function receipt(client) {
    const { rows: [previous] } = await client.query('select run_id,backend,epoch,report from app.membership_cutover');
    if (!previous) return null;
    if (previous.run_id !== runId || previous.backend !== backend || Number(previous.epoch) !== epoch) {
      throw fail('MEMBERSHIP_CUTOVER_SOURCE_MISMATCH');
    }
    return { ...previous.report, status: 'already_applied' };
  }
  if (apply) {
    const { rows: [role] } = await pool.query(`select pg_has_role(current_user,'synapse_membership_importer','USAGE')
      and not rolsuper and not rolbypassrls as allowed from pg_roles where rolname=current_user`);
    if (role?.allowed !== true) throw fail('MEMBERSHIP_CUTOVER_DATABASE_ROLE_INVALID');
    const previous = await receipt(pool);
    if (previous) return previous;
  }

  await checkSource();
  const [profiles, roster] = await Promise.all([profileAdapters[backend].snapshot(), activeRoster(csvAdapters[backend])]);
  const members = roster?.members || [];
  const levels = new Map(members.map(row => [row.channelId, row.levelName]));
  const report = { status: 'preview', scanned: 0, memberships: 0, discord: 0, youtube: 0, none: 0, unknown: 0,
    requiresVerification: 0, rosterMembers: members.length, rosterConflicts: 0 };
  const rows = [];
  for (const entry of profiles) {
    if (!entry.exists) continue;
    report.scanned++;
    const mapped = membershipRow(entry);
    if (!mapped) { report.unknown++; continue; }
    const { row, needsVerification } = mapped;
    if (needsVerification) report.requiresVerification++;
    if (row.provider) report[row.provider]++;
    if (row.status === 'none') report.none++;
    if (row.provider === 'youtube' && row.status === 'active' && levels.get(row.provider_account_id) !== row.level_name) {
      report.rosterConflicts++;
    }
    rows.push(row);
  }
  report.memberships = rows.length;
  await checkSource();
  if (!apply) return report;
  if (report.rosterConflicts) throw fail('MEMBERSHIP_CUTOVER_ROSTER_CONFLICT');

  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query("set local lock_timeout = '5s'");
    // 정상 인증 완료 및 명단 발행과 같은 잠금 아래 빈 대상·원본을 다시 검사한다.
    await lockRoster(client);
    const previous = await receipt(client);
    if (previous) { await client.query('rollback'); return previous; }
    const { rows: [target] } = await client.query(`select exists(select 1 from app.user_memberships)
      or exists(select 1 from app.youtube_roster_state) or exists(select 1 from app.youtube_roster_members)
      or exists(select 1 from app.youtube_roster_operations) as occupied`);
    if (target.occupied) throw fail('MEMBERSHIP_CUTOVER_TARGET_NOT_EMPTY');
    await checkSource();
    for (let offset = 0; offset < rows.length; offset += 500) {
      const batch = JSON.stringify(rows.slice(offset, offset + 500));
      const { rowCount } = await client.query(`insert into app.user_memberships(user_id,provider,provider_account_id,status,level_name)
        select m.user_id,m.provider,m.provider_account_id,m.status,m.level_name
        from jsonb_to_recordset($1::jsonb) as m(user_id text,provider text,provider_account_id text,status text,level_name text)
        join app.user_subjects s on s.user_id=m.user_id`, [batch]);
      if (rowCount !== Math.min(500, rows.length - offset)) throw fail('MEMBERSHIP_CUTOVER_SUBJECT_MISSING');
    }
    if (roster) {
      const op = roster.operation;
      if (op) await client.query(`insert into app.youtube_roster_operations(id,binding,actor,revision,started_at,status,result)
        values($1,$2,$3,$4,$5,'completed',$6)`, [op.id,op.binding,op.actor,op.revision,op.startedAt,op.result]);
      await client.query(`insert into app.youtube_roster_members(channel_id,member_name,level_name)
        select "channelId","memberName","levelName" from jsonb_to_recordset($1::jsonb)
        as m("channelId" text,"memberName" text,"levelName" text)`, [JSON.stringify(members)]);
      await client.query(`insert into app.youtube_roster_state(singleton,revision,operation_id,updated_at,source_revision,source_cutoff_at)
        values(true,1,$1,$2,$3,$4)`, [op?.id ?? null, roster.updatedAt, roster.sourceRevision ?? null,
        roster.updatedAt == null ? roster.sourceCutoff ?? Date.now() : null]);
    }
    await client.query('insert into app.membership_cutover(run_id,backend,epoch,report) values($1,$2,$3,$4)',
      [runId,backend,epoch,report]);
    await client.query('commit');
    return { ...report, status: 'applied' };
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally { client.release(); }
}

module.exports = { inheritMembership };
