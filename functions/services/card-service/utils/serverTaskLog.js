'use strict';
// 서버 작업 공통 기록 형식. Node 내장 기능만 쓰며 저장소·인증·외부 요청은 추가하지 않는다.
const { randomBytes } = require('node:crypto');
const EVENT = 'server_task_v1';
const JOBS = Object.freeze({'cards.full':'cards','cards.quick':'cards','cards.resume':'cards','cards.manual':'cards','membership.drive':'membership','storage.history':'maintenance'});
const OUTCOMES = ['completed','skipped','stopped','partial','failed'];
const REASONS = ['finished','no_changes','no_file','older','unchanged','same_content','disabled','locked','stale','requested_stop','partial','unknown'];
const COUNTS = ['memberCount','crawled','skipped','failed','newPacks','remainingPacks','moved','removedEvents','nativeMoved'];
function errorKind(error) {
  const message = String(error?.code || error?.message || '');
  return /timeout|deadline|timed out/i.test(message) ? 'timeout'
    : /ECONN|ENOTFOUND|network|socket/i.test(message) ? 'network'
    : /CONFIG|USER_STORAGE|INVALID_ENV/i.test(message) ? 'configuration'
    : /WRITER_|CSV_WRITER_|FIRESTORE|STORAGE/i.test(message) ? 'storage' : 'unknown';
}
function createTaskReporter({emit = entry => console.info(JSON.stringify(entry)), now = Date.now,
  id = () => randomBytes(16).toString('hex')} = {}) {
  return async ({job,trigger}, work, summarize = () => ({outcome:'completed',reason:'finished'})) => {
    if (!Object.hasOwn(JOBS,job) || !['schedule','queue','manual'].includes(trigger)) return work();
    const started = now();
    function record(summary) {
      try {
        if (summary?.suppress === true) return;
        const entry = {event:EVENT,id:id(),job,trigger,outcome:OUTCOMES.includes(summary?.outcome)?summary.outcome:'failed',
          reason:REASONS.includes(summary?.reason)?summary.reason:'unknown',occurredAt:new Date(now()).toISOString(),
          durationMs:Math.min(3600000,Math.max(0,now()-started)),severity:'INFO',message:'서버 작업 결과'};
        if (['timeout','network','configuration','storage','unknown'].includes(summary?.errorKind)) entry.errorKind=summary.errorKind;
        for (const key of COUNTS) if (Number.isSafeInteger(summary?.[key]) && summary[key]>=0 && summary[key]<=100000000) entry[key]=summary[key];
        const sent=emit(entry);if(sent?.catch)sent.catch(()=>{});
      } catch (_) { /* 기록 장애는 업무 결과·재시도·정리를 변경하지 않는다. */ }
    }
    let result;
    try { result=await work(); }
    catch(error){record({outcome:'failed',reason:'unknown',errorKind:errorKind(error)});throw error;}
    try { record(summarize(result)); } catch (_) { record({outcome:'failed',reason:'unknown'}); }
    return result;
  };
}
function summarizeCrawl(result) {
  const counts={crawled:result?.crawlResult?.crawled,skipped:result?.crawlResult?.skipped,failed:result?.crawlResult?.failed,
    newPacks:result?.newPacksCount,remainingPacks:result?.reschedule?.remainingPacks};
  if(result?.phase==='error')return{...counts,outcome:'failed',reason:'unknown',errorKind:errorKind({message:result.error})};
  if(result?.phase==='skipped')return{...counts,outcome:'skipped',reason:'locked'};
  if(result?.phase==='stopped')return{...counts,outcome:'stopped',reason:'requested_stop'};
  if(result?.phase!=='done')return{...counts,outcome:'failed',reason:'unknown'};
  if(counts.failed>0)return{...counts,outcome:'partial',reason:'partial'};
  return{...counts,outcome:result.targetPack?'completed':'skipped',reason:result.targetPack?'finished':'no_changes'};
}
const reportTask = createTaskReporter();
module.exports={EVENT,JOBS,OUTCOMES,REASONS,COUNTS,errorKind,createTaskReporter,reportTask,summarizeCrawl};
