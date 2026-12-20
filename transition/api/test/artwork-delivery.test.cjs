'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server.cjs');
const { artworkObjectPath, createArtworkDelivery, loadArtworkAssets, parseArtworkRequest, sha256 } = require('../artwork-delivery.cjs');
const {createImageAccess, clientAddress} = require('../../../card-service/src/services/illustrationAccess.js');
const inventory = require('../../../public/backend/inventory-state.js');

const current = { cid:'4842', id:'15834', locale:'ja', ciid:1, image_ciid:1, image_variant:'jp' };
const otherRegion = { ...current, id:'45412', locale:'en', image_variant:'base' };
const webp = Buffer.from('example asset');
const hash = sha256(webp);
const endpoint = source => `/api/v2/artwork-sources/${source}`;

test('운영 매니페스트의 해시와 이미지 경로를 확인하고 지정한 판본만 읽는다', async () => {
  const index = { '4842:ja:1': { sha256:hash, object:artworkObjectPath('4842',hash), overframe:true, sourceId:current.id } };
  const bytes = Buffer.from(JSON.stringify({ schemaVersion:1, imageSpec:{ mimeType:'image/webp', longestSide:512 }, index }));
  const object = `system/illustrations/v2/${sha256(bytes)}.json`;
  const assets = await loadArtworkAssets({ artworkManifestObject:object }, async key => {
    assert.equal(key, object);
    return bytes;
  });
  assert.deepEqual(assets['4842:ja:1'], { sha256:hash, sourceId:current.id, overframe:true });
  await assert.rejects(loadArtworkAssets({ artworkManifestObject:object }, async () => Buffer.concat([bytes, Buffer.from(' ')])),
    /INVALID_ARTWORK_MANIFEST_HASH/);
  const invalid = Buffer.from(bytes.toString().replace('private/illustrations/v2/4842', 'private/illustrations/v2/1234'));
  await assert.rejects(loadArtworkAssets({ artworkManifestObject:`system/illustrations/v2/${sha256(invalid)}.json` }, async () => invalid),
    /INVALID_ARTWORK_MANIFEST_ENTRY/);
});

const manifestBytes = (index, specialIndex) => Buffer.from(JSON.stringify({
  schemaVersion:1, imageSpec:{ mimeType:'image/webp', longestSide:512 }, index, specialIndex,
}));
const loadLocal = (index, specialIndex) => loadArtworkAssets({ artworkLocalDirectory:'/preview' },
  async () => manifestBytes(index, specialIndex));
const specialEntry = (printKey, bytes, sourceId = null) => ({
  printKey, sourceId, sha256:sha256(bytes), overframe:false,
  object:`private/illustrations/special/${printKey}/${sha256(bytes)}.webp`,
});

test('지정 CID·CIID는 0을 제외한 정수 범위에서 허용하고 이미지 소스 ID는 양수만 허용한다', async () => {
  const entry = { sha256:hash, overframe:false, sourceId:'12' };
  const index = {
    '-2147483648:en:1': { ...entry, object:artworkObjectPath(-2147483648, hash) },
    '2147483647:ja:-2147483648': { ...entry, sourceId:13 },
  };
  const assets = await loadLocal(index);
  assert.equal(assets['-2147483648:en:1'].sha256, hash);
  assert.equal(assets['2147483647:ja:-2147483648'].sourceId, 13);
  assert.equal(artworkObjectPath('-1', hash), `private/illustrations/v2/-1/${hash}.webp`);
  for (const value of ['0', '-0', '+1', '-01', '1.5', '2147483648', '-2147483649', '../1']) {
    assert.throws(() => artworkObjectPath(value, hash), /INVALID_ARTWORK_OBJECT/);
    for (const key of [`${value}:en:1`, `1:en:${value}`]) {
      await assert.rejects(loadLocal({ [key]:entry }), /INVALID_ARTWORK_MANIFEST_ENTRY/);
    }
  }
  for (const sourceId of [-1, '0', '-2', [3], 1.5]) {
    await assert.rejects(loadLocal({ '-1:en:1':{ ...entry, sourceId } }), /INVALID_ARTWORK_MANIFEST_ENTRY/);
  }
  assert.equal(parseArtworkRequest(endpoint('-1')+'.webp'), null);
});

