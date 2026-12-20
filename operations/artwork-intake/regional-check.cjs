'use strict';

const fs=require('node:fs/promises');
const sharp=require('sharp');
const {hash,align,legacy}=require('./consolidate.cjs');
const {residual}=require('./recheck.cjs');
const {gray,score,choose}=require('./shape.cjs');
const {comparePrints}=require('./regions.cjs');
const root='/out/regional',base='/out/recheck-color/release';
const read=async f=>JSON.parse(await fs.readFile(f));
const write=(file,obj)=>fs.writeFile(file,JSON.stringify(obj)+'\n',{flag:'wx'});
const stages=['regional-review','ambiguous','reference-conflict','no-reference','protected'];
const object=(cid,h)=>'private/illustrations/v2/'+cid+'/'+h+'.webp';

async function checked(path,expected){
  const bytes=await fs.readFile(path);
  if(hash(bytes)!==expected)throw Error('HASH '+path);
  return bytes;
}

async function print(kind,key){
  const file=root+'/'+kind+'/'+key;
  const info=await read(file+'.json');
  if(info.key!==key)throw Error(key);
  if(!info.sha256)return null;
  const bytes=await checked(file+'.img',info.sha256);
  const card=await gray(bytes,true);
  const rgb=await sharp(bytes).flatten().toColourspace('srgb').resize(256,372,{fit:'fill'}).raw().toBuffer();
  return {info,card,rgb};
}

// 같은 크기의 발매 이미지에서 워터마크 아래 영역까지 비교한다.
function printDistance(a,b){
  const pair=comparePrints(a,b);
  let peak=0,total=0;
  for(let y=76;y<256;y+=10)for(let x=38;x<218;x+=10){
    let local=0;
    for(let i=y;i<y+10;i++)for(let j=x*3;j<(x+10)*3;j++){
      const pos=i*768+j;
      local+=Math.abs(a.rgb[pos]-b.rgb[pos]);
    }
    total+=local;
    peak=Math.max(peak,local/300);
  }
  return {...pair,peak:+peak.toFixed(3),mean:+(total/97200).toFixed(3)};
}

