'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { readFile, writeFile, mkdtemp, rm, mkdir } = require('node:fs/promises');
const { createLocalAdmin } = require('./local-admin.cjs');
const { BACKEND_URL } = require('./admin-services/adminTransport');
const origin = 'https://localhost:5005';
const api = '/admin/api/overframes';

async function setup(t, reviewEnabled = true) {
  const dir = await mkdtemp('/tmp/local-review-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = 'a'.repeat(64) + '.webp';
  await writeFile(dir + '/' + filename, 'image');
  await writeFile(dir + '/catalog.json', JSON.stringify({
    rows: [{ cid: '1', locale: 'ja', ciid: 2, verifiedOverframe: true, image: '/admin/overframe-media/' + filename }],
    current: { '1:ja:2': filename },
  }));
  const calls = [], users = [];
  const start = publisher => createLocalAdmin({ allowedOrigins: [origin], reviewEnabled, reviewOptions: { state: dir, input: dir, intake: dir, release: dir, publisher },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      const route = new URL(url).searchParams.get('route');
      const uid = users.length ? users.shift() : 'review-test-user';
      const headers = { 'content-type': 'text/html; charset=utf-8' };
      if (uid !== 'unmarked') headers['X-YGO-Admin-Backend'] = '1';
      const content = uid ? '<main id="admin-content" data-admin-uid="' + uid + '" data-admin-role="admin"></main>' : '';
      return new Response('<body data-admin-page="' + route + '"><div id="admin-login"></div>' + content + '</body>', { headers });
    },
  });
  let handler = start();
  async function request(url, body, headers = {}) {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      method: body ? 'POST' : 'GET', url, socket: { encrypted: true },
      headers: { host: 'localhost:5005', cookie: '__session=test', origin, 'content-type': 'application/json', ...headers },
    });
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; },
      hasHeader(k) { return k in this.headers; }, end(value) { this.bytes = value; this.body = String(value); } };
    await handler(req, res);
    return res;
  }
  return { request, calls, users, dir, restart(publisher) { handler = start(publisher); } };
}

test('검수 전용 업로드는 세션과 판본을 확인하고 WebP로 저장하며 재시작 후에도 읽을 수 있다', async t => {
  const { request, calls, users, dir, restart } = await setup(t);
  const sharp = require('sharp');
  const file = await sharp({create:{width:800,height:600,channels:3,background:'#5633bf'}}).png().toBuffer();
  const artwork = 'data:image/png;base64,' + file.toString('base64');
  const input = {id:'1:ja:2',status:'confirmed',revision:0,target:null,artwork};
  assert.equal((await request(api, input, { cookie:'' })).statusCode, 401);
  users.push('old', 'new');
  assert.equal((await request(api, input)).statusCode, 401);
  for (const change of [{artwork:'data:image/png;base64,MTIz'}, {artwork:artwork.replace('png','jpeg')},
    {artwork:'data:image/png;base64,'+'A'.repeat(8*1024*1024+4)}, {target:input.id}, {status:'held'}]) {
    assert.equal((await request(api, {...input,...change})).statusCode, 400);
  }
  await assert.rejects(readFile(dir+'/decisions.json'),{code:'ENOENT'});
  const {item} = JSON.parse((await request(api,input)).body);
  const upload = item.candidates.find(p=>p.uploaded);
  assert.equal(upload.id,item.decision.target);
  assert.equal(item.decision.status,'confirmed');
  assert.match(upload.image,/^\/admin\/overframe-media\/uploads\/[a-f0-9]{64}\.webp$/);
  assert.equal((await request(api,input)).statusCode,409);
  restart();
  const restored = JSON.parse((await request(api)).body);
  assert.equal(restored.canUpload,true);
  assert.deepEqual(restored.cases[0],item);
  assert.equal((await request(upload.image,null,{cookie:''})).statusCode,401);
  assert.equal((await request(upload.image.replace(/[a-f0-9]{64}/,'0'.repeat(64)))).statusCode,404);
  const response = await request(upload.image);
  assert.equal(response.headers['Content-Type'],'image/webp');
  const {format,width,height} = await sharp(response.bytes).metadata();
  assert.deepEqual([format,width,height],['webp',512,384]);
  assert.equal((await request(item.currentImage)).body,'image');
  const saved = await readFile(dir+'/decisions.json','utf8');
  assert.equal(saved.includes('base64'),false);
  assert.equal(JSON.parse(saved).history.length,1);
  assert.equal(calls.every(c=>c.options.method==='GET' && !c.options.body),true);
  const restore = {id:input.id,revision:1,status:'confirmed',target:input.id};
  assert.equal(JSON.parse((await request(api,restore)).body).item.decision.target,input.id);
  assert.equal(JSON.parse((await request(api,{...restore,revision:2,target:upload.id})).body).item.decision.target,upload.id);
});

