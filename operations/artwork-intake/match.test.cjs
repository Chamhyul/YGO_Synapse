'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, readFile, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { sha256, readJSON, put, client } = require('./sources.cjs');
const { officialImage } = require('./official.cjs');
const { comparePrints, relaxedDetail, singleRegionDetail, regionalDecision,
  sharedRelease, sameArtwork, supportsReuse } = require('./regions.cjs');
const { matchQueue, referenceUrls } = require('./match.cjs');
const { gray, score, choose, regionalGuard } = require('./shape.cjs');

async function texture({variant=false,width=192,height=192,bias=0}={}) {
  const pixels=Buffer.alloc(width*height);
  for (let i=0;i<pixels.length;i++) {
    const x=i%width,y=Math.floor(i/width);
    const patch=variant && x>42 && x<91 && y>50 && y<111;
    const p=patch ? Math.sin(x*.65-y*.27) : Math.sin((x*y)*.003)+Math.cos(y*.31+x*.08);
    pixels[i]=Math.round(115+bias+42*p);
  }
  return sharp(pixels,{raw:{width,height,channels:1}}).png().toBuffer();
}

async function printed(bytes) {
  return sharp({create:{width:256,height:372,channels:3,background:'#a19a83'}})
    .composite([{input:bytes,left:32,top:69}]).png().toBuffer();
}

async function setup(t,images,locales=['ja']) {
  const directory=await mkdtemp(path.join(tmpdir(),'match-'));
  t.after(()=>rm(directory,{force:true,recursive:true}));
  const release=path.join(directory,'release'), file=path.join(directory,'queue.json');
  await mkdir(release);
  await mkdir(directory+'/originals');
  await put(release+'/manifest.json',JSON.stringify({index:{}}));
  const candidates=[];
  for (const bytes of images) {
    const hash=sha256(bytes), object='originals/'+hash+'.png';
    await writeFile(path.join(directory,object),bytes);
    candidates.push({sha256:hash,object});
  }
  const jobs={};
  for (const locale of locales) {
    const key='4007:'+locale+':1';
    jobs[key]={key,cid:'4007',locale,ciid:1,reason:'new',fingerprint:key,candidates,errors:[]};
  }
  await put(file,JSON.stringify({version:1,jobs}));
  return {directory,release,now:1000,query:async()=> (await readJSON(file)).jobs, file};
}

test('발매판 경로는 공식 지역·CIID를 그대로 사용하며 다른 언어로 대체하지 않는다',()=>{
  const urls=referenceUrls({cid:'4007',ciid:6,locale:'ko',key:'4007:ko:6'});
  assert.deepEqual(urls,[{url:'https://artworks-ko-db.ygoresources.com/0/40/7_6.png',watermark:true}]);
  assert.throws(()=>referenceUrls({cid:'4007',ciid:6,locale:'en',key:'4007:ja:6'}),/IDENTITY/);
});

const official='https://www.db.yugioh-card.com/yugiohdb/';
const pageUrl=official+'card_search.action?ope=2&cid=4007&request_locale=cn';
const picture=ciid=>'/yugiohdb/get_image.action?type=2&cid=4007&ciid='+ciid+'&enc=temporary';
const detailPage=(page,links)=>Buffer.from('<meta property="og:url" content="'+page.replaceAll('&','&amp;')+
  '"><script>'+links.map(link=>"img.src='"+link+"'").join(';')+'</script>');

