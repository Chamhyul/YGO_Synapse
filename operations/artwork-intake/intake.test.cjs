'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, writeFile, readFile, rm } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { client, refreshIndex, readJSON, providers, sha256 } = require('./sources.cjs');
const { reconcile, run, loadDatabase } = require('./queue.cjs');

const revision = '1'.repeat(40);
const json = data => Buffer.from(JSON.stringify(data));
const git = b => createHash('sha1').update('blob ' + b.length + '\0').update(b).digest('hex');
const pic = color => sharp({create:{width:624,height:624,channels:3,background:color}}).jpeg().toBuffer();
const source = (cid, locale = 'ja', ciid = 1) => ({
  key:[cid,locale,ciid].join(':'), cid, locale, officialCiid:ciid, active:true, artworkId:null,
});
const snapshot = sources => ({schemaVersion:1, sources});
const ref = source('4028','ja',6);
const baseline = snapshot({1:ref});
const manifest = {schemaVersion:1, index:{[ref.key]:{sha256:'a'.repeat(64),sourceId:'1',overframe:true}}};
const tree = (id,oid) => ({path:'arts/' + id + '.jpg', type:'blob', id:oid});

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(),'art-intake-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const release = path.join(root,'release'), directory = path.join(root,'work'), catalog = path.join(root,'current.json');
  await mkdir(release);
  await mkdir(directory);
  await writeFile(path.join(release,'source-map.json'), json(baseline));
  await writeFile(path.join(release,'manifest.json'), json(manifest));
  await writeFile(catalog,json(snapshot({1:ref,2:source('4007'),3:source('4007','en')})));
  return {release,directory,catalog,mode:'sync',now:1000};
}

test('신규·누락·ID와 그룹 변경을 구분하고 확정된 OF와 비활성 판본을 제외한다', () => {
  const base = snapshot({...baseline.sources, 2:source('4010'),3:source('4020'),4:source('4030')});
  const catalog = snapshot({1:ref,2:source('4010'),6:source('4020'),4:{...source('4030'),artworkId:'10'},
    7:source('4030','en'),8:{...source('4040'),active:false}});
  const q = reconcile({baseline:base,catalog,manifest,now:10});
  assert.deepEqual(q.counts,{active:5,protected:1,new:1,missing:1,changed:2});
  assert.equal(q.jobs['4010:ja:1'].reason,'missing');
  assert.equal(q.jobs['4020:ja:1'].sourceId,'6');
  assert.equal(q.jobs[ref.key],undefined);
  assert.deepEqual(reconcile({baseline,catalog:baseline,manifest,previous:q,now:11}).jobs,{});
  assert.throws(()=>reconcile({catalog:snapshot({1:ref,2:ref}),baseline,manifest}),/IDENTITY/);
  assert.throws(()=>reconcile({catalog:snapshot({1:{...ref,key:'../a'}}),baseline,manifest}),/IDENTITY/);
});

test('CID 전체의 활성 지역만 집계하고 기존 연결로 발매 지역이 바뀌면 원본을 두고 판정만 지운다',()=>{
  const a=source('4028','en'), b=source('4028','en',2);
  const plan=(active,previous)=>reconcile({baseline,manifest,previous,now:10,
    catalog:snapshot({1:{...ref,active},2:a,3:b})});
  const first=plan(false);
  assert.equal(first.jobs[a.key].singleRegion,true);
  first.jobs[a.key].match={status:'matched'};
  first.jobs[a.key].candidates=[{id:'123'}];
  const next=plan(true,first);
  assert.equal(next.jobs[ref.key],undefined);
  assert.equal(next.jobs[b.key].singleRegion,false);
  assert.equal(next.jobs[a.key].match,undefined);
  assert.deepEqual(next.jobs[a.key].candidates,[{id:'123'}]);
  assert.equal(plan(false,next).jobs[b.key].singleRegion,true);
});

