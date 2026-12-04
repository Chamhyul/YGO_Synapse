'use strict';

const {createHash} = require('node:crypto');
const fail = code => Object.assign(new Error(code),{code});
const reviewSql = `
  select u.report as accounts,m.report as membership,r.report as imports,s.imported as sessions,k.imported as keys,
    jsonb_build_object(
      'subjects',(select count(user_id) from app.user_subjects),
      'profiles',(select count(user_id) from app.user_profiles),
      'active',(select count(user_id) from app.inventory_heads where state='active'),
      'empty',(select count(h.user_id) from app.inventory_heads h where h.state='active'
        and not exists (select 1 from app.inventory_items i where i.user_id=h.user_id)),
      'profilelessMembers',(select count(h.user_id) from app.inventory_heads h where h.state='active'
        and not exists (select 1 from app.user_profiles p where p.user_id=h.user_id)),
      'deleted',(select count(user_id) from app.inventory_heads where state='deleted'),
      'locations',(select count(user_id) from app.storage_locations),
      'items',(select count(user_id) from app.inventory_items),
      'quantity',(select coalesce(sum(quantity),0)::text from app.inventory_items),
      'memberships',(select count(user_id) from app.user_memberships),
      'rosterMembers',(select count(channel_id) from app.youtube_roster_members),
      'completed',(select count(status) from app.inventory_import_receipts where status='completed'),
      'cancelled',(select count(status) from app.inventory_import_receipts where status='cancelled'),
      'pending',(select count(status) from app.inventory_import_receipts where status not in ('completed','cancelled')),
      'sessions',(select count(user_id) from app.admin_web_sessions),
      'keys',(select count(key_id) from app.card_api_keys)
    ) as actual
  from app.transition_cutover_evidence e
  join app.user_inventory_cutover u using (singleton)
  join app.membership_cutover m using (singleton)
  join app.import_receipt_cutover r using (singleton)
  join app.admin_session_cutover s using (singleton)
  join app.card_api_cutover k using (singleton)
  where e.run_id=$1 and e.backend=$2 and e.epoch=$3`;
const metrics = {
  accounts:['subjects','profiles','active','empty','profilelessMembers','deleted','locations','items','quantity'],
  membership:['memberships','rosterMembers'],
  imports:['completed','cancelled','pending'],
};
async function finalizeCutover({binding,pool,backend,epoch,reviewDigest}) {
  const runId = binding.transition.runId;
  if (!/^[a-f0-9]{32}$/.test(runId || '') || !['legacy','rtdb'].includes(backend) || !Number.isSafeInteger(epoch) || epoch<1
      || reviewDigest !== undefined && !/^[a-f0-9]{64}$/.test(reviewDigest)) throw fail('CUTOVER_RELEASE_INVALID');
  const client = await pool.connect();
  try {
    await client.query(reviewDigest ? 'begin isolation level repeatable read' : 'begin isolation level repeatable read read only');
    const {rows:[role]} = await client.query(`select pg_has_role(current_user,'synapse_cutover_releaser','USAGE')
      and not rolsuper and not rolbypassrls as allowed from pg_roles where rolname=current_user`);
    if (role?.allowed!==true) throw fail('CUTOVER_RELEASE_ROLE_INVALID');
    const {rows:[previous]} = await client.query('select run_id,backend,epoch::text,review_digest from app.transition_release');
    if (previous) {
      if (previous.run_id!==runId || previous.backend!==backend || previous.epoch!==String(epoch)
          || reviewDigest && previous.review_digest!==reviewDigest) throw fail('CUTOVER_RELEASE_SOURCE_MISMATCH');
      await client.query('commit');
      return {status:'already_released',reviewDigest:previous.review_digest};
    }
    const {check} = await binding.transition.cutoverCheckpoint({backend,epoch},{requireDrained:true,kind:'RELEASE'});
    await binding.adminRequests.auditLegacyLocks();
    const {rows:[row]} = await client.query(reviewSql,[runId,backend,epoch]);
    if (!row) throw fail('CUTOVER_RELEASE_INCOMPLETE');
    const expected = {sessions:row.sessions,keys:row.keys};
    for (const [section,fields] of Object.entries(metrics)) {
      for (const field of fields) expected[field]=row[section]?.[field];
    }
    if (Object.entries(expected).some(([key,value])=>value===undefined || row.actual[key]!==value)
        || row.actual.pending!==0 || row.membership.rosterConflicts!==0) throw fail('CUTOVER_RELEASE_REVIEW_MISMATCH');
    const digest = createHash('sha256').update(JSON.stringify([runId,backend,epoch,expected])).digest('hex');
    if (reviewDigest && reviewDigest!==digest) throw fail('CUTOVER_RELEASE_DIGEST_MISMATCH');
    await check();
    if (reviewDigest) await client.query('insert into app.transition_release(run_id,backend,epoch,review_digest) values($1,$2,$3,$4)',
      [runId,backend,epoch,digest]);
    await client.query('commit');
    return {status:reviewDigest?'released':'preview',reviewDigest:digest,counts:expected};
  } catch (error) {
    await client.query('rollback').catch(()=>{});
    throw error;
  } finally { client.release(); }
}
module.exports = {finalizeCutover};