test('검수 비활성 시 목록이 있어도 메뉴와 직접 접근을 막고 운영으로 중계하지 않는다', async t => {
  const { request, calls } = await setup(t, false);
  for (const path of ['/admin/overframes', '/admin/overframes/', api, '/admin/overframe-media/' + 'a'.repeat(64) + '.webp']) {
    assert.equal((await request(path)).statusCode, 404);
  }
  assert.equal((await request(api, { status: 'held' })).statusCode, 404);
  assert.equal(calls.length, 0);
  const home = await request('/admin');
  assert.equal(home.statusCode, 200);
  assert.doesNotMatch(home.body, /href="\/admin\/overframes"/);
  assert.match(home.body, /id="inquiries"/);
});

test('5005 관리자 홈에서 문의 화면의 외형은 유지하고 실제 요청만 차단한다', async t => {
  const { request } = await setup(t);
  const home = await request('/admin');
  assert.equal(home.statusCode, 200);
  assert.match(home.body, /admin-inquiries\.js/);
  const $ = require('cheerio').load(home.body);
  assert.equal($('#inquiries').length, 1);
  assert.equal($('#inquiries').is('[hidden]'), false);
  assert.equal($('html[data-inquiries-disabled]').length, 1);
  assert.equal($('#inquiries :disabled').length, 0);
  assert.match(home.body, /href="\/admin\/overframes"/);
  assert.match((await request('/admin/overframes')).body, /id="overframe-list"/);
  assert.doesNotMatch((await request('/admin/overframes', null, { cookie: '' })).body, /id="admin-content"/);
});

test('검수는 실제 중계 표식과 세션이 필요하며 외부 출처와 위조 헤더를 거부한다', async t => {
  const { request, users, calls } = await setup(t);
  assert.equal((await request(api, null, { cookie: '' })).statusCode, 401);
  assert.equal((await request(api, {}, { origin: 'https://example.com' })).statusCode, 403);
  assert.equal((await request(api, {}, { 'x-forwarded-host': 'other' })).statusCode, 403);
  assert.equal((await request('/admin/overframe-media/catalog.json')).statusCode, 404);
  assert.equal(calls.length, 0);
  users.push('unmarked', null);
  assert.equal((await request(api)).statusCode, 503);
  assert.equal((await request(api)).statusCode, 401);
});

test('검수 결과는 같은 관리자 재확인 뒤 로컬에만 기록하며 충돌과 권한 변경을 거절한다', async t => {
  const { request, users, calls, dir } = await setup(t);
  const item = JSON.parse((await request(api)).body).cases[0];
  assert.equal((await request(item.image, null, { cookie: '' })).statusCode, 401);
  assert.equal((await request(item.image)).body, 'image');
  const body = { id: item.id, revision: 0, status: 'confirmed', target: item.id };
  users.push('first', 'second');
  assert.equal((await request(api, body)).statusCode, 401);
  const result = JSON.parse((await request(api, body)).body);
  assert.equal(result.item.decision.revision, 1);
  assert.equal((await request(api, body)).statusCode, 409);
  assert.equal((await request(api, { ...body, status: 'held', revision: 1 })).statusCode, 200);
  const state = await readFile(dir + '/decisions.json', 'utf8');
  assert.doesNotMatch(state, /review-test-user|__session/);
  assert.equal(JSON.parse(state).history.length, 2);
  for (const { url, options } of calls) {
    assert.equal(url, BACKEND_URL + '?route=%2Fadmin%2Fcards');
    assert.equal(options.method, 'GET');
    assert.deepEqual(options.headers, { Cookie: '__session=test' });
  }
});

