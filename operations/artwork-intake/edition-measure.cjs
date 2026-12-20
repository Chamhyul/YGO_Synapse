'use strict';
const fs=require('node:fs/promises');
const sharp=require('sharp');
const {gray,score}=require('./shape.cjs');
const {comparePrints}=require('./regions.cjs');
const {hash,align}=require('./consolidate.cjs');
const {residual}=require('./recheck.cjs');
const root='/out/editions',base='/out/regional/release-2';
const folder=process.argv.includes('overlap')?'overlap-metrics':process.argv.includes('additional')?'additional-metrics':process.argv.includes('supplement')?'supplemental-metrics':'measurements';
const special=new Set(['15031','12441','4989']);
const overlaps=new Set();
const anchor=k=>/:(ja|en):/.test(k);
const low=r=>Math.max(r.inputWidth,r.inputHeight)<512;
const json=async f=>JSON.parse(await fs.readFile(f));
const save=(f,v)=>fs.writeFile(f,JSON.stringify(v)+'\n',{flag:'wx'});
const object=(cid,h)=>'private/illustrations/v2/'+cid+'/'+h+'.webp';
async function bytes(f,h){
  const b=await fs.readFile(f);
  if(hash(b)!==h)throw Error('HASH '+f);
  return b;
}
async function optional(f){
  try{return await json(f);}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
async function loadPrint(k,paired=false){
  for(const dir of paired?['editions/paired/anchors']:['editions/overlap/prints','editions/special/prints','editions/supplement/prints','editions/prints','editions/anchors','editions/extra/anchors','regional/anchors','regional/prints']){
    const file='/out/'+dir+'/'+k;
    const info=await optional(file+'.json');
    if(!info?.sha256)continue;
    if(info.key!==k)throw Error(k);
    const b=await bytes(file+'.img',info.sha256);
    return {info,dir,card:await gray(b,true),rgb:await sharp(b).flatten().toColourspace('srgb').resize(256,372,{fit:'fill'}).raw().toBuffer()};
  }
}
function distance(a,b){
  const m=comparePrints(a,b);
  let peak=0,sum=0,at=[];
  for(let y=76;y<256;y+=10)for(let x=38;x<218;x+=10){
    let delta=0;
    for(let i=y;i<y+10;i++)for(let j=x*3;j<(x+10)*3;j++){
      const p=i*768+j;
      delta+=Math.abs(a.rgb[p]-b.rgb[p]);
    }
    if(delta>peak){peak=delta;at=[x,y];}
    sum+=delta;
  }
  return {...m,mean:+(sum/97200).toFixed(3),peak:+(peak/300).toFixed(3),at};
}
async function convert(cid,c){
  if(!/^(originals|alternates|more\/alternates)\/[\da-f-]+\.(jpg|webp|png)$/.test(c.object))throw Error(cid);
  const b=await bytes((c.provider==='ygoprodeck'?root:'/out/regional')+'/'+c.object,c.sha256);
  const out=await sharp(b).rotate().resize(512,512,{fit:'inside',withoutEnlargement:true}).webp({quality:92}).toBuffer();
  const sha256=hash(out),{width,height}=await sharp(out).metadata();
  const row={sha256,object:object(cid,sha256),width,height,inputWidth:c.width,inputHeight:c.height,inputSha256:c.sha256,
    sourceImageId:c.id,provider:c.provider,sourceUrl:c.url,overframe:c.width===813&&c.height===1185};
  if(c.oid)row.sourceObjectId=c.oid;
  return {row,data:out};
}
async function sample(b){
  return sharp(b).flatten().toColourspace('srgb').resize(96,96,{fit:'fill'}).blur(.65).raw().toBuffer();
}
async function measure(cid,rows,targets,add){
  const prints={},paired={},assets=new Map(),sources={},extra={},result={};
  const refs=Object.keys(rows).filter(anchor);
  const keys=[...new Set([...refs,...targets,...Object.keys(rows).filter(k=>rows[k].overframe||special.has(cid)||overlaps.has(k))])];
  for(const k of keys){
    const p=await loadPrint(k);
    if(!p&&!process.argv.includes('final'))return false;
    if(p)prints[k]=p;
    if(anchor(k)&&low(rows[k]))paired[k]=await loadPrint(k,true);
    const r=rows[k],h=r.sha256;
    if(r.object!==object(cid,h))throw Error(k);
    if(!assets.has(h))assets.set(h,{row:r,data:await bytes((add[r.object]?base:'/release')+'/'+r.object,h)});
    (sources[h]??=[]).push(k);
  }
  const source=await optional('/out/regional/sources/'+cid+'.json');
  const other=await optional(root+'/alternates/'+cid+'.json');
  const more=await optional(root+'/more/alternates/'+cid+'.json');
  for(const c of [...(source?.candidates||[]),...(other?.images||[]),...(more?.images||[]).map(v=>({...v,object:'more/'+v.object}))]){
    if(Math.min(c.width,c.height)<512||c.height===1024||[...assets.values()].some(x=>x.row.inputSha256===c.sha256))continue;
    const x=await convert(cid,c),h=x.row.sha256;
    if(assets.has(h))continue;
    assets.set(h,x);extra[h]=c;
  }
  for(const x of assets.values()){
    let b=x.data;
    if(x.row.width/x.row.height>.77&&x.row.width/x.row.height<.80)
      b=await sharp(b).extract({left:0,top:0,width:x.row.width,height:Math.round(x.row.width*216/290)}).png().toBuffer();
    x.art=await gray(b);x.raw=await sample(b);
  }
  const comparisons={};
  for(const [h,x] of assets){
    if(!low(x.row))continue;
    comparisons[h]={};
    for(const [id,y] of assets){
      if(id===h||x.art.shape!==y.art.shape)continue;
      const m=align(x.raw,y.raw),z=residual(x.raw,y.raw,m.params);
      comparisons[h][id]={corr:m.corr,edge:z.edge,tint:z.tint,peak:z.peak,mean:z.mean,offset:m.params};
    }
  }
  for(const k of keys){
    const p=prints[k],peers={},scores={};
    if(p){
      for(const ref of refs)if(prints[ref]&&ref!==k){
        const left=paired[k]||p,right=paired[ref]||prints[ref];
        peers[ref]=distance(left,right);
      }
      for(const [h,x] of assets){
        const {corr,edge,score:s,lower,local,tiles,box,shape,extension}=score(p.card,x.art,p.info.watermark);
        scores[h]={corr,edge,s,lower,local,min:Math.min(...tiles.filter(x=>x!=null)),box,shape,extension};
      }
    }
    result[k]={paired:paired[k]?.info.sha256,ref:p?.dir,sha:p?.info.sha256,peers,scores};
  }
  await save(root+'/'+folder+'/'+cid+'.json',{cid,targets,refs,sources,extra,comparisons,result});
  return true;
}
async function main(){
  const {index}=await json(base+'/manifest.json'),add=(await json(base+'/additional-objects.json')).objects;
  for(const k of (await json(root+'/overlap.json')).held['regional-review'])overlaps.add(k);
  const ids=folder==='overlap-metrics'?new Set([...overlaps].map(k=>k.split(':')[0])):folder==='additional-metrics'?new Set([...special,...await json(root+'/more.json')]):folder==='supplemental-metrics'?new Set((await json(root+'/supplement.json')).held['regional-review'].map(k=>k.split(':')[0])):null;
  const cards=new Map();
  for(const [k,r] of Object.entries(index)){
    const cid=k.split(':')[0];
    if(!cards.has(cid))cards.set(cid,{});
    cards.get(cid)[k]=r;
  }
  await fs.mkdir(root+'/'+folder,{recursive:true});
  const done=new Set(await fs.readdir(root+'/'+folder)),queue=[];
  for(const [cid,rows] of cards){
    if(done.has(cid+'.json')||ids&&!ids.has(cid))continue;
    const hashes=new Set(Object.keys(rows).filter(anchor).map(k=>rows[k].sha256));
    const targets=Object.keys(rows).filter(k=>low(rows[k])||!hashes.has(rows[k].sha256));
    if(targets.length)queue.push([cid,rows,targets]);
  }
  let count=0;
  async function worker(){
    while(queue.length){
      const args=queue.pop();
      if(await measure(...args,add)&&++count%200===0)console.log(count);
    }
  }
  await Promise.all(Array.from({length:4},worker));
  console.log({count,previous:done.size});
}
module.exports={root,base,anchor,low,json,save,bytes,object,convert};
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
