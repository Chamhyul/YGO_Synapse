'use strict';

const {readFile,writeFile,mkdir}=require('node:fs/promises');
const path=require('node:path');
const sharp=require('sharp');
const {comparisonAssets,align,sample,size,hash,legacy}=require('./consolidate.cjs');
const stages=['unmatched','local-difference','crop'];
const round=x=>Number(x.toFixed(5));

// 전체 영상에 하나의 색상 변환만 허용한다. 채널별 밝기와 채도를 함께 추정하고
// 색차가 거의 없는 그림에서는 원래 채도를 유지하도록 정규화한다.
function colorFit(src,dst,k){
  let x=0,y=0,z=0,xx=0,xy=0,zz=0,xz=0,yz=0,n=0;
  for(let j=2;j<size-2;j++)for(let i=2;i<size-2;i++){
    const p=(j*size+i)*3;
    const a=src[p+k],b=dst[p+k],c=a-(src[p]+2*src[p+1]+src[p+2])/4;
    n++;x+=a;y+=b;z+=c;xx+=a*a;xy+=a*b;zz+=c*c;xz+=a*c;yz+=b*c;
  }
  xx+=16*n-x*x/n;xy+=16*n-x*y/n;zz+=25*n-z*z/n;xz-=x*z/n;yz-=y*z/n;
  const det=xx*zz-xz*xz;
  const gain=(xy*zz-yz*xz)/det,sat=(yz*xx-xy*xz)/det;
  return [gain,(y-gain*x-sat*z)/n,sat];
}

// 4×4 영역의 색 편차, 휘도 윤곽, 전체 오차를 독립적으로 검사한다.
function residual(a,b,[sx,sy,dx,dy]){
  const c=(size-1)/2, count=size*size;
  const src=new Float32Array(count*3), dst=new Float32Array(count*3);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const u=x+dx+sx*(x-c)/c,v=y+dy+sy*(y-c)/c;
    if(u<0||v<0||u>=size-1||v>=size-1)continue;
    for(let k=0;k<3;k++){
      const i=3*(size*y+x)+k;
      src[i]=sample(b,u,v,k);
      dst[i]=a[i];
    }
  }
  const fit=[0,1,2].map(k=>colorFit(src,dst,k));
  let sum=0,peak=0,tint=0,aa=0,bb=0,ab=0;
  for(let y=2;y<size-5;y+=2)for(let x=2;x<size-5;x+=2){
    let delta=0;
    for(let k=0;k<3;k++){
      let shift=0;
      const [gain,bias,sat]=fit[k];
      for(let j=y;j<y+4;j++)for(let i=x;i<x+4;i++){
        const id=3*(size*j+i)+k;
        const gray=(src[id-k]+2*src[id-k+1]+src[id-k+2])/4;
        const diff=dst[id]-Math.min(255,Math.max(0,gain*src[id]+bias+sat*(src[id]-gray)));
        shift+=diff;delta+=Math.abs(diff);
      }
      tint=Math.max(tint,Math.abs(shift)/16);
    }
    peak=Math.max(peak,delta/48);sum+=delta/48;
    const id=3*(size*(y+1)+x+1);
    for(const off of [3,3*size]){
      const left=dst[id+off]-dst[id-off]+2*(dst[id+off+1]-dst[id-off+1])+dst[id+off+2]-dst[id-off+2];
      const right=src[id+off]-src[id-off]+2*(src[id+off+1]-src[id-off+1])+src[id+off+2]-src[id-off+2];
      aa+=left*left;bb+=right*right;ab+=left*right;
    }
  }
  return {fit:fit.map(v=>v.map(round)),mean:round(sum/45**2),peak:round(peak),tint:round(tint),
    edge:round(ab/Math.max(1,Math.sqrt(aa*bb)))};
}

async function pixels(root,row,crop){
  const bytes=await readFile(path.join(root,row.object));
  if(hash(bytes)!==row.sha256)throw Error(row.object);
  const img=sharp(bytes,{failOn:'warning'});
  if(crop)img.extract({top:0,left:0,width:row.width,height:Math.round(row.width*216/290)});
  // 똑같은 저역 필터로 WebP 블록과 확대 선명도 차이를 줄인다.
  return img.flatten({background:'#fff'}).toColourspace('srgb').resize(size,size,{fit:'fill'})
    .blur(.65).raw().toBuffer();
}

async function compare(root,index,audit){
  const assets=comparisonAssets(index),cards=new Map(),jobs=new Map();
  for(const [key,row] of Object.entries(index)){
    const cid=key.split(':')[0];
    if(!cards.has(cid))cards.set(cid,new Set());
    if(!legacy(row)&&!row.overframe)cards.get(cid).add(row.sha256);
  }
  for(const stage of stages)for(const key of audit.held[stage]){
    const {sha256:from}=index[key],cid=key.split(':')[0];
    jobs.set(from,{cid,from,stage});
  }
  const queue=[...jobs.values()];
  async function worker(){
    while(queue.length){
      const job=queue.pop(),row=assets.get(job.from);
      const a=await pixels(root,row,false);
      job.matches=[];
      for(const to of cards.get(job.cid)){
        const target=assets.get(to);
        if(target.inputWidth<=row.inputWidth||target.inputHeight<=row.inputHeight)continue;
        const crop=row.width>row.height && target.width<target.height;
        const b=await pixels(root,target,crop);
        const metrics=align(a,b);
        job.matches.push({to,crop,...metrics,corrected:residual(a,b,metrics.params)});
      }
      job.matches.sort((a,b)=>b.corr-a.corr);
    }
  }
  await Promise.all(Array.from({length:4},worker));
  return [...jobs.values()];
}