async function sample(bytes){
  return sharp(bytes).flatten({background:'#fff'}).toColourspace('srgb')
    .resize(96,96,{fit:'fill'}).blur(.65).raw().toBuffer();
}
async function measure(cid,jobs,rows,withSources){
  const candidates=new Map(),anchors=[],low=new Map(),extra=[];
  for(const [k,r] of rows){
    if(legacy(r)||r.overframe||r.inputWidth<512)continue;
    if(/:(ja|en):/.test(k)){
      const ref=await print('anchors',k);
      if(ref)anchors.push({key:k,sha:r.sha256,ref});
    }
    if(!candidates.has(r.sha256)){
      if(r.object!==object(cid,r.sha256))throw Error(k);
      candidates.set(r.sha256,{row:r,bytes:await checked('/release/'+r.object,r.sha256),key:k});
    }
  }
  if(withSources){
    for(const c of (await read(root+'/sources/'+cid+'.json')).candidates){
      if(c.width<512||c.height<512||!(c.width===c.height||c.width===712&&[908,528].includes(c.height))||
        [...candidates.values()].some(a=>a.row.inputSha256===c.sha256))continue;
      if(!/^originals\/[a-f0-9]{64}\.(jpg|png|webp)$/.test(c.object))throw Error(cid);
      const bytes=await sharp(await checked(root+'/'+c.object,c.sha256)).rotate().resize(512,512,{fit:'inside'}).webp({quality:92}).toBuffer();
      const sha256=hash(bytes),{width,height}=await sharp(bytes).metadata();
      if(candidates.has(sha256))continue;
      const row={sha256,object:object(cid,sha256),width,height,inputWidth:c.width,inputHeight:c.height,
        inputSha256:c.sha256,provider:c.provider,sourceImageId:c.id,sourceUrl:c.url,overframe:false};
      if(c.oid)row.sourceObjectId=c.oid;
      candidates.set(sha256,{row,bytes,key:null});
      extra.push({row,original:c.object});
    }
  }
  for(const c of candidates.values()){
    if(c.row.width<c.row.height && c.row.width/c.row.height>.77 && c.row.width/c.row.height<.8){
      c.bytes=await sharp(c.bytes).extract({left:0,top:0,width:c.row.width,height:Math.round(c.row.width*216/290)}).png().toBuffer();
    }
    c.art=await gray(c.bytes);
    c.sample=await sample(c.bytes);
  }
  const results=[];
  for(const [key,stage,r] of jobs){
    const ref=await print('prints',key);
    const result={key,stage,from:r.sha256,print:ref?.info.sha256,peers:[],scores:[]};
    results.push(result);
    if(!ref)continue;
    if(!low.has(r.sha256)){
      const bytes=await checked('/release/'+object(cid,r.sha256),r.sha256);
      const raw=await sample(bytes),checks={};
      for(const [to,c] of candidates){
        const m=align(raw,c.sample);
        checks[to]={corr:m.corr,params:m.params,...residual(raw,c.sample,m.params)};
      }
      low.set(r.sha256,checks);
    }
    result.peers=anchors.map(({key,sha,ref:other})=>({key,sha,...printDistance(ref,other)}));
    const scored=[];
    for(const [to,c] of candidates){
      if(c.art.shape!==(r.width===r.height?'ordinary':'pendulum'))continue;
      const s=score(ref.card,c.art,ref.info.watermark);
      scored.push({...s,art:c.art,hash:to});
    }
    result.choice=choose(scored,ref.info.watermark);
    result.scores=scored.map(({art,tiles,...s})=>({...s,min:Math.min(...tiles.filter(t=>t!=null)),original:low.get(r.sha256)[s.hash]}));
  }
  return {cid,extra,results};
}

async function run(limit){
  const {index}=await read(base+'/manifest.json'),{held}=await read(base+'/audit.json');
  const cards=new Map();
  for(const stage of stages)for(const k of held[stage]){
    const cid=k.split(':')[0];
    if(!cards.has(cid))cards.set(cid,{jobs:[],rows:[]});
    cards.get(cid).jobs.push([k,stage,index[k]]);
  }
  for(const [k,r] of Object.entries(index))cards.get(k.split(':')[0])?.rows.push([k,r]);
  const dir=root+'/scores';
  await fs.mkdir(dir,{recursive:true});
  const finished=new Set(await fs.readdir(dir));
  const queue=[...cards].filter(([cid])=>!finished.has(cid+'.json')).sort(([a],[b])=>a-b);
  let done=0;
  async function worker(){
    while(queue.length){
      const [cid,{jobs,rows}]=queue.shift();
      const withSources=jobs.some(([,s])=>['protected','no-reference'].includes(s));
      try{
        const result=await measure(cid,jobs,rows,withSources);
        await write(dir+'/'+cid+'.json',result);
        done++;
      }catch(e){if(!limit||e.code!=='ENOENT')throw e;}
    }
  }
  await Promise.all(Array.from({length:4},worker));
  console.log({cards:cards.size,done,previous:finished.size});
}

if(require.main===module)(process.argv[2]==='build'?build(process.argv[3]):run(process.argv[2]==='partial')).catch(e=>{console.error(e);process.exitCode=1;});

