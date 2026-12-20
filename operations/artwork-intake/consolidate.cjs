'use strict';

// 배포본을 읽기 전용으로 스캔한다. 비교 범위는 같은 카드 내의 모든 파일 쌍이다.
const {readFile, writeFile} = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const {createHash} = require('node:crypto');
const hash = data => createHash('sha256').update(data).digest('hex');
const size = 96;
const round = n => Number(n.toFixed(5));

function compare(a,b) {
  const n = size*size;
  let aa=0,bb=0,ab=0,sa=0,sb=0,delta=0;
  const tiles = new Float64Array(144);
  const peaks = new Float64Array(576);
  for(let i=0;i<n;i++) {
    const x=i%size,y=Math.floor(i/size),j=3*i;
    const l=(a[j]+2*a[j+1]+a[j+2])/4,r=(b[j]+2*b[j+1]+b[j+2])/4;
    aa+=l*l; bb+=r*r; ab+=l*r; sa+=l; sb+=r;
    const d=(Math.abs(a[j]-b[j])+Math.abs(a[j+1]-b[j+1])+Math.abs(a[j+2]-b[j+2]))/3;
    delta+=d;
    tiles[(y>>3)*12+(x>>3)]+=d/64;
    peaks[(y>>2)*24+(x>>2)]+=d/16;
  }
  const corr=(ab-sa*sb/n)/Math.sqrt((aa-sa*sa/n)*(bb-sb*sb/n));
  return [round(corr || 0),round(delta/n),round(Math.max(...tiles)),round(Math.max(...peaks))];
}

async function scan(root,out) {
  const raw = await readFile(path.join(root,'manifest.json'));
  const {index} = JSON.parse(raw);
  const cards = new Map();
  for(const [key,row] of Object.entries(index)) {
    const cid=key.split(':')[0];
    if(!/^[1-9]\d*$/.test(cid) || !/^[a-f0-9]{64}$/.test(row.sha256) ||
       row.object!=='private/illustrations/v2/'+cid+'/'+row.sha256+'.webp') throw Error(key);
    if(!cards.has(cid)) cards.set(cid,new Map());
    cards.get(cid).set(row.sha256,row);
  }
  const pairs=[],queue=[...cards];
  let total=0;
  async function worker() {
    while(queue.length) {
      const [cid,files]=queue.pop(), samples=[];
      for(const [id,row] of files) {
        const bytes=await readFile(path.join(root,row.object));
        if(hash(bytes)!==id) throw Error(row.object);
        const img=sharp(bytes,{failOn:'warning'});
        const meta=await img.metadata();
        if(meta.format!=='webp'||meta.width!==row.width||meta.height!==row.height) throw Error(row.object);
        const pixels=await img.flatten({background:'#fff'}).toColourspace('srgb')
          .resize(size,size,{fit:'fill'}).raw().toBuffer();
        for(const [other,ref] of samples) pairs.push([cid,other,id,...compare(ref,pixels)]);
        samples.push([id,pixels]); total++;
      }
    }
  }
  await Promise.all(Array.from({length:4},worker));
  pairs.sort((a,b)=>a[0]-b[0]||a[1].localeCompare(b[1])||a[2].localeCompare(b[2]));
  const summary={manifest:hash(raw),cards:cards.size,files:total,sources:Object.keys(index).length};
  await writeFile(path.join(out,'pairs.json'),JSON.stringify({...summary,pairs})+'\n',{flag:'wx'});
  console.log({...summary,pairs:pairs.length});
}


