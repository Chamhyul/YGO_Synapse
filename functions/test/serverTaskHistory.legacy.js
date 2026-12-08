'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTaskReporter } = require('../utils/serverTaskLog');

test('내부 정리는 runtime 종료 뒤 결과를 기록하고 변경 없는 회차를 생략하며 종료 오류도 감춘다',async()=>{
 const {createWriterHistoryMaintenanceHandler}=require('../services/writerHistoryMaintenance');
 for(const mode of ['changed','noop','close-failed','create-failed']){
  const events=[];let closed=false;
  const report=createTaskReporter({emit:e=>{assert(closed||mode==='create-failed');events.push(e);}});
  const handler=createWriterHistoryMaintenanceHandler({report,clock:()=>0,log:()=>{},createRuntime:()=>{
   if(mode==='create-failed')throw Error('PRIVATE');
   return{getProfileWriterBinding:()=>({transition:{withSession:fn=>fn(),compact:async()=>({moved:mode==='changed'?1:0,removedEvents:0})}}),closeProfileWriterRuntime:async()=>{closed=true;if(mode==='close-failed')throw Error('PRIVATE');}};
  }});
  if(mode.endsWith('failed')){await assert.rejects(handler());assert.equal(events[0].outcome,'failed');}else{const result=await handler();assert.equal(result.moved,mode==='changed'?4:0);assert.equal(events.length,mode==='noop'?0:1);}
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE/);
 }
});