// 고화질 후보와 해당 지역 실물 이미지, 기존 파일의 일치가 모두 필요하다.
function decideRegional(result,equivalent,corroborated=false){
  const {stage,print,peers,choice,scores}=result;
  if(stage==='protected')return 'protected';
  if(!print)return 'missing-print';
  if(!scores.length)return 'no-candidate';
  const close=peers.filter(p=>p.kind==='duplicate'||(p.score>=.995&&p.min>=.84&&p.low>=.92&&p.peak<=10));
  const matches=new Set(close.map(p=>p.sha));
  const first=scores[0];
  let best=first;
  if(matches.size===1){
    best=scores.find(s=>matches.has(s.hash));
    if(!best||first.score-best.score>.006)return 'print-conflict';
  }
  if(best.corr<.97||best.local<.85||best.edge<.85||best.lower<.70||best.min<.30||best.coverage<30)return 'detail';
  if(matches.size!==1){
    const strong=best.corr>=.98&&best.edge>=.93&&best.local>=.94&&best.lower>=.82&&best.min>=.70;
    const supported=corroborated&&best.corr>=.975&&best.edge>=.94&&best.min>=.82&&best.lower>=.90;
    if(!supported&&(!strong||!(choice.reason==='unique_match'||equivalent)))return 'unresolved';
  }
  const m=best.original;
  if(m.params.some(x=>Math.abs(x)>1.75)||m.corr<.97||m.edge<.96||m.mean>7||
    m.peak>22||m.tint>30||m.fit.some(([gain,bias,sat])=>Math.abs(gain-1)>.16||
      Math.abs(bias)>22||Math.abs(sat)>.4))return 'legacy-difference';
  return {sha:best.hash,anchor:close.find(p=>p.sha===best.hash)?.key||null};
}

// HD Arts와 Master Duel의 같은 원화가 다른 색 공간·압축으로 들어온 경우.
// 작은 위치 보정만 허용하고 중앙 표시 없는 원화 전체에서 영역별 차이를 검사한다.
async function sameSourceDrawing(left,right){
  const [a,b]=await Promise.all([sample(left),sample(right)]);
  const {corr,params}=align(a,b);
  if(corr<.995||params.some(p=>Math.abs(p)>.5))return false;
  const m=residual(a,b,params);
  return m.edge>=.99&&m.mean<=4&&m.peak<=14&&m.tint<=16&&
    m.fit.every(([gain,bias,sat])=>Math.abs(gain-1)<=.10&&Math.abs(bias)<=12&&Math.abs(sat)<=.2);
}