test('특수판과 일반판을 독립적으로 전달하며 합쳐진 배포 매니페스트에서도 경로와 버전을 검증한다', async () => {
  const original = { sha256:hash, overframe:false, sourceId:'10' };
  const seal = Buffer.from('seal'), gift = Buffer.from('gift');
  const special = {
    '-1:en:1':specialEntry('special-en-SEAL-EN001', seal),
    '12539:ja:-1':specialEntry('special-ja-HJMN-JP001', gift, '12'),
  };
  const assets = await loadLocal({ '12539:ja:1':original }, special);
  const packed = manifestBytes(assets);
  const reloaded = await loadArtworkAssets({ artworkManifestObject:`system/illustrations/v2/${sha256(packed)}.json` },
    async () => packed);
  assert.deepEqual(reloaded, assets);
  const sources = new Map([
    ['10',{ cid:'12539', locale:'ja', ciid:1 }],
    ['11',{ cid:-1, locale:'en', ciid:1 }],
    ['12',{ cid:12539, locale:'ja', ciid:-1 }],
  ]);
  const objects = new Map([
    [artworkObjectPath(12539, hash), webp],
    [special['-1:en:1'].object, seal],
    [special['12539:ja:-1'].object, gift],
  ]);
  const options = {
    findSource:id => sources.get(id),
    lookupAsset:s => reloaded[[s.cid,s.locale,s.ciid].join(':')],
    readObject:async name => { assert(objects.has(name)); return objects.get(name); },
  };
  const deliver = createArtworkDelivery(options);
  for (const [sourceId, bytes] of [['10',webp], ['11',seal], ['12',gift]]) {
    const req = { sourceId, version:sha256(bytes) };
    assert.equal((await deliver(req)).bytes, bytes);
    assert.equal((await deliver(req, `"${req.version}"`)).status, 304);
  }
  assert.equal((await deliver({ sourceId:'10', version:sha256(gift) })).status, 404);
  assert.equal((await deliver({ sourceId:'12', version:hash })).status, 404);
  const misbound = createArtworkDelivery({ ...options, lookupAsset:() => reloaded['12539:ja:-1'] });
  assert.equal((await misbound({ sourceId:'10' })).status, 404);
  sources.set('13', sources.get('12'));
  assert.equal((await misbound({ sourceId:'13' })).status, 404);
  const corrupt = createArtworkDelivery({ ...options, readObject:async () => webp });
  assert.equal((await corrupt({ sourceId:'12' })).status, 503);
  for (const sourceId of ['11','12']) {
    const noAsset = createArtworkDelivery({
      findSource:id => ({ ...sources.get(id), image_ciid:1, image_variant:'base' }),
      readObject:async () => assert.fail('특수판이 일반판 호환 이미지로 연결됨'),
    });
    assert.equal((await noAsset({ sourceId })).status, 404);
  }
});

test('특수판의 지역·인쇄 키·경로·해시·색인 중복 오류는 로드 시 차단한다', async () => {
  const index = { '1:en:1':{ sha256:hash, overframe:false } };
  const entry = specialEntry('special-en-SEAL-EN001', webp);
  for (const special of [
    { '2:en:1': entry }, { '-1:ja:1':entry }, { '-1:en:1':entry, '-2:en:1':entry },
    { '-1:en:1':specialEntry('special-en-../bad',webp) },
    { '-1:en:1':{ ...entry, object:'../'+entry.object } },
    { '-1:en:1':{ ...entry, object:artworkObjectPath(-1, hash) } },
    { '-1:en:1':{ ...entry, key:'-2:en:1' } },
    { '-1:en:1':{ ...entry, sha256:sha256('wrong') } },
    { '-1:en:1':{ ...entry, sourceId:-1 } },
  ]) await assert.rejects(loadLocal(index, special), /INVALID_ARTWORK_MANIFEST_ENTRY/);
  await assert.rejects(loadLocal({ '-1:en:1':index['1:en:1'] }, { '-1:en:1':entry }), /INVALID_ARTWORK_MANIFEST_ENTRY/);
});