test('공식 수집은 음수 CID 및 원천 CIID를 배제하고 표시 번호로 연결된 양수 판본을 보호한다',()=>{
  const current={...source('6412'),displayCiid:2};
  const catalog=snapshot({1:current,2:{...source('6412','ja',-1),displayCiid:1},
    3:source('-1','en'),4:source('12539','ja',-1)});
  const asset={sourceId:'1',sha256:'b'.repeat(64)};
  const plan=index=>reconcile({catalog,baseline:catalog,manifest:{schemaVersion:1,index},now:10});
  const old={sourceId:'2',sha256:'a'.repeat(64)};
  const displayed='6412:ja:2';
  assert.deepEqual(plan({[current.key]:old,[displayed]:asset}).counts,
    {active:1,protected:1,new:0,missing:0,changed:0});
  assert.equal(plan({[current.key]:asset}).counts.protected,1);
  assert.equal(plan({[current.key]:old}).counts.missing,1);
  assert.equal(plan({[current.key]:{...old,sourceId:null}}).counts.missing,1);
  assert.equal(plan({[current.key]:old,[displayed]:old}).counts.changed,1);
  assert.equal(plan({[current.key]:{...asset,provider:'user-supplied'},[displayed]:old}).counts.protected,1);
  for (const invalid of [source('0'),source('6412','ja',0),source('-2147483649'),
    source('2147483648'),source('6412','ja',-2147483649),{...source('6400'),displayCiid:0},
    {...source('6412','ja',3),displayCiid:2}]) {
    assert.throws(()=>reconcile({catalog:snapshot({1:current,2:invalid}),baseline,manifest}),/IDENTITY/);
  }
});

test('표시 번호 변경 후에도 공식 원천 번호로 이미지를 조회하고 같은 작업의 검수 상태를 보존한다',()=>{
  const row=source('7901'), base=snapshot({1:row});
  const plan=(current,previous)=>reconcile({catalog:snapshot({1:current}),baseline:base,manifest,previous,now:10});
  const previous=plan(row);
  previous.jobs[row.key].match={status:'matched'};
  previous.jobs[row.key].attempts=3;
  const jobs=plan({...row,displayCiid:2},previous).jobs;
  assert.deepEqual(Object.keys(jobs),[row.key]);
  assert.equal(jobs[row.key].ciid,1);
  assert.equal(jobs[row.key].displayCiid,2);
  assert.equal(jobs[row.key].match.status,'matched');
  assert.equal(jobs[row.key].attempts,3);
  assert.equal(plan(row,{version:1,jobs}).jobs[row.key].displayCiid,undefined);
});

test('실제 배포 파일 누락·내용 불일치를 기록하고 복구 후 제외하며 원본을 수정하지 않는다', async t => {
  const args = await setup(t);
  const bytes = await pic('red'), sha = sha256(bytes);
  const object = 'private/illustrations/v2/4028/' + sha + '.webp';
  const file = path.join(args.release,object);
  await mkdir(path.dirname(file),{recursive:true});
  await writeFile(path.join(args.release,'manifest.json'),json({schemaVersion:1,index:{[ref.key]:{sha256:sha,object,sourceId:'1'}}}));
  const plan = verify => run({...args,mode:'plan',verify,request:()=>assert.fail('network')});
  assert.equal((await plan(true)).missing,1);
  assert.equal((await plan(false)).missing,1);
  await writeFile(file,'incorrect');
  assert.equal((await plan(true)).missing,1);
  assert.equal(await readFile(file,'utf8'),'incorrect');
  await writeFile(file,bytes);
  assert.equal((await plan(true)).missing,0);
});

test('같은 CID의 여러 판본과 여러 HD 후보를 함께 처리하고 재실행·손상 복구 시 필요한 파일만 받는다',async t=>{
  const args = await setup(t);
  const red = await pic('red'), blue = await pic('blue');
  let requests = 0, pages = 0, lookups = 0;
  const request = async (url,body) => {
    if (url.includes('/commits')) return json([{id:revision}]);
    if (url.includes('/tree')) { pages++; return json([tree(99,git(red)),tree(98,git(blue))]); }
    if (url.includes('cardset')) {
      lookups++;
      assert.deepEqual(body.ids,[98,99]);
      return json({98:{cid:4007},99:{cid:4007}});
    }
    assert.ok(url.endsWith('ref='+revision));
    requests++;
    return url.includes('99.jpg') ? red : blue;
  };
  const summary = await run({...args,request});
  assert.deepEqual(summary.states,{pending:0,candidates:2,retry:0});
  assert.equal(summary.processed,1);
  const {jobs} = await readJSON(args.directory+'/queue.json');
  const candidates = jobs['4007:ja:1'].candidates;
  assert.equal(candidates.length,2);
  assert.deepEqual(candidates,jobs['4007:en:1'].candidates);
  assert.equal(candidates[0].width,624);
  assert.equal((await run({...args,request})).processed,0);
  await writeFile(path.join(args.directory,candidates[0].object),'broken');
  assert.equal((await run({...args,request})).processed,1);
  assert.equal(requests,3);
  assert.equal(pages,1);
  assert.equal(lookups,1);
  assert.deepEqual(await readJSON(args.release+'/manifest.json'),manifest);
});

