'use strict';
const fs=require('node:fs/promises');
const {root,base,json,save,bytes,low}=require('./edition-measure.cjs');
const {sameArtwork}=require('./regions.cjs');
const {sameSourceDrawing}=require('./regional-check.cjs');

async function run(){
  const {index}=await json(base+'/manifest.json'),extra=(await json(base+'/additional-objects.json')).objects;
  const metrics={};
  for(const folder of ['measurements','supplemental-metrics','additional-metrics']){
    for(const f of await fs.readdir(root+'/'+folder))metrics[f]=root+'/'+folder+'/'+f;
  }
  const get=r=>bytes((extra[r.object]?base:'/release')+'/'+r.object,r.sha256);
  const out=[];
  for(const f of Object.values(metrics)){
    const {refs,result}=await json(f);
    for(const ja of refs.filter(k=>k.includes(':ja:')))for(const en of refs.filter(k=>k.includes(':en:'))){
      const a=index[ja],b=index[en],p=result[ja].peers[en];
      if(low(a)||low(b)||a.sha256===b.sha256||a.overframe!==b.overframe||a.width!==b.width||a.height!==b.height)continue;
      if(!p||!(p.kind==='duplicate'||p.score>=.99&&p.peak<=13&&p.min>=.8))continue;
      const x=await get(a),y=await get(b);
      const same=await sameArtwork(x,y),corrected=await sameSourceDrawing(x,y);
      out.push({ja,en,same,corrected,print:p});
    }
  }
  await save(root+'/common.json',out);
  console.log(out.length,out.filter(v=>v.same||v.corrected).length);
}
run().catch(e=>{console.error(e);process.exitCode=1;});