// 일본판·영어판의 실제 파일이 다르면 공용 저화질 파일만으로 지역을 추정하지 않는다.
function classify(key,index,job){
  const row=index[key], [cid,,ciid]=key.split(':');
  if(row.sha256!==job.from||cid!==job.cid||row.overframe||
    row.selection!=='existing-db-image-mapping'||!legacy(row))throw Error('INVALID_SOURCE '+key);
  const refs=['ja','en'].map(l=>index[[cid,l,ciid].join(':')]).filter(Boolean);
  if(!refs.length||refs.some(r=>r.overframe||legacy(r)||r.sha256!==refs[0].sha256))return 'regional';
  const target=refs[0], [best,other]=job.matches;
  if(!best||best.to!==target.sha256||target.inputWidth<=row.inputWidth||
    target.inputHeight<=row.inputHeight)return 'reference';
  if(other && other.corr>=best.corr-.025)return 'ambiguous';
  const wide=row.width>row.height;
  if(wide){
    // 상단 그림이 일치하고 일본·영어 양쪽이 동일 원화를 제공할 때만 원화 전체를 공유한다.
    if(refs.length!==2||row.inputWidth!==290||row.inputHeight!==216||
      !(best.crop ? target.width/target.height>=.77 && target.width/target.height<=.80 :
        Math.abs(row.width/row.height-target.width/target.height)<.01))return 'aspect';
  }else if(target.width!==target.height||row.width!==row.height)return 'aspect';
  const strict=wide||refs.length===1;
  const {fit,edge,mean,peak,tint}=best.corrected;
  if(best.params.some(x=>Math.abs(x)>1.75)||best.corr<(strict ? .985 : .97)||
     edge<(strict ? .975 : .96))return 'structure';
  if(fit.some(([gain,bias,sat])=>Math.abs(gain-1)>.16||Math.abs(bias)>22||Math.abs(sat)>.4))
    return 'color';
  if(mean>(strict?6:7)||peak>(strict?18:22)||tint>(strict?24:30))return 'local';
  return target;
}

async function build(dir,index,previous,audit,identity){
  const raw=await readFile(path.join(dir,'comparison.json'));
  const data=JSON.parse(raw);
  for(const k of Object.keys(identity))if(data[k]!==identity[k])throw Error('STALE_'+k);
  const jobs=new Map(data.jobs.map(j=>[j.from,j]));
  const next=JSON.parse(previous),changes=[],held={},summary={},results=new Map();
  for(const [reason,keys] of Object.entries(audit.held)){
    for(const key of keys){
      const row=next.index[key];
      if(!stages.includes(reason)){
        (held[reason]??=[]).push(key);
        continue;
      }
      const job=jobs.get(row.sha256);
      if(job?.stage!==reason)throw Error('STAGE_MISMATCH '+key);
      const result=classify(key,index,job);
      const status=typeof result==='string'?result:'merged';
      if(!results.has(job.from))results.set(job.from,{stage:reason,status});
      if(results.get(job.from).status!==status)throw Error('MIXED_STATUS '+key);
      if(status!=='merged'){
        (held['recheck-'+status]??=[]).push(key);
        continue;
      }
      next.index[key]={...result,sourceId:row.sourceId,overframe:row.overframe,selection:'verified-resolution-upgrade'};
      changes.push([key,row.sha256,result.sha256,reason]);
    }
  }
  if(results.size!==jobs.size)throw Error('UNUSED_JOB');
  for(const {stage,status} of results.values()){
    const counts=summary[stage]??={};
    counts[status]=(counts[status]||0)+1;
  }
  const dest=path.join(dir,'release');
  await mkdir(dest);
  const log={...identity,comparison:hash(raw),summary,changes,held};
  for(const [name,obj] of [['manifest',next],['audit',log]]){
    await writeFile(path.join(dest,name+'.json'),JSON.stringify(obj)+'\n',{flag:'wx'});
  }
  console.log(summary,changes.length);
}

async function main(root,out,mode){
  const load=(dir,name)=>readFile(path.join(dir,name+'.json'));
  const base=await load(root,'manifest'),previous=await load(out,'release/manifest'),log=await load(out,'release/audit');
  const audit=JSON.parse(log),{index}=JSON.parse(base);
  const identity={manifest:hash(base),previous:hash(previous),audit:hash(log)};
  if(identity.manifest!==audit.summary.manifest)throw Error('BASE_CHANGED');
  const dir=path.join(out,'recheck-color');
  if(mode==='compare'){
    const jobs=await compare(root,index,audit);
    await mkdir(dir);
    await writeFile(path.join(dir,'comparison.json'),JSON.stringify({...identity,jobs})+'\n',{flag:'wx'});
    console.log(jobs.length);
    return;
  }
  if(mode==='build')return build(dir,index,previous,audit,identity);
  throw Error('INVALID_MODE');
}

module.exports={classify,residual};
if(require.main===module)main(...process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1;});