test('정확히 연결된 지역판만 해시 경로로 제공하고 기존 지역판은 파일명을 유지한다', async () => {
  const objects = [];
  const deliver = createArtworkDelivery({
    findSource: id => [current, otherRegion].find(source => source.id === id),
    lookupAsset: source => source.locale === 'en' ? { sha256:hash } : undefined,
    readObject: async object => { objects.push(object); return webp; },
  });
  const versioned = parseArtworkRequest(`${endpoint(otherRegion.id)}/${hash}.webp`);
  const result = await deliver(versioned);
  assert.equal(result.status, 200);
  assert.equal(result.headers.ETag, `"${hash}"`);
  assert.equal(result.bytes, webp);
  assert.deepEqual(objects, [artworkObjectPath('4842', hash)]);
  assert.equal((await deliver(versioned, `"${hash}"`)).status, 304);
  assert.equal((await deliver({ ...versioned, sourceId:current.id })).code, 'IMAGE_VERSION_NOT_FOUND');
  assert.equal(objects.length, 2);
  assert.equal((await deliver(parseArtworkRequest(`${endpoint(current.id)}.webp`))).status, 200);
  assert.equal(objects.at(-1), 'private/illustrations/4842_1_jp.webp');
  assert.equal((await deliver(parseArtworkRequest(`${endpoint('1')}.webp`))).code, 'IMAGE_LINK_UNCONFIRMED');
});

test('파일이 없거나 해시와 실제 파일이 다르면 이미지를 반환하지 않는다', async () => {
  const options = { findSource: () => current, lookupAsset: () => ({ sha256:hash }) };
  const request = { sourceId:current.id, version:hash };
  assert.equal((await createArtworkDelivery({ ...options, readObject: async () => Buffer.alloc(0) })(request)).status, 503);
  const missing = async () => { throw Object.assign(Error('Missing object'), { code:404 }); };
  assert.equal((await createArtworkDelivery({ ...options, readObject:missing })(request)).status, 404);
});

