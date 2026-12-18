const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),cheerio=require('cheerio');
const {createAdminPageHandler,createMemoryStore,IDLE_MS}=require('../services/adminPageSession');
const {createLocalAdminRenderer}=require('../services/adminTransport');
const {homeDocumentState,readHomeDocument}=require('../services/adminHomeDocument');
const {traffic,errors}=require('../../scripts/fixtures/admin-home-summary.cjs');
const template=name=>fs.readFile(path.join(__dirname,'../templates/admin',name+'.html'),'utf8');
async function fixture(){
  const state={role:'owner',disabled:false,revoked:false,time:1000,accounts:0,calls:[]};
  const store=createMemoryStore(),key=require('node:crypto').createHash('sha256').update('synthetic-cookie').digest('hex');
  await store.set(key,{uid:'synthetic-admin',lastActivity:state.time,expiresAt:state.time+10000000});
  const readers={traffic:async()=>structuredClone(traffic),errors:async()=>structuredClone(errors)};
  const auth={verifySessionCookie:async cookie=>{if(cookie!=='synthetic-cookie'||state.revoked)throw Object.assign(Error(),{code:'auth/session-cookie-revoked'});return{uid:'synthetic-admin'};},getUser:async()=>{state.accounts++;return{disabled:state.disabled,customClaims:{role:state.role}};}};
  const handler=createAdminPageHandler({auth,store,template,now:()=>state.time,getTrafficSummary:()=>{state.calls.push('traffic');return readers.traffic();},getErrorSummary:()=>{state.calls.push('errors');return readers.errors();}});
  async function call(cookie='__session=synthetic-cookie'){
    const res={code:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(v){this.code=v;return this;},type(v){this.headers['Content-Type']=v;return this;},send(v){this.body=v;return this;},json(v){this.body=v;return this;}};
    await handler({url:'/admin',method:'GET',protocol:'https',headers:{host:'admin.example.invalid',cookie}},res);return res;
  }
  return{state,store,readers,call,logout:()=>store.remove(key)};
}
test('최초 HTML에 방문 수·7일 그래프/표·오류 요약을 포함하고 원문/추가 필드를 제외한다',async()=>{
  const f=await fixture();f.readers.traffic=async()=>({...traffic,raw:'PRIVATE-GA',current:{...traffic.current,uid:'PRIVATE-UID'}});f.readers.errors=async()=>({...errors,message:'PRIVATE-ERROR',topErrors:errors.topErrors.map(e=>({...e,token:'PRIVATE-TOKEN'}))});
  const res=await f.call(),$=cheerio.load(res.body),data=readHomeDocument($);assert.equal(res.code,200);assert.equal(res.headers['Cache-Control'],'private, no-store');assert.equal(f.state.accounts,1);
  assert.deepEqual(f.state.calls,['traffic','errors']);assert.equal($('#admin-traffic-activeUsers').text(),'12');assert.equal($('#admin-traffic-chart circle').length,7);assert.equal($('#admin-traffic-rows tr').length,7);
  assert.equal($('#chart-title').text(),'최근 7일 활성 방문자');assert.match($('#admin-traffic-chart circle title').first().text(),/2026-10-21: 7명/);
  assert.equal($('#admin-error-count').text(),'12');assert.equal($('#admin-errors-list li').length,2);assert.equal(data.traffic.data.daily.length,30);assert.equal(data.errors.data.groupCount,2);
  assert.doesNotMatch(res.body,/PRIVATE-GA|PRIVATE-UID|PRIVATE-ERROR|PRIVATE-TOKEN/);assert.doesNotMatch($('#home-bootstrap').text(),/[<>&\u2028\u2029]/);
});
test('두 통계를 병렬로 시작하고 한쪽 실패에도 시작한 조회를 끝까지 회수한 뒤 나머지를 표시한다',async()=>{
  const f=await fixture();let resolveTraffic,rejectErrors,finished=false;f.readers.traffic=()=>new Promise(r=>resolveTraffic=r);f.readers.errors=()=>new Promise((_,reject)=>rejectErrors=reject);
  const pending=f.call().then(v=>{finished=true;return v;});await new Promise(r=>setImmediate(r));assert.deepEqual(f.state.calls,['traffic','errors']);
  rejectErrors(Error('PRIVATE-UPSTREAM'));await new Promise(r=>setImmediate(r));assert.equal(finished,false);resolveTraffic(traffic);
  const res=await pending,$=cheerio.load(res.body);assert.equal($('#admin-traffic-activeUsers').text(),'12');assert.equal($('#admin-error-count').text(),'—');assert.equal(readHomeDocument($).errors.unavailable,true);assert.doesNotMatch(res.body,/PRIVATE-UPSTREAM/);
});
test('방문/오류의 부분 실패·전체 실패·정상0건을 독립적으로 구분한다',async()=>{
  for(const failed of ['traffic','errors','both','none']){
    const f=await fixture();if(failed==='traffic'||failed==='both')f.readers.traffic=async()=>{throw Error('PRIVATE');};if(failed==='errors'||failed==='both')f.readers.errors=async()=>{throw Error('PRIVATE');};
    if(failed==='none'){f.readers.traffic=async()=>({...traffic,current:{activeUsers:0,sessions:0,screenPageViews:0},daily:traffic.daily.map(e=>({...e,value:0}))});f.readers.errors=async()=>({...errors,occurrenceCount:0,groupCount:0,topErrors:[]});}
    const $=cheerio.load((await f.call()).body);assert.equal($('#admin-traffic-activeUsers').text(),failed==='traffic'||failed==='both'?'—':failed==='none'?'0':'12');assert.equal($('#admin-error-count').text(),failed==='errors'||failed==='both'?'—':failed==='none'?'0':'12');
    if(failed==='none'){assert.equal($('#admin-traffic-chart circle').length,7);assert.doesNotMatch($('#admin-traffic-chart').html(),/NaN|Infinity/);assert.match($('#admin-errors-status').text(),/없습니다/);}
  }
});
test('익명·조작·일반 계정·비활성·철회·만료는 통계 조회를 시작하지 않는다',async()=>{
  for(const mode of ['anonymous','forged','role','disabled','revoked','expired']){
    const f=await fixture();if(mode==='role')f.state.role='user';if(mode==='disabled')f.state.disabled=true;if(mode==='revoked')f.state.revoked=true;if(mode==='expired')f.state.time+=IDLE_MS;
    const res=await f.call(mode==='anonymous'?'':mode==='forged'?'__session=forged':undefined);assert.equal(f.state.calls.length,0,mode);assert.doesNotMatch(res.body,/id="admin-content"|home-bootstrap/,mode);
  }
});
test('읽기 전용 최종 확인은 통계 조회 중 역할·세션 변경 시 양쪽 자료를 모두 폐기한다',async()=>{
  for(const mode of ['role','disabled','revoked','expired','logout']){
    const f=await fixture();f.store.withRequest=()=>assert.fail('통계 문서에 쓰기 잠금 금지');f.store.withReadRequest=async(_req,authorize,read,options)=>{
      assert.equal(options.document,false);const access=await authorize({readOnly:true});assert.equal(access.role,'owner');const result=await read(access),confirmed=await authorize({readOnly:true,confirmSession:true});return{access:confirmed,result};
    };
    f.readers.traffic=async()=>{if(mode==='role')f.state.role='user';if(mode==='disabled')f.state.disabled=true;if(mode==='revoked')f.state.revoked=true;if(mode==='expired')f.state.time+=IDLE_MS;if(mode==='logout')await f.logout();return traffic;};
    const res=await f.call();assert.equal(f.state.calls.length,2);assert.doesNotMatch(res.body,/id="admin-content"|home-bootstrap/,mode);
  }
});
test('로컬 재구성은 운영이 허용한 양쪽 자료/부분 실패만 유지하고 로그인 화면에는 넣지 않는다',async()=>{
  const f=await fixture(),render=createLocalAdminRenderer(template);f.readers.errors=async()=>{throw Error('PRIVATE');};const res=await f.call(),html=await render(res.body,'/admin',200);
  assert.deepEqual(readHomeDocument(cheerio.load(html)),readHomeDocument(cheerio.load(res.body)));assert.doesNotMatch(await render((await f.call('')).body,'/admin',200),/home-bootstrap/);
});
test('잘못된 날짜·시간대·호스트·건수·원문 오류 분류는 해당 통계만 실패로 처리한다',()=>{
  const state={version:1,traffic:{data:traffic},errors:{data:errors}};
  for(const patch of [{timeZone:'UTC'},{hostname:'PRIVATE.invalid'},{daily:traffic.daily.slice(1)},{daily:traffic.daily.map((e,i)=>i===0?{...e,date:'2026-99-99'}:e)},{current:{...traffic.current,activeUsers:-1}}]){
    const value=homeDocumentState({...state,traffic:{data:{...traffic,...patch}}});assert.equal(value.traffic.unavailable,true);assert.equal(value.errors.data.groupCount,2);
  }
  for(const patch of [{occurrenceCount:-1},{queriedAt:'invalid'},{topErrors:[{...errors.topErrors[0],description:'PRIVATE-RAW-ERROR'}]},{topErrors:Array(6).fill(errors.topErrors[0])}])assert.equal(homeDocumentState({...state,errors:{data:{...errors,...patch}}}).errors.unavailable,true);
});

test('운영 도메인 통합 통계는 고정된 세 호스트만 받아 기존 캐시의 단일 호스트 집계와 구분한다',async()=>{
  const f=await fixture();
  const hostnames=['ygosynapse.com','ygo-synapse.web.app','ygo-synapse.firebaseapp.com'];
  f.readers.traffic=async()=>({...traffic,hostname:hostnames[0],hostnames});
  const page=cheerio.load((await f.call()).body);
  assert.deepEqual(readHomeDocument(page).traffic.data.hostnames,hostnames);
  assert.match(page('#admin-traffic-source').text(),/운영 도메인 3개/);
  hostnames[2]='unexpected.invalid';
  assert.doesNotMatch((await f.call()).body,/unexpected\.invalid|운영 도메인 3개/);
});