test('코나미 상세를 한 번 조회해 CIID별로 대체하고 임시 주소를 저장하지 않는다',async t=>{
  const art=await texture(), s=await setup(t,[art],['cn']);
  const jobs=await s.query();
  jobs['4007:cn:2']={...jobs['4007:cn:1'],key:'4007:cn:2',ciid:2};
  await put(s.file,JSON.stringify({version:1,jobs}));
  const images=[await printed(art),await printed(await texture({variant:true}))];
  const calls=[];
  const request=async (url,body,region)=>{
    calls.push(url);
    if (url===pageUrl) {
      Object.assign(region,{page:url,cookie:'CountryCd=sample'});
      return detailPage(pageUrl,[picture(2),picture(1),picture(1)]);
    }
    if (url.startsWith(official+'get_image.action')) return images[Number(new URL(url).searchParams.get('ciid'))-1];
    throw Error('HTTP_404');
  };
  await matchQueue({...s,request});
  const results=await s.query();
  assert.match(calls[0],/^https:\/\/artworks-cn-db\./);
  assert.equal(calls.filter(url=>url===pageUrl).length,1);
  for(const i of [1,2]){
    const ref=results['4007:cn:'+i].match.reference;
    assert.equal(ref.provider,'konami');
    assert.equal(ref.url,pageUrl);
    assert.equal(ref.watermark,true);
    assert.equal(ref.sha256,sha256(images[i-1]));
  }
  assert.ok(!JSON.stringify(results).includes('temporary'));
  assert.ok(!JSON.stringify(results).includes('CountryCd'));
  calls.length=0;
  results['4007:cn:1'].match.retryAt=s.now;
  await put(s.file,JSON.stringify({version:1,jobs:results}));
  assert.equal((await matchQueue({...s,request})).processed,1);
  assert.ok(!calls.includes(pageUrl));
  delete results['4007:cn:1'].match.reference.regionVersion;
  await put(s.file,JSON.stringify({version:1,jobs:results}));
  await matchQueue({...s,request});
  assert.ok(calls.includes(pageUrl));
  calls.length=0;
  await matchQueue({...s,refresh:true,request:async url=>{calls.push(url);return images[0];}});
  assert.ok(!calls.some(url=>url.startsWith(official)));
  assert.match((await s.query())['4007:cn:1'].match.reference.url,/artworks-cn-db/);
});

test('같은 이미지 주소도 각 지역 상세의 설정으로 조회하며 세션 없는 응답은 보류한다',async()=>{
  const calls=[];
  const request=client(async(url,opts)=>{
    calls.push([url,opts.headers]);
    if (url.startsWith(official+'card_search.action')) {
      const locale=new URL(url).searchParams.get('request_locale');
      const headers=new Headers();
      if(locale!=='ko')headers.append('set-cookie','CountryCd='+locale+'; Path=/; Secure');
      headers.append('set-cookie','JSESSIONID=fixture; HttpOnly');
      return new Response(detailPage(url,[picture(1)]),{headers});
    }
    return new Response(opts.headers.cookie||'');
  },async()=>{});
  const pages=new Map();
  for (const locale of ['ja','cn']) {
    const bytes=await officialImage({cid:'4007',ciid:1,locale},{request,pages});
    assert.equal(bytes.toString(),'CountryCd='+locale+'; JSESSIONID=fixture');
    assert.equal(calls.at(-1)[1].referer,pageUrl.replace('locale=cn','locale='+locale));
    assert.equal(calls.at(-2)[1].cookie,undefined);
  }
  await assert.rejects(officialImage({cid:'4007',ciid:1,locale:'ko'},{request,pages}),/INVALID_OFFICIAL_SESSION/);
  await assert.rejects(request('https://example.com/',undefined,{cookie:'test',page:pageUrl}),/INVALID_OFFICIAL_REQUEST/);
  assert.equal(calls.length,5);
});

test('발매판 선비교는 동일 파일과 규격 차이를 제외하고 중앙의 국소 수정도 검사한다',async()=>{
  const art=await texture(),bytes=await printed(art);
  const card=await gray(bytes,true);
  const first={card,info:{sha256:sha256(bytes),watermark:true}};
  const second={card,info:{sha256:'a'.repeat(64),watermark:true}};
  assert.equal(comparePrints(first,first).kind,'duplicate');
  assert.equal(comparePrints(first,second).kind,'strong');
  const changed=await sharp(bytes).composite([{
    input:{create:{width:22,height:21,channels:3,background:'#111'}},left:120,top:150,
  }]).png().toBuffer();
  assert.equal(comparePrints(first,{...second,card:await gray(changed,true)}).kind,'different');
  second.info.watermark=false;
  assert.equal(comparePrints(first,second).kind,'incomparable');
});

