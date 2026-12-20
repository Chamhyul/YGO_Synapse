'use strict';

// 비공개 작업 폴더에만 기록한다. 운영 인증이나 사용자 데이터는 읽지 않는다.
const {mkdir,writeFile,readFile}=require('node:fs/promises');
const {client,providers,sha256}=require('./sources.cjs');
const {referenceUrls}=require('./match.cjs');
const {officialImage}=require('./official.cjs');
const {gray}=require('./shape.cjs');
const request=client(),pages=new Map(),directory='/work';
const {held}=require('/audit.json');
const stages=['regional-review','ambiguous','reference-conflict','no-reference','protected'];
const keys=stages.flatMap(s=>held[s]);
if(keys.some(k=>!/^\d+:[a-z]{2}:\d+$/.test(k)))throw Error('INVALID_KEY');
async function workers(list,n,fn){
  let done=0;
  await Promise.all(Array.from({length:n},async()=>{
    while(list.length){
      await fn(list.shift());
      if(++done%250===0)console.log(done);
    }
  }));
  console.log('done',done);
}
async function reference(key,anchor=false){
  const file=directory+(anchor?'/anchors/':'/prints/')+key;
  const [cid,locale,ciid]=key.split(':'),job={cid,locale,ciid,key};
  const attempts=[];
  for(const entry of [...referenceUrls(job).filter(e=>!anchor||e.watermark),{provider:'konami',watermark:true}]){
    try{
      const bytes=entry.provider?await officialImage(job,{request,pages}):await request(entry.url);
      await gray(bytes,true);
      await writeFile(file+'.img',bytes,{flag:'wx'});
      await writeFile(file+'.json',JSON.stringify({key,provider:entry.provider||'ygoresources',
        watermark:entry.watermark,sha256:sha256(bytes),attempts}),{flag:'wx'});
      return;
    }catch(e){
      if(e.code)throw e;
      attempts.push(/^[A-Z_0-9]+$/.test(e.message)?e.message:'INVALID_RESPONSE');
    }
  }
  await writeFile(file+'.json',JSON.stringify({key,attempts}),{flag:'wx'});
}
async function main(){
  if(process.argv[2]==='edition-anchors'){
    await mkdir(directory+'/anchors');
    return workers(keys,4,k=>reference(k,true));
  }
  if(process.argv[2]==='prints'){
    await mkdir(directory+'/prints');
    return workers([...keys].sort((a,b)=>a.split(':')[0]-b.split(':')[0]),8,reference);
  }
  if(process.argv[2]==='anchors'){
    const ids=new Set(keys.map(k=>k.split(':')[0]));
    const {index}=require('/index.json');
    const anchors=Object.keys(index).filter(k=>ids.has(k.split(':')[0])&&
      /:(ja|en):/.test(k)&&!index[k].overframe&&index[k].inputWidth>=512);
    await mkdir(directory+'/anchors');
    return workers(anchors,4,k=>reference(k,true));
  }
  if(process.argv[2]!=='originals')throw Error('MODE');
  const {files,revision}=JSON.parse(await readFile('/hd.json'));
  const byCid=new Map();
  for(const [id,{oid,cid}] of Object.entries(files)){
    if(!byCid.has(cid))byCid.set(cid,[]);
    byCid.get(cid).push({id,oid});
  }
  await mkdir(directory+'/sources');
  const hd=providers({directory,request,hd:{revision,byCid}});
  const md=providers({directory,request,hd:{revision,byCid:new Map()}});
  const ids=[...new Set([...held['no-reference'],...held.protected].map(k=>k.split(':')[0]))];
  await workers(ids,3,async cid=>{
    const result=await hd(cid);
    if(result.candidates.length&&result.candidates.every(c=>c.provider==='hd-arts')&&!result.errors.length){
      const extra=await md(cid);
      result.candidates.push(...extra.candidates);
      result.errors.push(...extra.errors);
    }
    await writeFile(directory+'/sources/'+cid+'.json',JSON.stringify(result),{flag:'wx'});
  });
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
