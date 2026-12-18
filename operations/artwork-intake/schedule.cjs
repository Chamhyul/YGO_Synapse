'use strict';
const { execFile } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { readJSON, put } = require('./sources.cjs');

const file='/output/monitor.json';
const interval=6*60*60*1000;
const heartbeat=60000;
const count = value => Number.isSafeInteger(value) && value>=0 ? value : 0;
const code = value => /^(HTTP_\d+|NETWORK_ERROR|RATE_LIMIT|INVALID_[A-Z_]+|INDEX_UNAVAILABLE|CARD_UNAVAILABLE|ENOENT|ENOSPC|EACCES|EIO|EROFS|INTAKE_FAILED)$/.test(value)
  ? value : 'INTAKE_FAILED';

function report(exit,stdout,stderr) {
  if (exit===75) return {status:'skipped',error:'INTAKE_ALREADY_RUNNING'};
  if (exit===124 || exit===137) return {status:'failed',error:'TIMEOUT'};
  if (exit!==0 && exit!==2) return {status:'failed',error:code(stderr.trim())};
  let result;
  try { result=JSON.parse(stdout); } catch { return {status:'failed',error:'INVALID_REPORT'}; }
  if (!result?.matching || !result.discovery) return {status:'failed',error:'INVALID_REPORT'};
  const {discovery:d,matching:m,index}=result;
  const warning=d.firstError || index?.error || (index?.mappingErrors ? 'MAPPING_ERROR' : null);
  return {status:exit===2 || warning ? 'warning':'success',
    error:warning ? warning==='MAPPING_ERROR'?warning:code(warning) : undefined,
    scanned:count(d.scanned),details:count(d.details),pending:count(d.pending),failedDetails:count(d.failures),
    lastSweepAt:count(d.lastSweepAt),active:count(result.active),new:count(result.new),
    missing:count(result.missing),changed:count(result.changed),collected:count(result.processed),
    compared:count(m.processed),collectionBacklog:count(result.remaining),matchBacklog:count(m.remaining),
    sourceErrors:result.sourceErrors || {},
    matched:count(m.matched),review:count(m.review),waiting:count(m.waiting),retry:count(result.retryScheduled)};
}

function run(args) {
  return new Promise(resolve=>{
    execFile('timeout',['-k','20s','90m','flock','-n','-E','75','-F','/output/.intake.lock',
      process.execPath,'intake/cli.cjs',...args],(error,out,err)=>resolve(report(error?.code??0,out,err)));
  });
}

function initial(previous,now) {
  const history=previous?.version===1 && Array.isArray(previous.history)?previous.history.slice(0,20):[];
  if (previous?.runningAt) history.unshift({startedAt:previous.runningAt,finishedAt:now,status:'failed',error:'INTERRUPTED'});
  const due=previous?.nextAt;
  return {version:1,interval,history:history.slice(0,20),lastSuccessAt:previous?.lastSuccessAt || null,
    runningAt:null,nextAt:!previous?.runningAt && due>now && due<=now+interval ? due : now};
}
function finish(state,startedAt,result,now) {
  state.history.unshift({startedAt,finishedAt:now,...result});
  state.history.length=Math.min(20,state.history.length);
  if (result.status==='success') state.lastSuccessAt=now;
  state.runningAt=null;
  state.nextAt=result.status==='skipped' ? now+5*heartbeat : startedAt+interval;
}

async function schedule(args) {
  const state=initial(await readJSON(file,null),Date.now());
  let last=Promise.resolve();
  function save() {
    const body=JSON.stringify({...state,heartbeatAt:Date.now()});
    last=last.then(()=>put(file,body));
    return last;
  }
  await save();
  // 절전이나 중단 뒤에는 밀린 회차를 한꺼번에 실행하지 않는다.
  setInterval(()=>{ void save(); },heartbeat);
  for (;;) {
    const delay=state.nextAt-Date.now();
    if (delay>0) { await sleep(Math.min(delay,heartbeat)); continue; }
    const startedAt=Date.now();
    state.runningAt=startedAt;
    state.nextAt=startedAt+interval;
    await save();
    const result=await run(args);
    finish(state,startedAt,result,Date.now());
    await save();
    console.log(JSON.stringify(state.history[0]));
  }
}
if (require.main===module) schedule(process.argv.slice(2)).catch(()=>{
  console.error('SCHEDULER_FAILED');
  process.exit(1);
});
module.exports={report,initial,finish,interval};