test('단독 후보는 지역 우세·동일 근거 없이 완화하지 않으며 구도 충돌을 보존한다',()=>{
  const m={shape:'ordinary',corr:.975,local:.9,edge:.90,lower:.8,tiles:[.91,.92],score:.98,box:[30,69,192,192]};
  const decide=(kind,peer,strict=false)=>regionalDecision(m,{...m,...peer},{kind},strict).reason;
  assert.equal(relaxedDetail(m),true);
  assert.equal(relaxedDetail({...m,tiles:[.2]}),false);
  assert.equal(relaxedDetail({...m,shape:'pendulum'}),false);
  assert.equal(decide('strong',{score:.981}),'unique_match');
  assert.equal(decide('strong',{box:[30,75,192,192]}),'regional_crop_difference');
  assert.equal(decide('different',{score:.9799},true),'insufficient_detail');
  assert.equal(decide('different',{score:.973},true),'insufficient_detail');
  assert.equal(decide('different',{score:.973,tiles:[.7,.92]}),'unique_match');
  assert.equal(decide('different',{score:.973,tiles:[.7,.995]}),'insufficient_detail');
  assert.equal(decide('different',{score:.96}),'unique_match');
  assert.equal(decide('different',{score:.99}),'other_region_closer');
  assert.equal(decide('similar',{score:.979}),'unique_match');
  assert.equal(decide('duplicate',{}),'insufficient_detail');
});

test('공식 페이지의 지역·CID 불일치, CIID 누락·중복, 외부 주소는 다운로드하지 않는다',async t=>{
  const s=await setup(t,[await texture()],['cn']);
  for(const [page,links] of [
    [pageUrl.replace('cn','ja'),[picture(1)]],
    [pageUrl.replace('4007','4008'),[picture(1)]],
    [pageUrl,[picture(2),picture(1).replace('4007','4008'),picture(1).replace('type=2','type=1')]],
    [pageUrl,[picture(1),picture(1)+'x']],
    [pageUrl,[picture(1)+'&ciid=2',picture(1)+'&request_locale=en','https://example.com'+picture(1)]],
  ]) {
    const calls=[];
    const request=async url=>{
      calls.push(url);
      return url===pageUrl ? detailPage(page,links) : Buffer.from('invalid');
    };
    assert.equal((await matchQueue({...s,request,refresh:true})).waiting,1);
    assert.deepEqual(calls.slice(1),[pageUrl]);
  }
});

test('밝기가 다른 같은 그림, 지역별 부분 수정, 순서가 뒤집힌 후보를 구분하고 결과를 재사용한다',async t=>{
  const original=await texture(), other=await texture({variant:true});
  const s=await setup(t,[other,original],['ja','en']);
  const request=async url=>printed(url.includes('-jp-')?await texture({bias:22}):other);
  const result=await matchQueue({...s,request});
  assert.equal(result.matched,2);
  const jobs=await s.query();
  assert.equal(jobs['4007:ja:1'].match.display.sha256,sha256(original));
  assert.equal(jobs['4007:en:1'].match.display.sha256,sha256(other));
  assert.equal(jobs['4007:ja:1'].match.regionsCompared[0].relation,'regional_variant');
  assert.ok(jobs['4007:ja:1'].match.comparisons[0].regions.length);
  assert.equal((await matchQueue({...s,request:()=>assert.fail('재요청')})).processed,0);
});

test('발매 이미지가 없거나 잘못된 경우 대기하고 재시도하며 변경된 기존 매핑은 자동 선택하지 않는다',async t=>{
  const original=await texture(), s=await setup(t,[original]);
  const result=await matchQueue({...s,request:async()=>original});
  assert.equal(result.waiting,1);
  assert.equal((await matchQueue({...s,now:2000})).processed,0);
  const request=async()=>printed(original);
  assert.equal((await matchQueue({...s,request,now:3601000})).matched,1);
  const jobs=await s.query();
  jobs['4007:ja:1'].reason='changed';
  await put(s.file,JSON.stringify({version:1,jobs}));
  assert.equal((await matchQueue({...s,request})).review,1);
  const {match}=(await s.query())['4007:ja:1'];
  assert.equal(match.reason,'protected_mapping_changed');
  assert.equal(match.display,undefined);
});