test('카드 상세·보유 카드 일괄 조회·보유 초기 화면에 동일한 연결을 제공한다', async t => {
  const source = { id:current.id, cid:current.cid, locale:current.locale, ciid:1, groupId:null, imageCiid:1, imageVariant:'jp', released:true };
  const print = { id:'21', cid:current.cid, locale:'ja', number:null, numberStatus:'not_assigned', packName:'테스트' };
  const rarity = { id:'12', labels:{}, displayCodes:{} };
  const item = { id:'1', cid:current.cid, artworkSourceId:source.id, artworkId:'source:'+source.id, variantId:'40633',
    printingId:print.id, rarityId:rarity.id, sourceCiid:1, quantity:'1', name:'테스트', locationId:'1', locationName:'테스트', isActive:true };
  const card = { cid:current.cid, name:'테스트', revision:'1', artworks:inventory.groupSources([source]), variants:[{ id:item.variantId }] };
  const loginView = {
    version:1, rulesVersion:1, complete:true, locale:'ja', profile:{ userId:'test-user', revision:'1' },
    generation:'1', inventoryState:'active', hasProfile:true, preferences:{},
    summary:{ quantity:'1', entries:1, printings:1 }, items:[item], itemCount:1, locations:[{ id:'1', name:'테스트' }],
    catalog:{ cards:inventory.pack('cards',[card]), printings:inventory.pack('printings',[print]),
      sources:inventory.pack('sources',[source]), rarities:inventory.pack('rarities',[rarity]), numbers:[], localizations:[] },
  };
  const artworkAssets={ '4842:ja:1':{ sha256:hash, sourceId:source.id, overframe:true } };
  const app = createServer({
    config:{ environment:'preview', mode:'demo', webRoot:'/missing' },
    database:{ close:async()=>{} },
    authentication:{ verify:async()=>'test-user', verifyAppCheck:async()=>{}, currentAccount:async()=>({}) },
    repository:{
      card:async()=>card,
      inventoryCardBatches:async()=>({ groups:[{ index:0, cards:[card] }] }),
      loginView:async()=>loginView,
      membershipStatus:async()=>({ status:'unknown' }),
    },
    artworkAssets,
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:'+app.server.address().port;
  async function json(path, options) {
    const response = await fetch(base + path, options);
    assert.equal(response.status, 200);
    return response.json();
  }
  const detail = await json('/api/v2/cards/4842');
  const batch = await json('/api/v2/catalog/inventory-batches', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:'{}' });
  const { initialView } = await json('/api/v2/registration?includeUserData=true&initialView=inventory-v1');
  const projection = inventory.projectedCards(inventory.validate(initialView, 'test-user'))[0];
  for (const result of [detail.card, batch.groups[0].cards[0], projection]) {
    assert.equal(result.artworks[0].sources[0].imageAssetHash, hash);
    assert.equal(result.artworks[0].sources[0].overframe, true);
    assert.equal(result.variants[0].id, '40633');
  }
  assert.equal(source.imageAssetHash, undefined);
  const changed=sha256('reviewed');
  artworkAssets['4842:ja:1']={sha256:changed,sourceId:source.id,overframe:true};
  const next=await json('/api/v2/registration?includeUserData=true&initialView=inventory-v1');
  const refreshed=inventory.projectedCards(inventory.validate(next.initialView,'test-user'))[0];
  assert.equal(refreshed.artworks[0].sources[0].imageAssetHash,changed);
  assert.equal(refreshed.artworks[0].sources[0].overframe,true);
  assert.equal(inventory.validate(loginView, 'test-user').decoded.sources[0].imageAssetHash, undefined);
  assert.throws(() => inventory.validate({ ...loginView, imageAssetHashes:{ '1':hash } }, 'test-user'));
  assert.throws(() => inventory.validate({ ...loginView, overframeSourceIds:[source.id] }, 'test-user'));
});

test('운영 이미지 출처를 DB 조회 전에 확인하고 다른 API의 허용 출처를 확장하지 않는다', async t => {
  let queries = 0, reads = 0;
  let time = 1800000000000;
  const secret = require('node:crypto').randomBytes(32).toString('hex');
  const access = createImageAccess({secret,now:()=>time});
  const app = createServer({
    config:{ environment:'production', mode:'firebase', webRoot:'/missing' },
    database:{ pool:{ query:async () => { queries++; return {rows:[current]}; } }, close:async()=>{} },
    imageAccess:access, authentication:{verifyAppCheck:async token=>{
      if(token!=='verified')throw Object.assign(Error('APPCHECK_INVALID'),{status:401});
    }}, repository:{},
    artworkAssets:{ '4842:ja:1':{sha256:hash, sourceId:current.id, overframe:false} },
    readArtworkObject:async () => { reads++; return webp; },
  });
  await new Promise(resolve => app.server.listen(0,'127.0.0.1',resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:'+app.server.address().port;
  const host = 'https://ygosynapse.com';
  const paths = [endpoint(current.id+'.webp'),endpoint(current.id+'/'+hash+'.webp')];
  const sign = token=>fetch(base+'/api/v2/artwork-urls',{method:'POST',
    headers:{'Content-Type':'application/json',Origin:host,'X-Firebase-AppCheck':token},body:JSON.stringify({paths})});
  assert.equal((await sign('invalid')).status,401);
  for(const [origin,status] of [['https://ygo-synapse.web.app',200],['https://ygo-synapse.firebaseapp.com',200],
    ['https://www.ygosynapse.com',403],['http://ygosynapse.com',403],['https://ygosynapse.com.invalid',403]]){
    const issued=await fetch(base+'/api/v2/artwork-urls',{method:'POST',headers:{Origin:origin,
      'Content-Type':'application/json','X-Firebase-AppCheck':'verified'},body:JSON.stringify({paths})});
    assert.equal(issued.status,status);
  }
  const grant=await sign('verified');
  assert.equal(grant.status,200);
  assert.equal(grant.headers.get('cache-control'),'no-store');
  const {urls}=await grant.json();
  for (const path of [...paths, urls[0]+'&sig=extra', urls[0].replace(current.id,'123'), urls[1].replace(hash,'0'.repeat(64))]) {
    const res=await fetch(base+path,{headers:{Referer:host+'/'}});
    assert.equal(res.status,403);
    assert.equal((await res.json()).code,'INVALID_ARTWORK_URL');
  }
  for (const url of urls) {
    for (const headers of [{}, {Origin:'null'}, {Referer:'invalid'}, {Referer:host+'.invalid/'},
      {Referer:'https://external.example/'+host}, {Origin:host,Referer:'https://other.example/'},
      {Origin:'https://other.example',Referer:host+'/'}, {Referer:'https://other.example@ygo-synapse.web.app/'},
      {Referer:'http://ygo-synapse.web.app/'}, {Origin:host+':8443'}, {Origin:'https://localhost:5006'},
      {Origin:'https://attacker.example','If-None-Match':'"'+hash+'"'}]) {
      const res = await fetch(base+url, {headers});
      assert.equal(res.status,403);
      assert.equal((await res.json()).code,'ORIGIN_DENIED');
      assert.equal(res.headers.get('cache-control'),'no-store');
    }
  }
  assert.deepEqual([queries,reads],[0,0]);
  for (const headers of [{Referer:host+'/demo/'}, {Origin:'https://ygo-synapse.firebaseapp.com'},
    {Origin:'https://localhost:5005'}, {Referer:'https://127.0.0.1:5005/'}, {Origin:host,Referer:host+'/'}]) {
    for (const url of urls) {
      const res = await fetch(base+url, {headers});
      assert.equal(res.status,200);
      assert.match(res.headers.get('cache-control'),/^private/);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()),webp);
      assert.equal(res.headers.get('access-control-allow-origin'),null);
    }
  }
  assert.deepEqual([queries,reads],[10,10]);
  const cached = await fetch(base+urls[1], {headers:{Referer:host+'/', 'If-None-Match':'"'+hash+'"'}});
  assert.equal(cached.status,304);
  time+=601000;
  assert.equal((await fetch(base+urls[0],{headers:{Referer:host+'/'}})).status,403);
  assert.equal(queries,11);
  assert.equal(reads,11);
  assert.equal((await fetch(base+'/api/v2/environment',{headers:{Origin:'https://localhost:5005'}})).status,403);
});

test('서명 발급과 이미지의 IP별 허용량은 독립적이고 소진 후 자동 회복한다', async () => {
  let time = 1800000000000;
  const access=createImageAccess({local:true,now:()=>time});
  const a={headers:{},socket:{remoteAddress:'192.0.2.1'}};
  const b={headers:{},socket:{remoteAddress:'192.0.2.2'}};
  const path=endpoint('2.webp');
  const grant=await access.issue(a,{paths:[path]});
  const {search}=new URL(grant.urls[0],'http://localhost');
  for(let i=0;i<600;i++) assert.equal(access.check(a,path,search),null);
  assert.equal(access.check(a,path,search).status,429);
  assert.equal(access.check(b,path,search),null);
  const batch={paths:Array.from({length:60},(_,i)=>endpoint((i+1)+'.webp'))};
  for(let i=0;i<9;i++)assert.equal((await access.issue(a,batch)).status,200);
  assert.equal((await access.issue(a,batch)).status,429);
  assert.equal((await access.issue(b,batch)).status,200);
  time+=1000;
  assert.equal(access.check(a,path,search),null);
  assert.equal((await access.issue(a,batch)).status,200);
  for (const paths of [[],Array(65).fill(path),['/admin'],['//other.example/'],[path+'?t=1'],['/api/illustrations/../test.json']]) {
    assert.equal((await access.issue(a,{paths})).status,400);
  }
  assert.equal((await createImageAccess().issue(a,{paths:[path]})).status,503);
  assert.equal(createImageAccess({local:true,now:()=>time}).check(a,path,search).status,403);
});

test('IP는 신뢰하는 중계 구간만 사용하고 로컬은 전달 헤더를 무시한다', () => {
  const req={headers:{'x-forwarded-for':'192.0.2.33, 192.0.2.44'},socket:{remoteAddress:'::ffff:192.0.2.55'}};
  assert.equal(clientAddress(req,1),'192.0.2.44');
  assert.equal(clientAddress(req,0),'192.0.2.55');
  req.headers['x-forwarded-for']='invalid';
  assert.equal(clientAddress(req,1),'192.0.2.55');
});

test('프록시 확인을 통과한 경우만 같은 중계 주소의 두 사용자 한도를 구분한다',async()=>{
  const random=()=>require('node:crypto').randomBytes(32).toString('hex');
  const secret=random(),edgeToken=random();
  const access=createImageAccess({secret,edgeToken,now:()=>1800000000000});
  const via=(ip,proof)=>({headers:{'x-forwarded-for':'192.0.2.9','cf-connecting-ip':ip,'x-ygo-artwork-edge':proof}});
  const first=via('198.51.100.1',edgeToken),second=via('198.51.100.2',edgeToken);
  const path=endpoint('2.webp'),body={paths:[path]};
  const grant=await access.issue(first,body,async()=>{});
  const {search}=new URL(grant.urls[0],'https://ygosynapse.com');
  for(let i=0;i<600;i++)assert.equal(access.check(first,path,search),null);
  assert.equal(access.check(via('::ffff:198.51.100.1',edgeToken),path,search).status,429);
  assert.equal(access.check(second,path,search),null);
  const direct=via('198.51.100.1',undefined);
  for(let i=0;i<600;i++)assert.equal(access.check(direct,path,search),null);
  for(const request of [via('198.51.100.2',random()),via('invalid',edgeToken),via('198.51.100.3',undefined)]){
    assert.equal(access.check(request,path,search).status,429);
  }
  assert.equal(access.check(second,path,'').status,403);
  assert.equal(access.check(second,path,search),null);
  assert.equal(clientAddress({...second,socket:{remoteAddress:'192.0.2.12'}},0),'192.0.2.12');
});

test('신규 도메인 모의 프록시에서 실제 발급·이미지 HTTP 요청, IP별 429와 회복을 확인한다',async t=>{
  const http=require('node:http');
  const random=()=>require('node:crypto').randomBytes(32).toString('hex');
  const edgeToken=random(), host='https://ygosynapse.com';
  let now=1800000000000, reads=0;
  const api=createServer({
    config:{environment:'production',mode:'firebase',webRoot:'/missing'},
    database:{pool:{query:async()=>({rows:[current]})},close:async()=>{}},repository:{},
    imageAccess:createImageAccess({secret:random(),edgeToken,now:()=>now}),
    authentication:{verifyAppCheck:async token=>{
      if(token!=='verified')throw Object.assign(Error('APPCHECK_INVALID'),{status:401});
    }},
    artworkAssets:{'4842:ja:1':{sha256:hash,sourceId:current.id,overframe:false}},
    readArtworkObject:async()=>{reads++;return webp;},
  });
  const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port)));
  const origin=await listen(api.server);
  t.after(()=>api.close());
  // 로컬 모의 프록시는 방문자가 보낸 헤더를 무시하고 자체 발급한 표식과 시험 주소를 덮어쓴다.
  const proxy=http.createServer(async (req,res)=>{
    const headers={origin:host,'x-forwarded-for':'192.0.2.80','x-ygo-artwork-edge':edgeToken,
      'cf-connecting-ip':req.headers['test-client']==='b'?'198.51.100.2':'198.51.100.1',
      'x-firebase-appcheck':req.headers['x-firebase-appcheck']||'','content-type':'application/json'};
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const r=await fetch(origin+req.url,{method:req.method,headers,body:chunks.length?Buffer.concat(chunks):undefined});
    res.writeHead(r.status,{'cache-control':r.headers.get('cache-control'),'retry-after':r.headers.get('retry-after')||''});
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  const edge=await listen(proxy);
  t.after(()=>new Promise(resolve=>proxy.close(resolve)));
  const path=endpoint(current.id+'/'+hash+'.webp');
  const issue=(client,proof='verified')=>fetch(edge+'/api/v2/artwork-urls',{method:'POST',
    headers:{'test-client':client,'x-firebase-appcheck':proof,'cf-connecting-ip':'198.51.100.7'},
    body:JSON.stringify({paths:[path,...Array.from({length:59},(_,i)=>endpoint((i+1)+'.webp'))]})});
  assert.equal((await issue('a','')).status,401);
  for(let i=0;i<10;i++)assert.equal((await issue('a')).status,200);
  const limited=await issue('a');
  assert.equal(limited.status,429);
  assert.equal(limited.headers.get('retry-after'),'12');
  const other=await issue('b');
  assert.equal(other.status,200);
  assert.equal(other.headers.get('cache-control'),'no-store');
  const {urls}=await other.json();
  assert.equal((await fetch(edge+path)).status,403);
  assert.equal(reads,0);
  const image=await fetch(edge+urls[0]);
  assert.equal(image.status,200);
  assert.match(image.headers.get('cache-control'),/^private/);
  assert.equal(reads,1);
  now+=12000;
  assert.equal((await issue('a')).status,200);
});