async function build(dest){
  const {sameArtwork}=require('./regions.cjs');
  const baseline=await fs.readFile(base+'/manifest.json'),manifest=JSON.parse(baseline);
  const {index}=manifest,previous=await read(base+'/audit.json');
  const locked=new Set();
  for(const [f,field] of [['review-decisions','choices'],['regional-corrections','edits']]){
    for(const v of (await read('/release/'+f+'.json'))[field])locked.add(v.key);
  }
  const pending=new Map(),held={},changes=[],added={},proof={};
  for(const [stage,list] of Object.entries(previous.held)){
    if(!stages.includes(stage)){held[stage]=list;continue;}
    for(const key of list)pending.set(key,stage);
  }
  const cids=new Set([...pending.keys()].map(k=>k.split(':')[0]));
  const dir=root+'/'+dest;
  if(!/^release(-[0-9]+)?$/.test(dest))throw Error('INVALID_OUTPUT');
  await fs.mkdir(dir);
  const byCard=new Map();
  for(const [key,row] of Object.entries(index)){
    const cid=key.split(':')[0];
    if(!cids.has(cid)||legacy(row)||row.overframe)continue;
    if(!byCard.has(cid))byCard.set(cid,new Map());
    byCard.get(cid).set(row.sha256,row);
  }
  for(const cid of cids){
    const raw=await fs.readFile(root+'/scores/'+cid+'.json');
    proof[cid]=hash(raw);
    const {results,extra}=JSON.parse(raw);
    const existing=byCard.get(cid)||new Map(),sources=new Map(extra.map(x=>[x.row.sha256,x]));
    const cache=new Map(),pairs=new Map();
    async function bytes(h){
      if(cache.has(h))return cache.get(h);
      const c=sources.get(h);
      const b=existing.has(h)?await checked('/release/'+object(cid,h),h):
        await sharp(await checked(root+'/'+c.original,c.row.inputSha256)).rotate()
          .resize(512,512,{fit:'inside'}).webp({quality:92}).toBuffer();
      if(hash(b)!==h)throw Error('RENDER_CHANGED');
      cache.set(h,b);
      return b;
    }
    async function identical(a,b){
      const id=[a,b].sort().join(':');
      if(!pairs.has(id)){
        const x=await bytes(a),y=await bytes(b);
        const bothNew=sources.has(a)&&sources.has(b)&&sources.get(a).row.provider!==sources.get(b).row.provider;
        pairs.set(id,await sameArtwork(x,y)||bothNew&&await sameSourceDrawing(x,y));
      }
      return pairs.get(id);
    }
    for(const result of results){
      const {key,stage,from,scores}=result,old=index[key];
      if(!key.startsWith(cid+':')||pending.get(key)!==stage||old.sha256!==from)throw Error(key);
      pending.delete(key);
      let equivalent=false;
      if(result.choice?.reason==='ambiguous'&&stage==='no-reference'){
        const rivals=result.choice.comparisons.filter(c=>!c.clear);
        equivalent=rivals.length>0;
        for(const c of rivals)if(!await identical(scores[0].hash,c.hash))equivalent=false;
      }
      // 워터마크 없는 일·영 발매판 양쪽에서 이미 일치한 단일 후보를 재확인한다.
      const corroborated=stage==='no-reference'&&scores.length===1&&
        ['ja','en'].every(locale=>results.some(other=>other.key===cid+':'+locale+':'+key.split(':')[2]&&
          other.scores[0]?.hash===scores[0].hash&&other.choice.reason==='unique_match'&&
          other.scores[0].min>=.80&&other.scores[0].original.tint<=25));
      const choice=decideRegional(result,equivalent,corroborated);
      if(typeof choice==='string'){
        (held['regional-'+choice]??=[]).push(key);
        continue;
      }
      let to=choice.sha;
      // 동일한 배포 파일이 있으면 추가 업로드를 피한다. 새 후보끼리는 더 큰 원본을 우선한다.
      if(!existing.has(to)){
        for(const h of existing.keys()){
          if(await identical(to,h)){to=h;break;}
        }
      }
      if(!existing.has(to)&&equivalent){
        for(const s of scores){
          const alt=sources.get(s.hash)?.row;
          if(alt&&alt.inputWidth>sources.get(to).row.inputWidth&&await identical(to,s.hash))to=s.hash;
        }
      }
      const target=existing.get(to)||sources.get(to).row;
      if(locked.has(key)||old.overframe||target.overframe||target.object!==object(cid,to)||
        old.selection!=='existing-db-image-mapping'||target.inputWidth<=old.inputWidth||
        target.inputHeight<=old.inputHeight||!legacy(old))throw Error('PROTECTED '+key);
      if(!existing.has(to)&&!added[target.object]){
        const file=dir+'/'+target.object,b=await bytes(to);
        await fs.mkdir(require('node:path').dirname(file),{recursive:true});
        await fs.writeFile(file,b,{flag:'wx'});
        added[target.object]={sha256:to,width:target.width,height:target.height,bytes:b.length};
      }
      index[key]={...target,overframe:old.overframe,sourceId:old.sourceId,selection:'verified-resolution-upgrade'};
      changes.push([key,from,to,stage,choice.anchor,choice.sha]);
    }
  }
  if(pending.size)throw Error('INCOMPLETE');
  await write(dir+'/manifest.json',manifest);
  await write(dir+'/audit.json',{parent:hash(baseline),proof,changes,held});
  await write(dir+'/additional-objects.json',{schemaVersion:1,objects:added});
  console.log({changes:changes.length,added:Object.keys(added).length,files:new Set(Object.values(index).map(v=>v.sha256)).size});
}

module.exports={decideRegional,sameSourceDrawing};
