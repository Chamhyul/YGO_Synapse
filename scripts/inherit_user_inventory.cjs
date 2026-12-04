#!/usr/bin/env node
'use strict';

const { resolveProfileWriterConfig } = require('../functions/config/userProfileWriter');
const { resolveUserInventoryImportConfig } = require('../functions/config/membershipDriveSync');

async function main(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write('--backend legacy|rtdb --epoch N [--apply --writers-drained]\n');
    return 0;
  }
  const [backendFlag,backend,epochFlag,rawEpoch,...mode] = args;
  const epoch = Number(rawEpoch);
  const apply = mode.length === 2 && mode[0] === '--apply' && mode[1] === '--writers-drained';
  if (backendFlag !== '--backend' || !['legacy','rtdb'].includes(backend) || epochFlag !== '--epoch'
      || !/^[1-9]\d*$/.test(rawEpoch || '') || !Number.isSafeInteger(epoch) || mode.length && !apply) {
    process.stderr.write('{"code":"USER_INVENTORY_CUTOVER_INVALID"}\n');
    return 2;
  }
  let runtime,pool;
  try {
    const source = resolveProfileWriterConfig();
    if (source.mode !== 'production' || !process.env.CLOUD_RUN_JOB || !process.env.CLOUD_RUN_EXECUTION) throw new Error();
    const target = apply ? resolveUserInventoryImportConfig() : null;
    runtime = require('../functions/services/userProfileWriterRuntime');
    const binding = runtime.getProfileWriterBinding();
    if (binding.transition.runId !== source.runId) throw new Error();
    if (target) {
      const { createCutoverPool } = require('../functions/config/cutoverPool');
      pool = createCutoverPool({connectionString:target.databaseUrl,max:1,connectionTimeoutMillis:5000,statement_timeout:15000});
    }
    const { inheritUserInventory } = require('../functions/services/supabaseUserInventoryCutover');
    const report = await inheritUserInventory({binding,backend,epoch,pool,apply,writersDrained:apply});
    process.stdout.write(JSON.stringify(report) + '\n');
    return 0;
  } catch (error) {
    const code = /^(USER_INVENTORY_CUTOVER_|WRITER_)[A-Z_]+$/.test(error.code || '') ? error.code : 'USER_INVENTORY_CUTOVER_FAILED';
    process.stderr.write(JSON.stringify({code}) + '\n');
    return 1;
  } finally { await Promise.all([pool?.end(),runtime?.closeProfileWriterRuntime()]); }
}

if (require.main === module) main().then(code=>{process.exitCode=code;},()=>{process.exitCode=1;});
module.exports = {main};