test('단일 지역 보완은 일반판의 전체·윤곽·부분 하한을 모두 만족해야 한다',()=>{
  const m={shape:'ordinary',corr:.980,edge:.93,local:.94,lower:.82,tiles:[.80,null,.96]};
  assert.equal(singleRegionDetail(m),true);
  for (const key of ['corr','edge','local','lower'])
    assert.equal(singleRegionDetail({...m,[key]:m[key]-.0001}),false);
  assert.equal(singleRegionDetail({...m,tiles:[.95,.7999]}),false);
  for(const shape of ['overframe','pendulum'])assert.equal(singleRegionDetail({...m,shape}),false);
});

test('타 지역 참조가 빠져도 활성 단일 지역과 표시 없는 참조를 모두 확인한 경우에만 추가 추천한다',async t=>{
  const art=await texture(),s=await setup(t,[art]);
  const pixels=await sharp(art).greyscale().raw().toBuffer();
  for (let i=0;i<pixels.length;i++) pixels[i]+=Math.round(14.5*Math.sin(i*.075));
  const card=await printed(await sharp(pixels,{raw:{width:192,height:192,channels:1}}).png().toBuffer());
  const request=async url=>{
    if (url.includes('-jp-')) return card;
    throw Error('HTTP_404');
  };
  const key='4007:ja:1';
  await matchQueue({...s,request});
  const jobs=await s.query();
  assert.equal(jobs[key].match.reason,'insufficient_detail');
  jobs[key].singleRegion=true;
  await put(s.file,JSON.stringify({version:1,jobs}));
  assert.equal((await matchQueue({...s,request})).matched,1);
  const matched=await s.query();
  assert.equal(matched[key].match.control.singleRegion,true);
  assert.equal(matched[key].match.display.sha256,sha256(art));
  const dbOnly=async url=>url.includes('-jp-db.')?card:Buffer.from('invalid');
  assert.equal((await matchQueue({...s,request:dbOnly,refresh:true})).review,1);
  const db=(await s.query())[key].match;
  assert.equal(db.reference.watermark,true);
  assert.equal(db.reason,'insufficient_detail');
  await matchQueue({...s,refresh:true,request:async()=>card});
  const duplicate=(await s.query())[key].match;
  assert.equal(duplicate.control.pair.kind,'duplicate');
  assert.equal(duplicate.status,'review');
  matched[key].singleRegion=false;
  await put(s.file,JSON.stringify({version:1,jobs:matched}));
  assert.equal((await matchQueue({...s,request})).review,1);
  assert.equal((await s.query())[key].match.display,undefined);
});

test('반대 지역 단독 후보와 사실상 동점인 후보를 보류한다',async t=>{
  const original=await texture(), wrong=await texture({variant:true});
  const s=await setup(t,[wrong]);
  assert.equal((await matchQueue({...s,request:()=>printed(original)})).review,1);
  const art=await gray(original),card=await gray(await printed(original),true);
  const metrics=score(card,art);
  assert.equal(choose([{...metrics,art,hash:'1'},{...metrics,art,hash:'2'}]).reason,'ambiguous');
});

test('기존 두 판본의 파일·출처·일러스트 번호가 같을 때만 후보로 사용한다',async()=>{
  const sha='a'.repeat(64), art={provider:'hd-arts',sourceImageId:'111',sha256:sha,overframe:false};
  const job={key:'4007:cn:1',cid:'4007',locale:'cn',ciid:1,reason:'new',
    candidates:[{id:'111',provider:'hd-arts',sha256:'b'.repeat(64)}]};
  const index={'4007:ja:1':art,'4007:en:1':art};
  assert.equal(sharedRelease(job,index).candidate,job.candidates[0].sha256);
  for(const change of [{overframe:true},{provider:'user-supplied'},{sourceImageId:'112'},{sha256:'c'.repeat(64)}])
    assert.equal(sharedRelease(job,{...index,'4007:en:1':{...art,...change}}),null);
  for(const change of [{ciid:2},{cid:'4008'},{reason:'changed'},{existingHash:sha},{candidates:[]}])
    assert.equal(sharedRelease({...job,...change},index),null);
  assert.equal(sharedRelease(job,{...index,[job.key]:art}),null);
  const bytes=await texture();
  assert.ok(await sameArtwork(bytes,await sharp(bytes).webp({quality:92}).toBuffer()));
  assert.ok(!await sameArtwork(bytes,await texture({variant:true})));
});