async function intakeFixture(dir) {
  const hash = data => require('node:crypto').createHash('sha256').update(data).digest('hex');
  for (const name of ['originals','references','1']) await mkdir(dir+'/'+name);
  const sha256=hash('art'), object='originals/'+sha256+'.jpg';
  await writeFile(dir+'/'+object,'art');
  await writeFile(dir+'/references/'+hash('ref')+'.png','ref');
  const key='2:ko:1';
  const job={key,cid:'2',locale:'ko',ciid:1,reason:'new',name:'합성 카드',
    candidates:[{sha256,object,width:624,height:624,provider:'hd-arts',url:'https://example.invalid/private'}],
    match:{shape:'ordinary',status:'review',reason:'local_difference',best:sha256,
      reference:{key,sha256:hash('ref')},scores:[{hash:sha256,shape:'ordinary',corr:.8,edge:.7,local:.7,lower:.4}]}};
  const save=jobs=>writeFile(dir+'/queue.json',JSON.stringify({version:1,jobs}));
  await save({[key]:job});
  return {job,key,save,sha256,hash};
}

test('수집 작업을 재시작 없이 조회하고 관리자만 참조·후보를 열며 이전 화면의 저장을 거부한다',async t=>{
  const {dir,request,restart}=await setup(t);
  const {job,key,save,sha256}=await intakeFixture(dir);
  job.candidates.push({sha256:'b'.repeat(64),object:'originals/'+'b'.repeat(64)+'.jpg',width:813,height:1185});
  await save({[key]:job});
  const list=async()=>JSON.parse((await request(api)).body).cases;
  const items=await list(), item=items.find(c=>c.id===key);
  assert.equal(items.length,2);
  assert.equal(item.intake,'review');
  assert.equal(item.frame,undefined);
  assert.equal(item.candidates.length,1);
  assert.equal(item.candidates[0].similarity.corr,.8);
  assert.doesNotMatch(JSON.stringify(item),/example.invalid/);
  assert.equal((await request(item.image,null,{cookie:''})).statusCode,401);
  assert.equal((await request(item.image)).body,'ref');
  assert.equal((await request(item.candidates[0].image)).body,'art');
  assert.equal((await request(item.image.replace('references','originals'))).statusCode,404);
  const input={id:key,revision:0,snapshot:item.snapshot,status:'confirmed',target:'asset:'+sha256};
  assert.equal((await request(api,{...input,target:item.image})).statusCode,400);
  job.match.status='matched';
  job.match.reason='unique_match';
  job.match.display={kind:'original',sha256};
  await save({[key]:job});
  assert.equal((await request(api,input)).statusCode,409);
  const current=(await list()).find(c=>c.id===key);
  assert.equal(current.recommended,input.target);
  assert.equal(current.decision.status,'pending');
  input.snapshot=current.snapshot;
  await writeFile(dir+'/'+job.candidates[0].object,'tampered');
  assert.equal((await request(item.candidates[0].image)).statusCode,404);
  assert.equal((await request(api,input)).statusCode,409);
  await writeFile(dir+'/'+job.candidates[0].object,'art');
  assert.equal((await request(api,input)).statusCode,200);
  job.candidates=[];
  delete job.match;
  await save({[key]:job});
  restart();
  const saved=(await list()).find(c=>c.id===key);
  assert.equal(saved.decision.target,input.target);
  assert.equal(saved.decision.status,'confirmed');
  assert.equal((await request(saved.candidates[0].image)).body,'art');
  assert.equal(JSON.parse(await readFile(dir+'/decisions.json')).history.length,1);
});