test('한 페이지가 실패하면 이전 인덱스를 보존하고 재시도는 완료된 페이지를 재사용한다',async t=>{
  const {directory} = await setup(t);
  const file = directory+'/hd-index.json';
  const old = {revision:'7'.repeat(40), files:{85:{cid:'4007',oid:'a'.repeat(40)},86:{cid:'4007',oid:'b'.repeat(40)}}};
  await writeFile(file,json(old));
  let first = 0, failed = true;
  const request = async url => {
    if(url.includes('/commits')) return json([{id:revision}]);
    if(url.includes('page=1&')) {first++; return Object.assign(json([tree('85','c'.repeat(40))]),{pages:2});}
    if(url.includes('page=2&')) {
      if (failed) throw Error('HTTP_429');
      return json([tree('87','d'.repeat(40))]);
    }
    return json({85:{cid:4007},87:{cid:5000}});
  };
  await assert.rejects(refreshIndex({directory,request}),/429/);
  assert.deepEqual(await readJSON(file),old);
  failed = false;
  const {summary} = await refreshIndex({directory,request});
  assert.equal(first,1);
  assert.deepEqual([summary.added,summary.modified,summary.removed],[1,1,1]);
});

test('Git 해시가 틀리면 저장하지 않고 Master Duel 대체 그림을 찾고 다음 회차에 HD를 재확인한다', async t=>{
  const args = await setup(t);
  const image = await pic('blue');
  const request = async url => {
    if(url.includes('/commits')) return json([{id:revision}]);
    if(url.includes('/tree')) return json([tree(99,'a'.repeat(40))]);
    if(url.includes('cardset')) return json({99:{cid:4007}});
    if(url.includes('alt_arts')) return json([{OriginalCardID:'4007',AltArtIDs:['5002','../bad']}]);
    if(url.endsWith('4007.png')) throw Error('HTTP_404');
    if(url.endsWith('5002.png') || url.includes('99.jpg') || url.includes('/blobs/')) return image;
    throw Error('unexpected');
  };
  const result = await run({...args,request});
  assert.equal(result.retryScheduled,2);
  const job = (await readJSON(args.directory+'/queue.json')).jobs['4007:en:1'];
  assert.equal(job.errors[0].code,'GIT_OBJECT_MISMATCH');
  assert.deepEqual(job.candidates.map(c=>c.id),['5002']);
  assert.equal(job.candidates[0].provider,'master-duel');
  assert.equal((await run({...args,request,now:2000})).processed,0);
  assert.equal((await run({...args,request,now:job.nextAttemptAt})).processed,1);
});

test('Yugipedia의 같은 이름 원화만 허용하고 다른 호스트와 스캔은 제외한다',async t=>{
  const {directory} = await setup(t);
  const title = 'SampleCard-MADU-EN-VG-artwork.png';
  const url = 'https://img.yugipedia.com/a/ab/'+title;
  const page = (title, url) => ({title:'File:'+title,imageinfo:[{url}]});
  const image = await pic('green');
  const requests = [];
  const request = async u=>{
    if(u.includes('alt_arts')) return json([]);
    if(u.startsWith('https://mdygo.')) throw Error('HTTP_404');
    if(u.startsWith('https://db.ygoresources.')) return json({cardData:{en:{name:'Sample Card'}}});
    if(u.startsWith('https://yugipedia.com/api')) return json({query:{pages:{
      1:page(title,url),2:page(title,url.replace('img.yugipedia.com','example.com')),3:page('SampleCard.png',url)}}});
    requests.push(u);
    return image;
  };
  const found = await providers({directory,request})('4028');
  assert.equal(found.candidates[0].provider,'yugipedia');
  assert.deepEqual(requests,[url]);
});