// 구형 사각 그림은 여백과 잘린 위치가 다르다. 축마다 미세한 확대와 평행 이동만
// 허용한 뒤, 한 부분만 바뀐 발매판도 찾을 수 있도록 영역별 색상 차이를 남긴다.
function sample(data,x,y,k) {
  const u=Math.floor(x),v=Math.floor(y),i=(v*size+u)*3+k;
  const dx=x-u,dy=y-v,j=i+size*3;
  return (data[i]*(1-dx)+data[i+3]*dx)*(1-dy)+(data[j]*(1-dx)+data[j+3]*dx)*dy;
}
function align(a,b) {
  const center=(size-1)/2;
  function error([sx,sy,dx,dy]) {
    let sum=0;
    for(let y=8;y<88;y+=3) {
      const yy=y+dy+sy*(y-center)/center;
      for(let x=8;x<88;x+=3) {
        const xx=x+dx+sx*(x-center)/center;
        const i=(y*size+x)*3;
        sum+=Math.abs(a[i+1]-sample(b,xx,yy,1))+Math.abs(a[i]-sample(b,xx,yy,0));
      }
    }
    return sum;
  }
  let params=[0,0,0,0],best=error(params);
  function probe(next) {
    if(Math.abs(next[0])+Math.abs(next[2])>7 || Math.abs(next[1])+Math.abs(next[3])>7)return;
    const value=error(next);
    if(value<best){params=next;best=value;}
  }
  for(let s=-5;s<=5;s++)probe([s,s,0,0]);
  for(const step of [2,1,.5,.25,.125]) {
    for(const k of [2,3,0,1]) {
      const base=params;
      for(const sign of [-1,1]) {
        const next=base.slice();next[k]+=sign*step;probe(next);
      }
    }
  }
  const [sx,sy,dx,dy]=params;
  let count=0,sum=0,aa=0,bb=0,ab=0,sa=0,sb=0,peak=0,tint=0;
  for(let y=0;y<size;y+=6)for(let x=0;x<size;x+=6) {
    let local=0,n=0;
    const shift=[0,0,0];
    for(let i=y;i<y+6;i++)for(let j=x;j<x+6;j++) {
      const u=j+dx+sx*(j-center)/center,v=i+dy+sy*(i-center)/center;
      if(u<0||u>=size-1||v<0||v>=size-1)continue;
      for(let k=0;k<3;k++) {
        const p=a[(i*size+j)*3+k],q=sample(b,u,v,k);
        sa+=p;sb+=q;aa+=p*p;bb+=q*q;ab+=p*q;
        local+=Math.abs(p-q);shift[k]+=p-q;
      }
      n++;
    }
    sum+=local;count+=n*3;
    if(n>=16) {
      peak=Math.max(peak,local/(3*n));
      tint=Math.max(tint,...shift.map(d=>Math.abs(d)/n));
    }
  }
  const corr=(ab-sa*sb/count)/Math.sqrt((aa-sa*sa/count)*(bb-sb*sb/count));
  return {corr:round(corr||0),diff:round(sum/count),peak:round(peak),tint:round(tint),params};
}

const legacy = row => ['legacy-storage','curated-fallback'].includes(row.provider);
// 같은 파일을 쓰는 일반판과 OF가 모두 있으면 일반판 비교용 레코드를 사용한다.
// 실제 판본별 OF 표시는 index에서만 읽고 수정하지 않는다.
function comparisonAssets(index) {
  const assets=new Map();
  for(const row of Object.values(index)){
    if(!assets.has(row.sha256) || assets.get(row.sha256).overframe) assets.set(row.sha256,row);
  }
  return assets;
}

async function refine(root,out) {
  const raw=await readFile(path.join(root,'manifest.json'));
  const {index}=JSON.parse(raw);
  const {manifest,pairs}=JSON.parse(await readFile(path.join(out,'pairs.json')));
  if(hash(raw)!==manifest)throw Error('MANIFEST_CHANGED');
  const assets=comparisonAssets(index);
  const results=[];
  async function pixels(row,crop) {
    const bytes=await readFile(path.join(root,row.object));
    if(hash(bytes)!==row.sha256)throw Error(row.object);
    const img=sharp(bytes);
    if(crop)img.extract({top:0,left:0,width:row.width,height:Math.round(row.width*216/290)});
    return img.flatten({background:'#fff'}).toColourspace('srgb')
      .resize(size,size,{fit:'fill'}).raw().toBuffer();
  }
  async function worker() {
    while(pairs.length) {
      const [cid,left,right,corr]=pairs.pop();
      const [a,b]=[assets.get(left),assets.get(right)].sort((x,y)=>x.inputWidth-y.inputWidth);
      if(!legacy(a)||legacy(b)||a.overframe||b.overframe)continue;
      const crop=a.width>a.height && b.width<b.height;
      if(!crop && corr<.28)continue;
      const [p,q]=await Promise.all([pixels(a,false),pixels(b,crop)]);
      results.push({cid,from:a.sha256,to:b.sha256,crop,...align(p,q)});
    }
  }
  await Promise.all(Array.from({length:4},worker));
  results.sort((a,b)=>a.cid-b.cid||a.from.localeCompare(b.from)||a.to.localeCompare(b.to));
  await writeFile(path.join(out,'aligned.json'),JSON.stringify({manifest,results})+'\n',{flag:'wx'});
  console.log({compared:results.length});
}

// 블랙 매지션 7·8·16·17번 육안 대조. 번호가 같아도 파일이 바뀌면 재판정한다.
const visualMatches=new Map([
  ['f718271ae86deda1bf0724c01ab244a24da64a5c51678ad1dc7d3ca05e87f5a8','2bba22a99d2666c7107c0d29586dacffeab0c8e807dd3a5e41b7a19d64f57a6b'],
  ['11eb33412b8e0003c91f9a885b14f74a0fa4b5b654932ab28b1c9ce26323f2d9','8327f5b4f92db5e231d661b6b467102e9b692beb90c9b4c3f5921e21b66f3dfb'],
  ['920afe0d9d58dec1d0e1a160b4ba60946205ae374441995a773b2d10920a8f51','69ca5a829a6f91e366e64b4ea3b2ab551b4ee559f1943523954d3c764d413945'],
  ['e583edc5c72284d474726a7419b98cdaa71d7e686835ae6d42f65999f16dbb48','cd1811f61c451a540e3f101eac01a0a50735ffbb2a63005ba2bb9e12a49c0c1a'],
]);

