'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, readFile, writeFile, rm } = require('node:fs/promises');
const { createLocalReview } = require('../local-overframes.cjs');
const { api, monitorApi } = require('../local-intake-review.cjs');

const bytes = Buffer.from('fixture artwork');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const image = '/admin/overframe-media/intake/123/originals/' + sha256 + '.jpg';
const id = '123:ja:1';
const candidate = { id:'asset:' + sha256, image, asset:{ kind:'originals', sha256, ext:'jpg' } };
const monitor = {cloud:true, history:[]};
async function setup(t) {
  const state = await mkdtemp('/tmp/review-');
  t.after(() => rm(state,{recursive:true,force:true}));
  const row = { id, cid:'123', ciid:1, locale:'ja', sourceId:'42', snapshot:'c'.repeat(64), intake:'matched',
    candidates:[candidate], decision:{status:'held',revision:3}, applied:true };
  const mock = { row, calls:[], state, status:200, bytes, cases:[row] };
  async function fetchImpl(target, options) {
    const url = new URL(target);
    mock.calls.push({url,options});
    if (url.hostname === 'asia-northeast3-ygo-synapse.cloudfunctions.net') {
      assert.equal(url.searchParams.get('route'),'/admin/cards');
      return new Response('<body data-admin-page="/admin/cards"><main id="admin-content" data-admin-role="admin" data-admin-uid="test"></main></body>',
        {headers:{'X-YGO-Admin-Backend':'1','Content-Type':'text/html'}});
    }
    assert.equal(url.origin,'https://ygo-synapse.web.app');
    if (mock.status !== 200) return new Response(null,{status:mock.status});
    if (url.pathname === api) return Response.json({ success:true, environment:'production',
      cases:mock.cases, canPublish:true, canUpload:true, monitor });
    if (url.pathname === monitorApi) return Response.json({ success:true, monitor });
    if (url.pathname==='/admin/overframe-media/uploads/'+sha256+'.webp')
      return new Response(mock.bytes,{headers:{'Content-Type':'image/webp'}});
    assert.equal(url.pathname,image);
    return new Response(mock.bytes,{headers:{'Content-Type':'image/jpeg'}});
  }
  const review = createLocalReview({state,fetchImpl});
  mock.request = async (path=api,body,cookie='extra=none; __session=test') => {
    const req = { headers:{cookie,host:'localhost:5005'},method:body?'POST':'GET',body };
    const res = {code:200,set(){return this;},status(n){this.code=n;return this;},type(){return this;},
      json(data){this.body=data;},send(data){this.body=data;}};
    await review(req,res,new URL(path,'https://localhost:5005'));
    return res;
  };
  t.after(() => {
    for (const {options} of mock.calls) {
      assert.equal(options.method,'GET');
      assert.equal(options.redirect,'error');
      assert.deepEqual(options.headers,{Cookie:'__session=test'});
      assert.equal(options.body,undefined);
    }
  });
  return mock;
}

test('운영 목록·상태·파일만 조회하고 5005 반영 여부를 분리한다',async t=>{
  const m=await setup(t);
  const list=(await m.request()).body;
  assert.equal(list.environment,'local');
  assert.equal(list.canUpload,false);
  assert.equal(list.canPublish,false);
  assert.equal(list.cases[0].applied,false);
  assert.deepEqual(list.cases[0].decision,m.row.decision);
  assert.deepEqual((await m.request(monitorApi)).body.monitor,monitor);
  assert.deepEqual((await m.request(image)).body,bytes);
  assert.equal(m.calls.length,3);
  m.bytes=Buffer.from('wrong');
  assert.equal((await m.request(image)).code,503);
});

test('비로그인·권한 거부·잘못된 경로·운영 장애에서 자료를 내주지 않는다',async t=>{
  const m=await setup(t);
  for(const path of [api,image,monitorApi]) assert.equal((await m.request(path,null,'')).code,401);
  assert.equal((await m.request(monitorApi,{})).code,405);
  assert.equal((await m.request(api+'?page=1')).code,400);
  assert.equal((await m.request('/admin/overframe-media/intake/foo')).code,404);
  assert.equal(m.calls.length,0);
  for (const status of [401,403,503]) {
    m.status=status;
    assert.equal((await m.request()).code,status);
  }
});

test('운영 결정의 변경을 감지하고 저장·재조회·보류는 로컬에서만 처리한다',async t=>{
  const m=await setup(t);
  const get=async()=> (await m.request()).body.cases[0];
  const input = {id,status:'confirmed',revision:3,target:candidate.id,snapshot:(await get()).snapshot};
  m.row.decision.revision++;
  assert.equal((await m.request(api,input)).code,409);
  input.snapshot=(await get()).snapshot;
  input.revision++;
  const saved=await m.request(api,input);
  assert.equal(saved.code,200);
  assert.equal(saved.body.item.decision.publication,undefined);
  assert.equal((await get()).decision.revision,5);
  assert.equal((await get()).applied,false);
  assert.equal((await m.request(api,input)).code,409);
  assert.equal((await m.request(api,{...input,status:'held',revision:5})).code,200);
  assert.equal((await get()).applied,false);
  assert.equal(JSON.parse(await readFile(m.state+'/decisions.json')).history.length,2);
});

test('5005는 업로드를 거부하고 운영 업로드만 조회한다',async t=>{
  const m=await setup(t);
  const row=(await m.request()).body.cases[0];
  assert.equal((await m.request(api,{id,status:'confirmed',revision:3,snapshot:row.snapshot,artwork:'data:image/png;base64,AA=='})).code,400);
  const path='/admin/overframe-media/uploads/'+sha256+'.webp';
  assert.deepEqual((await m.request(path)).body,bytes);
  assert.equal(m.calls.at(-1).url.pathname,path);
  m.status=404;
  assert.equal((await m.request(path)).code,404);
});

test('과거 로컬 확정·업로드·OF 파일을 표시하지 않고 기존 결정과 이력을 보존한다',async t=>{
  const m=await setup(t);
  const path='/admin/overframe-media/local/123/'+sha256+'.webp';
  const previous={status:'confirmed',target:'old',revision:4,upload:{image:path},publication:{sha256}};
  const content=JSON.stringify({decisions:{[id]:previous},history:[{previous}]});
  await writeFile(m.state+'/decisions.json',content);
  const row=(await m.request()).body.cases[0];
  assert.deepEqual(row.candidates,[candidate]);
  assert.equal(row.decision.upload,undefined);
  assert.equal(row.decision.publication,undefined);
  assert.equal(row.applied,false);
  assert.equal((await m.request(path)).code,404);
  assert.equal((await m.request('/admin/overframe-media/'+sha256+'.webp')).code,404);
  m.cases=[];
  assert.deepEqual((await m.request()).body.cases,[]);
  assert.equal(await readFile(m.state+'/decisions.json','utf8'),content);
  m.cases=[m.row];
  assert.equal((await m.request(api,{id,status:'held',revision:4,snapshot:row.snapshot})).code,200);
  assert.deepEqual(JSON.parse(await readFile(m.state+'/decisions.json')).history.at(-1).previous,previous);
});