test('동일 OF 판본은 합쳐서 기존 확정을 유지하며 세로 원본 대신 같은 지역 일반판만 연결한다',async t=>{
  const {dir,request}=await setup(t);
  const {job,save,sha256,hash}=await intakeFixture(dir);
  const key='1:ja:2';
  const ordinary={key:'1:ja:1',sha256:hash('normal'),inliers:32,total:50,tiles:5,median:.91,lower:.7};
  await writeFile(dir+'/1/'+ordinary.sha256+'.webp','normal');
  Object.assign(job,{key,cid:'1',ciid:2,locale:'ja'});
  job.candidates[0].height=908;
  job.match={shape:'overframe',status:'matched',reason:'shared_ordinary',ordinary:[ordinary],
    best:sha256,display:{kind:'ordinary',sha256:ordinary.sha256},reference:{key,sha256:hash('ref')}};
  await save({[key]:job});
  const items=JSON.parse((await request(api)).body).cases;
  assert.equal(items.length,1);
  const [item]=items;
  assert.equal(item.decision.target,key);
  assert.equal(item.decision.status,'confirmed');
  assert.equal((await request(item.frame)).body,'art');
  assert.equal(item.recommended,'asset:'+ordinary.sha256);
  assert.equal((await request(item.candidates.find(p=>p.id===item.recommended).image)).body,'normal');
  const body={id:key,revision:0,snapshot:item.snapshot,status:'confirmed',target:'asset:'+sha256};
  assert.equal((await request(api,body)).statusCode,400);
  assert.equal((await request(api,{...body,target:item.recommended})).statusCode,200);
});

async function setupPublication(t) {
  const s = await setup(t);
  const {sha256} = require('./artwork-delivery.cjs');
  const {loadLocalArtwork} = require('./local-artwork.cjs');
  const sharp = require('sharp');
  const key='1:ja:2';
  const base = await sharp({create:{width:512,height:512,channels:3,background:'red'}}).webp().toBuffer();
  const hash = sha256(base);
  const index = { [key]:{sha256:hash,sourceId:'42',overframe:true}, '1:en:2':{sha256:hash,sourceId:'43',overframe:false} };
  const manifest = JSON.stringify({schemaVersion:1,imageSpec:{mimeType:'image/webp',longestSide:512},index});
  await mkdir(s.dir+'/system/illustrations/v2',{recursive:true});
  await mkdir(s.dir+'/private/illustrations/v2/1',{recursive:true});
  await writeFile(s.dir+'/private/illustrations/v2/1/'+hash+'.webp',base);
  await writeFile(s.dir+'/system/illustrations/v2/'+sha256(manifest)+'.json',manifest);
  await writeFile(s.dir+'/'+hash+'.webp',base);
  const catalog=JSON.parse(await readFile(s.dir+'/catalog.json'));
  catalog.current[key]=hash+'.webp';
  await writeFile(s.dir+'/catalog.json',JSON.stringify(catalog));
  async function start() {
    const service=await loadLocalArtwork(sha256(manifest),s.dir,s.dir);
    s.restart(service.publisher);
    return service;
  }
  return {...s,service:await start(),start,key,hash,sharp};
}

test('검수 업로드 확정 즉시 해당 판본만 바꾸고 재시작 후에도 유지하며 보류 시 원래 이미지를 복원한다',async t=>{
  const {request,service,start,key,hash,sharp,dir}=await setupPublication(t);
  const pic=await sharp({create:{width:640,height:400,channels:3,background:'blue'}}).png().toBuffer();
  const artwork='data:image/png;base64,'+pic.toString('base64');
  const input={id:key,revision:0,status:'confirmed',artwork};
  assert.equal(JSON.parse((await request(api)).body).canPublish,true);
  const result=JSON.parse((await request(api,input)).body);
  assert.ok(result.item.applied);
  const next=result.item.decision.publication;
  assert.notEqual(next.sha256,hash);
  assert.equal(next.sha256,result.item.decision.upload.id.slice(7));
  assert.equal(next.overframe,true);
  assert.equal(service.assets['1:en:2'].sha256,hash);
  assert.equal(service.assets[key].sha256,next.sha256);
  assert.equal((await service.deliver({sourceId:'42',version:hash})).status,404);
  const response=await service.deliver({sourceId:'42',version:next.sha256});
  assert.equal(response.status,200);
  const info=await sharp(response.bytes).metadata();
  assert.deepEqual([info.format,info.width,info.height],['webp',512,320]);
  assert.equal((await request(api,input)).statusCode,409);
  const restored=await start();
  assert.equal(restored.assets[key].sha256,next.sha256);
  const held=await request(api,{id:key,status:'held',revision:1});
  assert.equal(held.statusCode,200);
  assert.equal(restored.assets[key].sha256,hash);
  assert.equal((await restored.deliver({sourceId:'42',version:hash})).status,200);
  assert.equal((await start()).assets[key].sha256,hash);
  assert.equal(JSON.parse(await readFile(dir+'/decisions.json')).history.length,2);
});

