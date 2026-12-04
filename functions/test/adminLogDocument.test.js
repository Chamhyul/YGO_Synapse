const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),cheerio=require('cheerio');
const {createAdminPageHandler,createMemoryStore,IDLE_MS}=require('../services/adminPageSession');
const {createLocalAdminRenderer}=require('../services/adminTransport');
const {logDocumentState,readLogDocument}=require('../services/adminLogDocument');
const actor='a'.repeat(64),at='2026-10-27T05:00:00Z';
const route=kind=>'/admin/'+(kind==='server'?'server-logs':'admin-logs');
const template=name=>fs.readFile(path.join(__dirname,'../templates/admin',name+'.html'),'utf8');
const payload=kind=>({entries:[{id:'1'.repeat(32),occurredAt:at,outcome:kind==='server'?'failed':'unconfirmed',durationMs:1234,
  ...(kind==='server'?{job:'membership.drive',trigger:'schedule',reason:'unknown',memberCount:43,errorKind:'configuration'}:{action:'notice.update',actorKey:actor,actorRole:'owner',noticeId:'2026.10.27T14:00'}),message:'PRIVATE-RAW-LOG',email:'PRIVATE-EMAIL',token:'PRIVATE-TOKEN'}],queriedAt:at,nextCursor:'initial_next',currentActorKey:actor,rawLogs:'PRIVATE-RAW-LOG'});
