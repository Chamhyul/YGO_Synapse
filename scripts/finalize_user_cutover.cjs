#!/usr/bin/env node
'use strict';
const {resolveProfileWriterConfig} = require('../functions/config/userProfileWriter');
const {resolveCutoverUrl} = require('../functions/config/cutoverWriteGate');

async function main(args=process.argv.slice(2)) {
  if (args.length===1 && args[0]==='--help') {
    process.stdout.write('--backend legacy|rtdb --epoch N [--apply --writers-drained --review-digest HEX]\n');
    return 0;
  }
  const [backendFlag,backend,epochFlag,rawEpoch,...flags]=args;
  const epoch=Number(rawEpoch);
  const apply=flags.length===4 && flags[0]==='--apply' && flags[1]==='--writers-drained'
    && flags[2]==='--review-digest' && /^[a-f0-9]{64}$/.test(flags[3]);
  if (backendFlag!=='--backend' || !['legacy','rtdb'].includes(backend) || epochFlag!=='--epoch'
      || !/^[1-9]\d*$/.test(rawEpoch || '') || !Number.isSafeInteger(epoch) || flags.length && !apply) {
    process.stderr.write('{"code":"CUTOVER_RELEASE_INVALID"}\n');
    return 2;
  }
  let pool,runtime;
  try {
    const source=resolveProfileWriterConfig();
    if (source.mode!=='production') throw Error();
    const connectionString=resolveCutoverUrl(process.env,true);
    runtime=require('../functions/services/userProfileWriterRuntime');
    const binding=runtime.getProfileWriterBinding();
    if (binding.transition.runId!==source.runId) throw Error();
    const {Pool}=require('../functions/node_modules/pg');
    pool=new Pool({connectionString,max:1,connectionTimeoutMillis:5000,statement_timeout:30000});
    const {finalizeCutover}=require('../functions/services/cutoverRelease');
    const result=await finalizeCutover({binding,pool,backend,epoch,reviewDigest:apply?flags[3]:undefined});
    process.stdout.write(JSON.stringify(result)+'\n');
    return 0;
  } catch (error) {
    const code=/^(CUTOVER_RELEASE_|WRITER_RELEASE_)[A-Z_]+$/.test(error.code || '') ? error.code : 'CUTOVER_RELEASE_FAILED';
    process.stderr.write(JSON.stringify({code})+'\n');
    return 1;
  } finally { await Promise.all([pool?.end(),runtime?.closeProfileWriterRuntime()]); }
}
if (require.main===module) main().then(code=>{process.exitCode=code;},()=>{process.exitCode=1;});
module.exports={main};