test('기존 파일이 같아도 지역판의 차이·가림·구도 이동·근거 부족은 검수에 남긴다',()=>{
  const m={shape:'ordinary',corr:.99,edge:.98,local:.95,lower:.91,tiles:[.87,null,.91]};
  const pair={score:.965,min:.66,low:.73},guard={conflict:false,cropConflict:false,gain:-.003,regions:[]};
  assert.ok(supportsReuse(m,pair,guard));
  for(const change of [{conflict:true},{gain:.001},{cropConflict:true},{regions:[{index:6}]}])
    assert.ok(!supportsReuse(m,pair,{...guard,...change}));
  for(const change of [{kind:'duplicate'},{kind:'incomparable'},{...pair,min:.25},{...pair,low:.51},{...pair,score:.89}])
    assert.ok(!supportsReuse(m,change,guard));
  for(const change of [{shape:'overframe'},{corr:.96},{lower:.65},{tiles:[.21]}])
    assert.ok(!supportsReuse({...m,...change},pair,guard));
});

test('공유 이미지의 연결이 바뀌면 해당 카드의 자동 판정을 다시 계산한다',async t=>{
  const original=await texture(), s=await setup(t,[original],['cn']);
  const jobs=await s.query();
  Object.assign(jobs['4007:cn:1'].candidates[0],{provider:'hd-arts',id:'111'});
  await put(s.file,JSON.stringify({version:1,jobs}));
  const opts={...s,request:()=>printed(original)};
  assert.equal((await matchQueue(opts)).processed,1);
  const art={provider:'hd-arts',sourceImageId:'111',sha256:'a'.repeat(64),overframe:false};
  const index={'4007:ja:1':art,'4007:en:1':art};
  await put(s.release+'/manifest.json',JSON.stringify({index}));
  assert.equal((await matchQueue(opts)).processed,1);
  assert.equal((await matchQueue(opts)).processed,0);
  delete index['4007:en:1'];
  await put(s.release+'/manifest.json',JSON.stringify({index}));
  assert.equal((await matchQueue(opts)).processed,1);
});

test('일반판이 없는 OF는 원본을 표시 이미지로 쓰지 않는다',async t=>{
  const frame=await texture({width:256,height:372});
  const s=await setup(t,[frame]);
  const request=async()=>frame;
  assert.equal((await matchQueue({...s,request})).review,1);
  const {match}=(await s.query())['4007:ja:1'];
  assert.equal(match.reason,'no_ordinary');
  assert.equal(match.shape,'overframe');
  assert.equal(match.display,undefined);
});

test('상대 지역에 더 가까운 부분 형태와 정렬로 사라지는 구도 이동을 보류한다',async t=>{
  const same={score:.98,corr:.99,box:[32,69,192,192],tiles:[.96,.94]};
  assert.equal(regionalGuard(same,same).conflict,false);
  assert.equal(regionalGuard({...same,tiles:[.7,.94]},same).conflict,true);
  const original=await texture(), s=await setup(t,[original]);
  const shifted=await sharp({create:{width:256,height:372,channels:3,background:'#a19a83'}})
    .composite([{input:original,left:32,top:75}]).png().toBuffer();
  await matchQueue({...s,request:url=>url.includes('-jp-')?shifted:printed(original)});
  const {match}=(await s.query())['4007:ja:1'];
  assert.equal(match.reason,'regional_crop_difference');
  assert.equal(match.display,undefined);
});

