#!/usr/bin/env node
'use strict';

const { resolveProfileWriterConfig } = require('../functions/config/userProfileWriter');
const { resolveAdminSessionImportUrl } = require('../functions/config/adminSessionStorage');

function parseArgs(args) {
  const [sourceFlag, backend, epochFlag, rawEpoch, ...mode] = args;
  const epoch = Number(rawEpoch);
  const apply = mode.join(' ') === '--apply --writers-drained' && mode.length === 2;
  if (sourceFlag !== '--backend' || !['legacy', 'rtdb'].includes(backend) || epochFlag !== '--epoch'
      || !/^[1-9]\d*$/.test(rawEpoch || '') || !Number.isSafeInteger(epoch) || (mode.length && !apply)) {
    throw Object.assign(new Error('관리자 세션 승계 인자를 확인해 주세요.'), { code: 'ADMIN_SESSION_CUTOVER_INVALID' });
  }
  return { backend, epoch, apply, writersDrained: apply };
}

async function main(args = process.argv.slice(2), env = process.env) {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write('--backend legacy|rtdb --epoch N [--apply --writers-drained]\n');
    return 0;
  }
  let runtime, pool, result, failure;
  try {
    const options = parseArgs(args);
    const config = resolveProfileWriterConfig(env);
    if (config.mode !== 'production') throw Object.assign(new Error('관리형 운영 Job이 필요합니다.'), { code: 'USER_STORAGE_CONFIG_INVALID' });
    const databaseUrl = options.apply ? resolveAdminSessionImportUrl(env) : undefined;
    const { moveAdminSessions, openAdminSessionImportPool } = require('../functions/services/adminSessionCutover');
    runtime = require('../functions/services/userProfileWriterRuntime');
    const binding = runtime.getProfileWriterBinding();
    if (binding.transition.runId !== config.runId) throw Object.assign(new Error('writer 실행 ID가 다릅니다.'), { code: 'USER_STORAGE_CONFIG_INVALID' });
    if (databaseUrl) pool = openAdminSessionImportPool(databaseUrl);
    result = await moveAdminSessions({ binding, pool, ...options });
  } catch (error) {
    failure = error;
  } finally {
    const closing = await Promise.allSettled([pool?.end(), runtime?.closeProfileWriterRuntime()]);
    failure ||= closing.find(outcome => outcome.status === 'rejected')?.reason;
  }
  if (failure) {
    const code = /^(ADMIN_SESSION_CUTOVER_[A-Z_]+|USER_STORAGE_CONFIG_INVALID)$/.test(failure.code || '')
      ? failure.code : 'ADMIN_SESSION_CUTOVER_FAILED';
    process.stderr.write(JSON.stringify({ code }) + '\n');
    return code === 'ADMIN_SESSION_CUTOVER_INVALID' ? 2 : 1;
  }
  process.stdout.write(JSON.stringify(result) + '\n');
  return 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; });
module.exports = { parseArgs, main };