// 기존 배포의 객체를 그대로 참조하는 매니페스트만 만든다.
// 서로 다른 지역이 같은 저화질 파일을 쓰더라도 판본별로 후보를 다시 확인한다.
function decide(key,row,index,candidates,locked) {
  if (locked.has(key) || row.overframe || row.selection!=='existing-db-image-mapping')
    return 'protected';
  const [cid,,ciid]=key.split(':');
  const references=['ja','en'].map(locale=>index[[cid,locale,ciid].join(':')]);
  const eligible=references.filter(r=>r && !r.overframe && !legacy(r) &&
    r.inputWidth>row.inputWidth && r.inputHeight>row.inputHeight);
  if(!eligible.length)return 'no-reference';
  const best=candidates[0];
  if(!best)return 'unmatched';
  const target=eligible.find(r=>r.sha256===best.to);
  if(!target)return 'reference-conflict';
  // 세로 원화의 상단만 비슷한 경우와 서로 다른 종횡비는 보존한다.
  if(best.crop || row.width*target.height!==row.height*target.width)return 'crop';
  if(candidates.slice(1).some(other=>other.corr>=best.corr-.025))return 'ambiguous';
  const shared=eligible.length===2 && eligible[0].sha256===eligible[1].sha256;
  const reviewed=visualMatches.get(row.sha256)===target.sha256;
  // 여러 지역이 구형 공용 이미지를 물려받아 실제 지역판을 구분할 수 없다.
  if(!reviewed && references.every(Boolean) && !shared)return 'regional-review';
  if(!reviewed && (best.corr<(shared ? .96 : .97) || best.diff>(shared?12:10) ||
     best.peak>(shared?32:26) || best.tint>(shared?26:20) ||
     best.params.some(x=>Math.abs(x)>2)))return 'local-difference';
  return {target,reason:reviewed?'visual':shared?'shared':'unique'};
}

async function build(root,out) {
  const {mkdir}=require('node:fs/promises');
  const raw=await readFile(path.join(root,'manifest.json'));
  const manifest=hash(raw);
  const {index,imageSpec,schemaVersion}=JSON.parse(raw);
  const aligned=JSON.parse(await readFile(path.join(out,'aligned.json')));
  const scanData=JSON.parse(await readFile(path.join(out,'pairs.json')));
  if(aligned.manifest!==manifest || scanData.manifest!==manifest)throw Error('MANIFEST_CHANGED');
  const locked=new Set();
  for(const [file,field] of [['review-decisions','choices'],['regional-corrections','edits']]){
    const data=JSON.parse(await readFile(path.join(root,file+'.json')));
    for(const item of data[field])locked.add(item.key);
  }
  const bySource=new Map();
  for(const item of aligned.results){
    const id=item.cid+':'+item.from;
    if(!bySource.has(id))bySource.set(id,[]);
    bySource.get(id).push(item);
  }
  for(const list of bySource.values())list.sort((a,b)=>b.corr-a.corr);
  const next={...index},changes=[],held={},counts={};
  for(const [key,row] of Object.entries(index)){
    if(!legacy(row))continue;
    const id=key.split(':')[0]+':'+row.sha256;
    const result=decide(key,row,index,bySource.get(id)||[],locked);
    if(typeof result==='string'){
      (held[result]??=[]).push(key);
      continue;
    }
    const {target,reason}=result;
    next[key]={...target,sourceId:row.sourceId,overframe:row.overframe,selection:'verified-resolution-upgrade'};
    changes.push([key,row.sha256,target.sha256,reason]);
    counts[reason]=(counts[reason]||0)+1;
  }
  const files=rows=>new Set(Object.values(rows).map(r=>r.object));
  const before=files(index),after=files(next);
  if(before.size!==scanData.files || Object.keys(next).length!==scanData.sources)throw Error('SCAN_MISMATCH');
  const summary={manifest,before:before.size,after:after.size,changed:changes.length,counts,
    held:Object.fromEntries(Object.entries(held).map(([k,v])=>[k,v.length]))};
  const dir=path.join(out,'release');
  await mkdir(dir);
  for(const [name,data] of [['audit',{summary,changes,held}],['manifest',{schemaVersion,imageSpec,index:next}]]){
    await writeFile(path.join(dir,name+'.json'),JSON.stringify(data)+'\n',{flag:'wx'});
  }
  console.log(summary);
}

module.exports={decide,comparisonAssets,align,sample,size,hash,legacy};
if(require.main===module){
  const [root,out,mode='scan']=process.argv.slice(2);
  const action=new Map(Object.entries({scan,refine,build})).get(mode);
  if(!action || !root || !out)throw Error('consolidate.cjs <release> <out> [scan|refine|build]');
  action(root,out).catch(e=>{console.error(e);process.exitCode=1;});
}
