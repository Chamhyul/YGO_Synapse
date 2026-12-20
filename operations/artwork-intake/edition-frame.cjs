'use strict';

const fs=require('node:fs/promises');
const {compareOverframe}=require('../wifi-preview/match-overframes.cjs');
const {root,base,json,save,bytes,low,anchor}=require('./edition-measure.cjs');

async function run(){
  const {index}=await json(base+'/manifest.json');
  const rows=new Map(),out={};
  for(const [key,r] of Object.entries(index)){
    const cid=key.split(':')[0];
    if(!rows.has(cid))rows.set(cid,[]);
    rows.get(cid).push([key,r]);
  }
  for(const file of await fs.readdir('/out/regional/sources')){
    const cid=file.split('.')[0];
    const items=rows.get(cid);
    for(const c of (await json('/out/regional/sources/'+file)).candidates){
      if(c.width!==813||c.height!==1185)continue;
      const raw=await bytes('/out/regional/'+c.object,c.sha256);
      const group=items.filter(([k,r])=>anchor(k)&&r.overframe);
      for(const [key,r] of group){
        const values={};
        for(const [k,x] of items){
          if(!low(x)||values[x.sha256])continue;
          const b=await bytes('/release/'+x.object,x.sha256);
          const old=await bytes('/release/'+r.object,r.sha256);
          const [crop,full]=await compareOverframe(raw,[b,old]);
          const [direct]=await compareOverframe(old,[b]);
          values[x.sha256]={crop,full,direct};
        }
        out[key]={original:c.sha256,values};
      }
    }
  }
  await save(root+'/frame.json',out);
  console.log(Object.keys(out).length);
}
run().catch(e=>{console.error(e);process.exitCode=1;});