test('운영 비교 대기는 판본 수가 아닌 CID 수만큼 확보량을 줄이고 판정 후 정상 복귀한다',async t=>{
  const args=await setup(t), image=await pic('red');
  const request=async url=>{
    if(url.includes('/commits'))return json([{id:revision}]);
    if(url.includes('/tree'))return json([tree(99,git(image))]);
    if(url.includes('cardset'))return json({99:{cid:4007}});
    if(url.includes('99.jpg'))return image;
    throw Error('HTTP_404');
  };
  const sync=limit=>run({...args,limit,request,reserveComparisons:true});
  assert.equal((await sync(1)).processed,1);
  await writeFile(args.catalog,json(snapshot({1:ref,2:source('4007'),3:source('4007','en'),
    4:source('4008'),5:source('4009')})));
  assert.equal((await sync(1)).processed,0);
  assert.equal((await sync(2)).processed,1);
  const file=args.directory+'/queue.json', queue=await readJSON(file);
  for(const job of Object.values(queue.jobs))if(job.cid==='4007')job.match={status:'review'};
  await writeFile(file,json(queue));
  assert.equal((await sync(1)).processed,1);
});

test('출처 실패·잘못된 이미지·작업 상한과 재시도 대기를 처리한다',async t=>{
  const args = await setup(t);
  await writeFile(args.catalog,json(snapshot({1:ref,2:source('4007'),3:source('4008')})));
  const request = async url => {
    if(url.includes('/commits')) throw Error('HTTP_403');
    if(url.includes('alt_arts')) return json([]);
    return Buffer.from('bad image');
  };
  const runOne = now=>run({...args,now,limit:1,request});
  assert.equal((await runOne(0)).remaining,1);
  assert.equal((await runOne(1)).states.retry,2);
  assert.equal((await runOne(2)).processed,0);
  assert.equal((await runOne(3600000)).processed,1);
  assert.equal((await readJSON(args.directory+'/queue.json')).jobs['4007:ja:1'].nextAttemptAt,10800000);
});

test('429는 같은 호스트의 후속 요청을 제한하고 리다이렉트는 따라가지 않는다',async()=>{
  let n=0;
  const get = client(async(url,opts)=>{
    assert.equal(opts.redirect,'error');
    n++;
    return new Response('',{status:429,headers:{'Retry-After':'60'}});
  });
  await assert.rejects(get('https://example.test/a'),/HTTP_429/);
  await assert.rejects(get('https://example.test/b'),/RATE_LIMIT/);
  assert.equal(n,1);
});

test('새 리비전에 HD 원본이 올라오면 대기 시간 안에도 추가로 받고 기존 보조 후보를 유지한다',async t=>{
  const args = await setup(t);
  let updated = false;
  const main = await pic('red'), sub = await pic('blue');
  const request = async url => {
    if (url.includes('/commits')) return json([{id:updated?'2'.repeat(40):revision}]);
    if (url.includes('/tree')) return json([tree(1,git(sub)),...(updated?[tree(2,git(main))]:[])]);
    if (url.includes('cardset')) return json({1:{cid:888},2:{cid:4007}});
    if (url.includes('alt_arts')) return json([]);
    if (url.includes('4007.png')) return sub;
    if (url.includes('2.jpg')) throw Error('HTTP_503');
    if (url.includes('/blobs/'+git(main))) return main;
    throw Error('unexpected');
  };
  assert.equal((await run({...args,request})).retryScheduled,2);
  updated=true;
  assert.equal((await run({...args,request,now:1001})).retryScheduled,0);
  const job=(await readJSON(args.directory+'/queue.json')).jobs['4007:ja:1'];
  assert.deepEqual(job.candidates.map(p=>p.provider),['master-duel','hd-arts']);
  assert.equal(job.candidates[1].oid,git(main));
  assert.equal(job.attempts,2);
});

test('DB 입력은 읽기 전용 트랜잭션으로 활성 판본을 읽고 기존 일본판 경로를 보존한다',async()=>{
  const calls=[];
  class FakeClient {
    async connect() {}
    async query(sql) {
      calls.push(sql);
      return {rows:[{id:'51',cid:'4007',locale:'ja',official_ciid:9,display_ciid:2,artwork_id:'41',image_ciid:2,image_variant:'jp'}]};
    }
    async end() { calls.push('end'); }
  }
  const snapshot=await loadDatabase('test',FakeClient);
  assert.equal(calls[0],'begin read only');
  assert.match(calls[1],/from catalog.artwork_sources.*catalog.printing_variants.*v.is_active/);
  assert.match(calls[1],/s\.cid > 0 and s\.official_ciid > 0/);
  assert.deepEqual(calls.slice(2),['rollback','end']);
  assert.equal(snapshot.sources['51'].legacyObject,'private/illustrations/4007_2_jp.webp');
  assert.equal(snapshot.sources['51'].key,'4007:ja:9');
  assert.equal(snapshot.sources['51'].displayCiid,2);
});