async function fixture(kind){
  let role='owner',disabled=false,revoked=false,time=1000,reads=0,accounts=0,duringRead;
  const store=createMemoryStore(),key=require('node:crypto').createHash('sha256').update('synthetic-cookie').digest('hex');
  await store.set(key,{uid:'synthetic-admin',lastActivity:time,expiresAt:time+10000000});
  const reader=async(params,access)=>{reads++;assert.equal(access.uid,'synthetic-admin');assert.deepEqual([...params],[]);await duringRead?.();return payload(kind);};
  const auth={verifySessionCookie:async cookie=>{if(cookie!=='synthetic-cookie'||revoked)throw Object.assign(Error(),{code:'auth/session-cookie-revoked'});return{uid:'synthetic-admin'};},getUser:async()=>{accounts++;return{disabled,customClaims:{role}};}};
  const handler=createAdminPageHandler({auth,store,template,now:()=>time,
    getActionHistory:kind==='admin'?reader:()=>assert.fail('잘못된 관리자 기록 조회'),getServerTaskHistory:kind==='server'?reader:()=>assert.fail('잘못된 서버 기록 조회')});
  async function call(cookie='__session=synthetic-cookie'){
    const res={code:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(v){this.code=v;return this;},type(v){this.headers['Content-Type']=v;return this;},send(v){this.body=v;return this;},json(v){this.body=v;return this;}};
    await handler({url:route(kind),method:'GET',protocol:'https',headers:{host:'admin.example.invalid',cookie}},res);return res;
  }
  return{call,store,reads:()=>reads,accounts:()=>accounts,setRole:v=>{role=v;},disable:()=>{disabled=true;},revoke:()=>{revoked=true;},expire:()=>{time+=IDLE_MS;},logout:()=>store.remove(key),setDuringRead:fn=>{duringRead=fn;}};
}
for(const kind of ['admin','server']){
  test(`${kind} 첫 HTML에는 목록·상세·조회 시각·다음 커서만 포함하고 로그 원문/추가 필드를 제외한다`,async()=>{
    const f=await fixture(kind),res=await f.call(),$=cheerio.load(res.body),state=readLogDocument($,route(kind)),prefix=kind==='server'?'server':'admin';
    assert.equal(res.code,200);assert.equal(res.headers['Cache-Control'],'private, no-store');assert.equal(f.reads(),1);assert.equal(f.accounts(),2);
    assert.equal($('#'+prefix+'-logs-list li').length,1);assert.match($('#'+prefix+'-logs-list').text(),kind==='server'?/자동 동기화.*실행 설정 확인 필요/s:/공지 수정.*공지 번호/s);
    assert.equal(state.data.nextCursor,'initial_next');assert.equal($('#'+prefix+'-logs-more').is('[hidden]'),false);assert.equal(state.data.entries[0].durationMs,1234);
    assert.doesNotMatch(res.body,/PRIVATE-RAW-LOG|PRIVATE-EMAIL|PRIVATE-TOKEN/);if(kind==='server')assert.equal(state.data.currentActorKey,undefined);
    assert.doesNotMatch($('#log-bootstrap').text(),/[<>&\u2028\u2029]/);
  });
  test(`${kind} 익명·조작·일반 계정·비활성·만료·철회 세션은 로그 조회 전에 거부한다`,async()=>{
    for(const mode of ['anonymous','forged','role','disabled','expired','revoked']){
      const f=await fixture(kind);if(mode==='role')f.setRole('user');if(mode==='disabled')f.disable();if(mode==='expired')f.expire();if(mode==='revoked')f.revoke();
      const res=await f.call(mode==='anonymous'?'':mode==='forged'?'__session=forged':undefined);
      assert.equal(f.reads(),0,mode);assert.doesNotMatch(res.body,/id="admin-content"|log-bootstrap|initial_next/,mode);
    }
  });
  test(`${kind} 읽기 범위는 사전 현재 역할을 검사하고 조회 중 권한/세션 변경 결과를 폐기한다`,async()=>{
    for(const mode of ['role','disabled','expired','revoked','logout']){
      const f=await fixture(kind);f.store.withRequest=()=>assert.fail('읽기에 쓰기 잠금 금지');
      f.store.withReadRequest=async(_req,authorize,read,options)=>{
        assert.equal(options.document,false);const access=await authorize({readOnly:true});assert.equal(access.role,'owner');
        const result=await read(access),confirmed=await authorize({readOnly:true,confirmSession:true});return{access:confirmed,result};
      };
      f.setDuringRead(async()=>{if(mode==='role')f.setRole('user');if(mode==='disabled')f.disable();if(mode==='expired')f.expire();if(mode==='revoked')f.revoke();if(mode==='logout')await f.logout();});
      const res=await f.call();assert.equal(f.reads(),1);assert.doesNotMatch(res.body,/id="admin-content"|log-bootstrap|initial_next/,mode);
    }
  });
  test(`${kind} 조회 실패는 원문 없이 재조회 상태로 제공하고 로컬 재구성에서도 유지한다`,async()=>{
    const f=await fixture(kind);f.setDuringRead(()=>{throw Error('PRIVATE-UPSTREAM');});const res=await f.call(),render=createLocalAdminRenderer(template);
    for(const html of [res.body,await render(res.body,route(kind),200)]){
      const $=cheerio.load(html),state=readLogDocument($,route(kind));assert.equal(state.unavailable,true);assert.match($('[role="status"]').text(),/불러오지 못했습니다/);assert.doesNotMatch(html,/PRIVATE-UPSTREAM|initial_next/);
    }
  });
  test(`${kind} 로컬 템플릿은 허용된 최초 자료와 커서를 보존하며 인증 실패 문서는 비운다`,async()=>{
    const f=await fixture(kind),render=createLocalAdminRenderer(template),res=await f.call(),html=await render(res.body,route(kind),200);
    assert.deepEqual(readLogDocument(cheerio.load(html),route(kind)),readLogDocument(cheerio.load(res.body),route(kind)));
    const denied=await f.call('');assert.doesNotMatch(await render(denied.body,route(kind),200),/log-bootstrap|initial_next/);
    assert.equal(readLogDocument(cheerio.load(res.body),route(kind==='admin'?'server':'admin')).unavailable,true);
  });
}
test('최초 자료는 최대30개·커서 길이·기록 종류를 제한하며 빈 페이지의 다음 커서도 보존한다',()=>{
  for(const kind of ['admin','server']){
    const data=payload(kind);assert.equal(logDocumentState({version:1,kind,data:{...data,entries:[]}},kind).data.nextCursor,'initial_next');
    for(const patch of [{entries:Array(31).fill(data.entries[0])},{nextCursor:'x'.repeat(8193)},{queriedAt:'invalid'}])assert.equal(logDocumentState({version:1,kind,data:{...data,...patch}},kind),null);
    assert.equal(logDocumentState({version:1,kind:kind==='admin'?'server':'admin',data},kind),null);
  }
});
