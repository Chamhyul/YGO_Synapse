#!/usr/bin/env node
'use strict';

const { resolveProfileWriterConfig } = require('../functions/config/userProfileWriter');
const { resolveCardApiStorage } = require('../functions/config/cardApiStorage');

async function main(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write('--backend legacy|rtdb --epoch N [--apply --writers-drained]\n');
    return 0;
  }
  const [sourceFlag, backend, epochFlag, rawEpoch, ...mode] = args;
  const epoch = Number(rawEpoch);
  const apply = mode.length === 2 && mode[0] === '--apply' && mode[1] === '--writers-drained';
  if (sourceFlag !== '--backend' || !['legacy', 'rtdb'].includes(backend) || epochFlag !== '--epoch'
      || !/^[1-9]\d*$/.test(rawEpoch || '') || !Number.isSafeInteger(epoch) || mode.length && !apply) {
    process.stderr.write('{"code":"CARD_API_INHERIT_INVALID_ARGUMENT"}\n');
    return 2;
  }
  let runtime, access, pool;
  try {
    const writer = resolveProfileWriterConfig();
    if (writer.mode !== 'production') throw new Error();
    const config = resolveCardApiStorage(process.env, { management: true });
    runtime = require('../functions/services/userProfileWriterRuntime');
    const binding = runtime.getProfileWriterBinding();
    if (binding.transition.runId !== writer.runId) throw new Error();
    if (process.env.USER_CUTOVER_TARGET_SCHEMA) {
      const { createCutoverPool } = require('../functions/config/cutoverPool');
      pool = createCutoverPool({connectionString:config.databaseUrl,max:1,connectionTimeoutMillis:5000,query_timeout:10000});
    }
    access = require('../functions/services/supabaseCardApiAccess').createSupabaseCardApiAccess({...config,pool});
    const result = await access.inherit(binding, backend, epoch, { apply, writersDrained: apply });
    process.stdout.write(JSON.stringify(result) + '\n');
    return 0;
  } catch (error) {
    const code = /^CARD_API_[A-Z_]+$/.test(error.code || '') ? error.code : 'CARD_API_INHERIT_FAILED';
    process.stderr.write(JSON.stringify({ code }) + '\n');
    return 1;
  } finally {
    await Promise.all([access?.close(), pool?.end(), runtime?.closeProfileWriterRuntime()]);
  }
}

if (require.main === module) main().then(code => { process.exitCode = code; }, () => { process.exitCode = 1; });
module.exports = { main };