test('기존 사용자 업로드가 누락돼도 자동으로 다른 후보에 연결하지 않는다',async t=>{
  const image=await texture(), s=await setup(t,[image]);
  const index={'4007:ja:1':{provider:'user-supplied',sha256:'a'.repeat(64),overframe:true}};
  const jobs=await s.query();
  jobs['4007:ja:1'].existingHash=index['4007:ja:1'].sha256;
  await put(s.file,JSON.stringify({version:1,jobs}));
  await put(s.release+'/manifest.json',JSON.stringify({index}));
  await matchQueue({...s,request:()=>printed(image)});
  const {match}=(await s.query())['4007:ja:1'];
  assert.equal(match.reason,'protected_mapping_changed');
  assert.equal(match.display,undefined);
});

test('DB의 중앙 표시로 바뀐 부분이 가려지면 동점 후보를 검수로 보낸다',async t=>{
  const original=await texture();
  const variant=await sharp(original).composite([{
    input:{create:{width:53,height:25,channels:3,background:'#222'}},left:62,top:82,
  }]).png().toBuffer();
  const s=await setup(t,[original,variant],['ko']);
  await matchQueue({...s,request:()=>printed(original)});
  const {match}=(await s.query())['4007:ko:1'];
  assert.equal(match.reference.watermark,true);
  assert.equal(match.reason,'ambiguous');
  assert.equal(match.display,undefined);
});

test('작업 상한 밖에 있는 이전 선택도 배포본이 바뀌면 무효화한다',async t=>{
  const image=await texture(), s=await setup(t,[image]);
  const jobs=await s.query(), request=()=>printed(image);
  const key='4008:ja:1';
  jobs[key]={...jobs['4007:ja:1'],cid:'4008',key};
  await put(s.file,JSON.stringify({version:1,jobs}));
  assert.equal((await matchQueue({...s,request})).matched,2);
  const index=Object.fromEntries(Object.keys(jobs).map(k=>[k,{sha256:'a'.repeat(64)}]));
  await put(s.release+'/manifest.json',JSON.stringify({index}));
  const result=await matchQueue({...s,request,limit:1});
  assert.deepEqual(result,{processed:1,remaining:1,matched:0,review:1,waiting:1});
  assert.equal((await s.query())[key].match,undefined);
});

test('OF가 동일 지역 일반판 하나와 일치하면 해당 WebP만 표시 후보로 선택한다',async t=>{
  const pixels=Buffer.alloc(128*128);
  let seed=4;
  for (let i=0;i<pixels.length;i++) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    pixels[i]=seed>>>24;
  }
  const normal=await sharp(pixels,{raw:{width:128,height:128,channels:1}}).resize(480,480).webp({lossless:true}).toBuffer();
  const frame=await sharp({create:{width:480,height:698,channels:3,background:'#444'}})
    .composite([{input:normal,left:0,top:96}]).png().toBuffer();
  const s=await setup(t,[frame]);
  const dir=path.join(s.release,'private/illustrations/v2/4007');
  await mkdir(dir,{recursive:true});
  const hash=sha256(normal);
  await writeFile(path.join(dir,hash+'.webp'),normal);
  const index={'4007:ja:2':{sha256:hash},'4007:en:2':{sha256:'b'.repeat(64)}};
  await put(s.release+'/manifest.json',JSON.stringify({index}));
  await matchQueue({...s,request:async()=>frame});
  const {match}=(await s.query())['4007:ja:1'];
  assert.equal(match.reason,'shared_ordinary');
  assert.deepEqual(match.display,{kind:'ordinary',key:'4007:ja:2',sha256:hash});
});

test('수집 이후 변조된 원본은 검수로 분리하고 작업 목록 밖의 경로를 읽지 않는다',async t=>{
  const original=await texture(), s=await setup(t,[original]);
  const request=()=>printed(original);
  const jobs=await s.query();
  await writeFile(path.join(s.directory,jobs['4007:ja:1'].candidates[0].object),'broken');
  assert.equal((await matchQueue({...s,request})).review,1);
  assert.equal((await s.query())['4007:ja:1'].match.reason,'invalid_original');
  assert.equal((await readFile(s.release+'/manifest.json','utf8')),'{"index":{}}');
});
