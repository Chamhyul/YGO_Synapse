'use strict';

const fail = code => Object.assign(new Error(code), {code});
const rowset = 'jsonb_to_recordset($1::jsonb) as source(user_id text,operation_id text,fingerprint text,status text,result jsonb)';

async function inheritImportReceipts({ transition, backend, epoch, pool, apply = false, writersDrained = false }) {
  const runId = transition.runId;
  if (!['legacy','rtdb'].includes(backend) || !/^[a-f0-9]{32}$/.test(runId || '')
      || !Number.isSafeInteger(epoch) || epoch < 1 || apply && (!writersDrained || !pool)) throw fail('IMPORT_CUTOVER_INVALID');
  async function prior(client) {
    const { rows:[row] } = await client.query('select run_id,backend,epoch,report from app.import_receipt_cutover');
    if (!row) return null;
    if (row.run_id !== runId || row.backend !== backend || Number(row.epoch) !== epoch) throw fail('IMPORT_CUTOVER_SOURCE_MISMATCH');
    return {...row.report,status:'already_applied'};
  }
  if (apply) {
    const { rows:[role] } = await pool.query(`select pg_has_role(current_user,'synapse_import_receipt_importer','USAGE')
      and not rolsuper and not rolbypassrls as allowed from pg_roles where rolname=current_user`);
    if (role?.allowed !== true) throw fail('IMPORT_CUTOVER_DATABASE_ROLE_INVALID');
    const existing = await prior(pool);
    if (existing) return existing;
  }
  const source = await transition.collectImportReceipts({backend,epoch},{requireDrained:apply});
  const report = {status:'preview',archivedOperations:source.archived,retainedOperations:source.retained,
    completed:0,cancelled:0,pending:0};
  for (const receipt of source.receipts) report[receipt.status]++;
  if (!apply) return report;
  if (report.pending) throw fail('IMPORT_CUTOVER_PENDING');

  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query("set local lock_timeout = '5s'");
    await client.query("select pg_advisory_xact_lock(hashtextextended('app.import_receipt_cutover',0))");
    const existing = await prior(client);
    if (existing) { await client.query('rollback'); return existing; }
    const { rows:[target] } = await client.query(`select verified,
      exists(select 1 from app.inventory_import_receipts) as occupied from app.import_receipt_coverage where singleton`);
    if (!target || target.verified || target.occupied) throw fail('IMPORT_CUTOVER_TARGET_NOT_EMPTY');
    await source.check();
    for (let offset = 0; offset < source.receipts.length; offset += 16) {
      const batch = source.receipts.slice(offset,offset + 16), payload = JSON.stringify(batch);
      await client.query(`insert into app.inventory_import_receipts(user_id,operation_id,fingerprint,status,result)
        select user_id,operation_id,fingerprint,status,result from ${rowset}`,[payload]);
      const { rowCount } = await client.query(`select 1 from ${rowset}
        join app.inventory_import_receipts r using (user_id,operation_id)
        where r.status=source.status and r.fingerprint=source.fingerprint
          and r.result is not distinct from source.result and r.bound_generation is null`,[payload]);
      if (rowCount !== batch.length) throw fail('IMPORT_CUTOVER_TARGET_MISMATCH');
    }
    const { rows:[count] } = await client.query('select count(*)::int as total from app.inventory_import_receipts');
    if (count.total !== source.receipts.length) throw fail('IMPORT_CUTOVER_TARGET_MISMATCH');
    await source.check();
    await client.query('insert into app.import_receipt_cutover(run_id,backend,epoch,report) values($1,$2,$3,$4)',
      [runId,backend,epoch,report]);
    const opened = await client.query('update app.import_receipt_coverage set verified=true where singleton and not verified');
    if (opened.rowCount !== 1) throw fail('IMPORT_CUTOVER_TARGET_MISMATCH');
    await client.query('commit');
    return {...report,status:'applied'};
  } catch (error) {
    await client.query('rollback').catch(()=>{});
    if (error.code === '23503') throw fail('IMPORT_CUTOVER_SUBJECT_MISSING');
    throw error;
  } finally { client.release(); }
}

module.exports = {inheritImportReceipts};
