'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const logModule=require('../utils/serverTaskLog');
function fixture({scanFailure=false,indexFailure=false,epoch=1}={}){
 const events=[],effects=[];const reference={get:async()=>({exists:true,data:()=>({currentEpoch:epoch,status:'idle',stopRequest:false})}),set:async()=>{effects.push('set');}};
 const db={collection:name=>{assert.equal(name,'system');return{doc:()=>reference};},runTransaction:async work=>work({get:async()=>({exists:false}),set:()=>effects.push('reserve')})};
 const mocks={
 './cardIndexDispatchService':{requestCardIndexWork:async()=>{effects.push('index');if(indexFailure)throw Error('PRIVATE');}},
 '../utils/serverTaskLog':{...logModule,reportTask:logModule.createTaskReporter({emit:e=>events.push(e)})},
 '../config/crawler':{ALL_LOCALES:['ko','en'],MAIN_LOCALES:['ko']},'../config/firebase':{db},
 'firebase-admin/functions':{getFunctions:()=>({taskQueue:()=>({})})},
 '../scrapers/cardScraper':{getAllPacks:async()=>{effects.push('scan');if(scanFailure)throw Error('PRIVATE network');return[];}},
 './cardService':{saveCardToFirestore:()=>assert.fail('카드 저장 불필요')},
 '../utils/packsStorage':{downloadPacksMetadata:async()=>({})},'../utils/common':{normalizeText:x=>x}
 };
 const sandbox={module:{exports:{}},process:{env:{}},console:{log(){},error(){},warn(){}},require:name=>{assert(Object.hasOwn(mocks,name),name);return mocks[name];}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../card-service/src/services/autoCrawlerService.js'),'utf8'),sandbox);
 return{service:sandbox.module.exports,events,effects};
}
test('수집 원본의 반환형 오류를 실패로 기록하고 인덱스 처리/락 정리·기존 결과를 유지한다',async()=>{
 const f=fixture({scanFailure:true});const result=await f.service.runAutoCrawl(['ko']);assert.equal(result.phase,'error');assert.equal(f.events.length,1);assert.equal(f.events[0].outcome,'failed');assert.equal(f.events[0].job,'cards.manual');assert(f.effects.includes('index'));assert.equal(f.effects.at(-1),'set');assert.doesNotMatch(JSON.stringify(f.events),/PRIVATE/);
});
test('후속 회차는 종료된 epoch와 정상 회차를 구분하고 한 번만 기록하며 반환 undefined를 유지한다',async()=>{
 for(const epoch of [1,2]){const f=fixture({epoch});assert.equal(await f.service.resumeAutoCrawl({epoch:1,locales:['ko']}),undefined);assert.equal(f.events.length,1);assert.equal(f.events[0].job,'cards.resume');assert.equal(f.events[0].reason,epoch===1?'no_changes':'stale');assert.equal(f.effects.includes('scan'),epoch===1);}
});
test('후처리 오류는 원래대로 전파하고 정상 수집 성공으로 기록하지 않는다',async()=>{
 const f=fixture({indexFailure:true});await assert.rejects(f.service.runAutoCrawl(['ko'],false,{job:'cards.full',trigger:'schedule'}),/PRIVATE/);assert.equal(f.events.length,1);assert.equal(f.events[0].outcome,'failed');assert.equal(f.events[0].trigger,'schedule');assert.equal(f.effects.at(-1),'set');
});