test('수집 후보는 직접 확정할 때만 신규 소스에 제공하고 다른 판본의 ID와 손상된 파일을 거부한다',async t=>{
  const {request,service,dir,start,sharp}=await setupPublication(t);
  const {job,key,save,hash}=await intakeFixture(dir);
  const png=await sharp({create:{width:780,height:780,channels:3,background:'#131313'}}).png().toBuffer();
  const sha=hash(png);
  job.candidates=[{sha256:sha,object:'originals/'+sha+'.png',width:780,height:780,provider:'master-duel'}];
  await writeFile(dir+'/'+job.candidates[0].object,png);
  job.match={status:'matched',reason:'unique_match',shape:'ordinary',display:{kind:'original',sha256:sha}};
  async function choose(sourceId) {
    job.sourceId=sourceId;
    await save({[key]:job});
    const item=JSON.parse((await request(api)).body).cases.find(c=>c.id===key);
    assert.equal(item.applied,false);
    assert.equal(service.assets[key],undefined);
    return request(api,{id:key,status:'confirmed',revision:0,snapshot:item.snapshot,target:item.recommended});
  }
  assert.equal((await choose('42')).statusCode,409);
  assert.equal((await choose('101')).statusCode,200);
  const entry=service.assets[key];
  assert.equal(entry.overframe,false);
  assert.notEqual(entry.sha256,sha);
  const bytes=(await service.deliver({sourceId:'101',version:entry.sha256})).bytes;
  assert.equal((await sharp(bytes).metadata()).width,512);
  await save({});
  const archived=JSON.parse((await request(api)).body).cases.find(c=>c.id===key);
  assert.equal(archived.reason,'archived');
  assert.equal(archived.name,job.name);
  assert.equal(archived.applied,true);
  await writeFile(dir+'/published/private/illustrations/v2/2/'+entry.sha256+'.webp','wrong');
  assert.equal((await service.deliver({sourceId:'101'})).status,503);
  assert.equal((await start()).assets[key],undefined);
  const held=await request(api,{id:key,status:'held',revision:1,snapshot:archived.snapshot});
  assert.equal(held.statusCode,200);
});

test('확정 파일 또는 결정 저장이 실패하면 이전 연결을 유지한다',async t=>{
  const {request,dir,key,hash,service,sharp}=await setupPublication(t);
  const pic=await sharp({create:{width:400,height:400,channels:3,background:'green'}}).png().toBuffer();
  const input={id:key,revision:0,status:'confirmed',artwork:'data:image/png;base64,'+pic.toString('base64')};
  await mkdir(dir+'/decisions.json.pending');
  assert.equal((await request(api,input)).statusCode,503);
  assert.equal(service.assets[key].sha256,hash);
  await assert.rejects(readFile(dir+'/decisions.json'),{code:'ENOENT'});
});

test('정기 수집 상태는 관리자만 조회하며 지연·오류를 구분하고 비공개 필드를 제외한다',async t=>{
  const {request,dir}=await setup(t), path=api+'/monitor';
  assert.equal((await request(path,null,{cookie:''})).statusCode,401);
  assert.equal((await request(path,{})).statusCode,405);
  assert.equal(JSON.parse((await request(path)).body).monitor.unavailable,'disabled');
  const state={version:1,interval:21600000,nextAt:Date.now()+21600000,heartbeatAt:Date.now()-400000,
    history:[{status:'failed',error:'private-test-value',startedAt:500,finishedAt:510,
      sourceErrors:{'master-duel/HTTP_404':8,'private-test-value':1},log:'private-test-value'}]};
  await writeFile(dir+'/monitor.json',JSON.stringify(state));
  const response=await request(path);
  assert.doesNotMatch(response.body,/private-test-value/);
  const {monitor}=JSON.parse(response.body);
  assert.equal(monitor.stale,true);
  assert.equal(monitor.history[0].error,'INTAKE_FAILED');
  assert.equal(monitor.history[0].sourceErrors['master-duel/HTTP_404'],8);
  await writeFile(dir+'/monitor.json','{');
  const list=JSON.parse((await request(api)).body);
  assert.equal(list.monitor.unavailable,'invalid');
  assert.equal(list.cases.length,1);
});
