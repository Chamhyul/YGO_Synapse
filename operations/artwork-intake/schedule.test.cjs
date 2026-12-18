'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {mkdtemp,rm}=require('node:fs/promises');
const {discover}=require('./public-catalog.cjs');
const {initial,finish,interval,report}=require('./schedule.cjs');
const {readJSON}=require('./sources.cjs');

const baseline={schemaVersion:1,sources:{10:{cid:'101',key:'101:ko:1',locale:'ko',officialCiid:1,active:true,artworkId:null}}};
async function setup(t) {
  const directory=await mkdtemp('/tmp/discover-');
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const cards={'101':['10'],'102':['11']};
  const revision={'101':'1','102':'1'}, broken=new Set(), requests=[];
  async function request(url) {
    const {pathname,searchParams}=new URL(url);
    requests.push(pathname);
    const reply=body=>Buffer.from(JSON.stringify({success:true,...body}));
    if(pathname.endsWith('/search')) {
      const after=Number(searchParams.get('after'));
      return reply({cards:Object.keys(cards).filter(cid=>Number(cid)>after).map(cid=>({cid,revision:revision[cid]})),next:null});
    }
    const cid=pathname.split('/').pop();
    if(broken.has(cid)) throw Error('HTTP_503');
    return reply({card:{cid,name:'카드 '+cid,variants:cards[cid].map(id=>({artworkSourceId:id})),
      artworks:[{sources:cards[cid].map((id,i)=>({id,cid,locale:'ko',ciid:i+1,released:true}))}]}});
  }
  return {directory,cards,revision,broken,requests,run:now=>discover({directory,baseline,request,now,limit:1})};
}

test('최대 번호 이후 신규 카드와 중간 번호, 기존 개정판을 확인하고 상세 실패 시 직전 판본을 유지한다',async t=>{
  const {run,cards,revision,broken,directory}=await setup(t);
  const a=await run(10);
  assert.equal(a.catalog.sources['11'].key,'102:ko:1');
  assert.equal(a.summary.discovered,1);
  await a.commit();
  cards['101'].push('12');
  revision['101']='2';
  const b=await run(20);
  assert.equal(b.catalog.sources['12'].key,'101:ko:2');
  await b.commit();
  broken.add('101');
  revision['101']='3';
  const c=await run(30);
  assert.equal(c.summary.failures,1);
  assert.equal(c.catalog.sources['12'].active,true);
  await c.commit();
  broken.clear();
  cards['99']=['13'];
  revision['99']='1';
  const d=await run(40);
  assert.equal(d.summary.pending,1);
  await d.commit();
  const e=await run(50);
  assert.equal(e.catalog.sources['13'].key,'99:ko:1');
  assert.equal(e.summary.pending,0);
  assert.equal((await readJSON(directory+'/discovery.json')).high,102);
});

test('잘못된 페이지와 소스 ID 충돌은 작업 목록을 덮어쓰지 않는다',async t=>{
  const {run,cards,directory}=await setup(t);
  cards['102']=['10'];
  const a=await run(10);
  assert.equal(a.summary.failures,1);
  assert.equal(a.catalog.sources['10'].key,'101:ko:1');
  await assert.rejects(discover({directory,baseline,limit:1,request:async()=>JSON.stringify({success:true,cards:[],next:'1'})}),/INVALID_PUBLIC_CATALOG/);
  assert.equal(await readJSON(directory+'/discovery.json',null),null);
});

test('6시간 간격과 중복 잠금, 재시작, 누락 회차 및 최근 20회 보관',()=>{
  const s=initial(null,1000);
  finish(s,1000,{status:'success'},1200);
  assert.equal(s.nextAt,1000+21600000);
  assert.equal(initial(s,2000).nextAt,1000+interval);
  assert.equal(initial(s,4*interval).nextAt,4*interval);
  assert.equal(initial({...s,runningAt:1201},1300).history[0].error,'INTERRUPTED');
  finish(s,2000,report(75,'',''),2050);
  assert.equal(s.nextAt,302050);
  for(let i=0;i<24;i++)finish(s,3000+i,report(124,'',''),3100+i);
  assert.equal(s.history.length,20);
  assert.equal(s.lastSuccessAt,1200);
});

test('경고와 실패를 구분하고 오류 원문·접속 정보는 모니터에 남기지 않는다',()=>{
  const row=report(2,JSON.stringify({discovery:{failures:1,firstError:'HTTP_503'},matching:{matched:3,review:2}}),'');
  assert.equal(row.status,'warning');
  assert.equal(row.error,'HTTP_503');
  assert.equal(row.review,2);
  assert.deepEqual(report(1,'','postgres://test'),{status:'failed',error:'INTAKE_FAILED'});
  assert.equal(report(0,'invalid','').status,'failed');
});
