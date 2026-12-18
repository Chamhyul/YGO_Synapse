const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const cheerio = require('cheerio');
const { createAdminPageHandler, createMemoryStore, IDLE_MS } = require('../services/adminPageSession');
const { createLocalAdminRenderer } = require('../services/adminTransport');
const { readNoticeDocument } = require('../services/adminNoticeDocument');
const payload = () => ({ revision: '42', environment: 'production', notices: [{ id: '2026.10.27T11:00', date: '2026.10.27',
  title: '<img src=x onerror=alert(1)> 합성 제목', content: '<p>합성 본문</p></script><script>window.syntheticInjection=true</script>\u2028\u2029', isPinned: 2 }], privateField: 'synthetic-secret' });
const template = name => fs.readFile(path.join(__dirname, '../templates/admin', name + '.html'), 'utf8');
function fixture(publicList = true) {
  let role = 'owner', disabled = false, revoked = false, time = 1000, reads = 0, duringRead;
  const store = createMemoryStore();
  const auth = { verifyIdToken: async () => ({ uid: 'synthetic-owner' }), getUser: async () => ({ customClaims: { role }, disabled }),
    createSessionCookie: async () => 'synthetic-cookie', verifySessionCookie: async cookie => {
      if (cookie !== 'synthetic-cookie' || revoked) throw Object.assign(Error(), { code: 'auth/session-cookie-revoked' });
      return { uid: 'synthetic-owner' };
    } };
  const handler = createAdminPageHandler({ auth, store, template, now: () => time, notices: { publicList, list: async () => { reads++;await duringRead?.();return payload(); } } });
  async function call(url = '/admin/notices', { cookie = '__session=synthetic-cookie', method = 'GET' } = {}) {
    const res = { code: 200, headers: {}, set(k,v){this.headers[k]=v;return this;},status(v){this.code=v;return this;},type(v){this.headers['Content-Type']=v;return this;},send(v){this.body=v;return this;},json(v){this.body=v;return this;} };
    await handler({ url, method, protocol: 'https', headers: { host:'admin.example.invalid', origin:'https://admin.example.invalid', 'content-type':'application/json', authorization:'Bearer synthetic', cookie }, body:{} }, res);
    return res;
  }
  return { auth, store, call, signIn: () => call('/admin/session', { method:'POST', cookie:'' }), reads:()=>reads,
    setRole:v=>{role=v;}, disable:()=>{disabled=true;},revoke:()=>{revoked=true;},expire:()=>{time+=IDLE_MS;},setDuringRead:fn=>{duringRead=fn;} };
}
test('공지 문서 응답 자체에 목록·본문·버전을 포함하고 제목/JSON의 HTML 탈출과 추가 필드를 차단한다', async () => {
  const f=fixture();await f.signIn();const res=await f.call();const $=cheerio.load(res.body),state=readNoticeDocument($);
  assert.equal(res.code,200);assert.equal(res.headers['Cache-Control'],'private, no-store');assert.equal(f.reads(),1);
  assert.equal($('#notice-list li').length,1);assert.equal($('#notice-list button span span').first().text(),payload().notices[0].title);
  assert.equal($('#notice-list img, #notice-list script').length,0);assert.equal(state.data.revision,'42');assert.equal(state.data.notices[0].content,payload().notices[0].content);
  assert.equal($('#notice-bootstrap').length,1);assert.equal($('script').filter((_,e)=>$(e).text().includes('window.syntheticInjection=true') && $(e).attr('id')!=='notice-bootstrap').length,0);
  assert.doesNotMatch($('#notice-bootstrap').text(),/[<>&\u2028\u2029]/);assert.doesNotMatch(res.body,/synthetic-secret/);
});
test('쿠키·세션이 유효해야 공개 공지를 준비하며 권한이 없으면 결과를 보내지 않는다', async () => {
  for(const mode of ['anonymous','forged','expired','revoked','role','disabled']){
    const f=fixture();await f.signIn();let cookie='__session=synthetic-cookie';
    if(mode==='anonymous')cookie='';if(mode==='forged')cookie='__session=forged';if(mode==='expired')f.expire();if(mode==='revoked')f.revoke();if(mode==='role')f.setRole('user');if(mode==='disabled')f.disable();
    const res=await f.call('/admin/notices',{cookie});assert.equal(f.reads(),['role','disabled'].includes(mode)?1:0,mode);assert.doesNotMatch(res.body,/id="admin-content"|notice-bootstrap|합성 본문/,mode);
  }
});
test('문서와 목록 API 모두 계정 확인 중 공개 목록만 한 번 준비하며 권한 확인 전에 응답하지 않는다', async () => {
  for (const url of ['/admin/notices','/admin/api/notices']) {
    for (const publicList of [true,false]) {
      const f=fixture(publicList);await f.signIn();
      let finish, responded=false;
      f.auth.getUser=()=>new Promise(resolve=>{finish=resolve;});
      const pending=f.call(url).then(res=>{responded=true;return res;});
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(f.reads(),publicList?1:0);assert.equal(responded,false);
      finish({customClaims:{role:'admin'}});
      assert.equal((await pending).code,200);assert.equal(f.reads(),1);
    }
  }
});
test('세션 삭제·잘못된 조회 조건은 준비하지 않고 계정 거부 시 목록 조회 실패도 숨긴다',async()=>{
  const f=fixture();await f.signIn();
  assert.equal((await f.call('/admin/api/notices?x=1')).code,400);
  await f.call('/admin/session/logout',{method:'POST'});
  assert.equal((await f.call('/admin/api/notices')).code,401);assert.equal(f.reads(),0);
  await f.signIn();f.disable();f.setDuringRead(()=>{throw Error('private-storage');});
  const res=await f.call('/admin/api/notices');
  assert.equal(f.reads(),1);assert.equal(res.code,401);assert.deepEqual(res.body,{success:false});
});
test('공지 조회 중 Firebase 계정 변경은 다음 요청부터 차단하고 세션 만료·로그아웃은 즉시 차단한다', async () => {
  for(const mode of ['role','disabled','revoked','expired','logout']){
    const f=fixture();await f.signIn();f.setDuringRead(async()=>{
      if(mode==='role')f.setRole('user');if(mode==='disabled')f.disable();if(mode==='revoked')f.revoke();if(mode==='expired')f.expire();
      if(mode==='logout')await f.call('/admin/session/logout',{method:'POST'});
    });
    const res=await f.call();
    if(mode==='role'||mode==='disabled') {
      assert.match(res.body,/notice-bootstrap/,mode);
      assert.doesNotMatch((await f.call()).body,/id="admin-content"|notice-bootstrap|합성 본문/,mode);
    } else assert.doesNotMatch(res.body,/id="admin-content"|notice-bootstrap|합성 본문/,mode);
    assert.equal(f.reads(),mode==='role'||mode==='disabled'?2:1,mode);
  }
});
test('읽기 저장소에서도 공지 문서는 현재 역할 사전 검사와 최종 세션 확인을 요구한다', async () => {
  const f=fixture();await f.signIn();let option;
  f.store.withReadRequest=async(_req,authorize,read,options)=>{
    option=options;const access=await authorize({readOnly:true,identityOnly:options.document});assert.equal(access.role,'owner');
    const result=await read(access);const final=await authorize({readOnly:true,confirmSession:true});return { access:final,result };
  };
  const res=await f.call();assert.equal(option.document,false);assert.equal(res.code,200);assert.equal(f.reads(),1);assert.ok(readNoticeDocument(cheerio.load(res.body)));
});
test('Storage 장애는 원문 오류/빈 성공을 대신 보내지 않고 문서 내 재조회 상태로 제공한다', async () => {
  const f=fixture();await f.signIn();f.setDuringRead(()=>{throw Error('synthetic-storage-secret');});const res=await f.call();const $=cheerio.load(res.body);
  assert.equal(res.code,200);assert.equal(readNoticeDocument($).unavailable,true);assert.match($('#notice-status').text(),/불러오지 못했습니다/);
  assert.doesNotMatch(res.body,/synthetic-storage-secret|합성 본문/);assert.equal($('#notice-fields').is('[disabled]'),true);
});
test('로컬 템플릿 재구성은 운영이 허용한 공지 데이터만 보존하며 로그인 문서에는 넣지 않는다', async () => {
  const f=fixture();await f.signIn();const original=await f.call(),render=createLocalAdminRenderer(template);
  const html=await render(original.body,'/admin/notices',200),$=cheerio.load(html);assert.deepEqual(readNoticeDocument($).data,payloadData(original.body));assert.equal($('#notice-list li').length,1);
  const denied=await f.call('/admin/notices',{cookie:''}),login=await render(denied.body,'/admin/notices',200);assert.doesNotMatch(login,/notice-bootstrap|합성 본문/);
  function payloadData(html){return readNoticeDocument(cheerio.load(html)).data;}
});
