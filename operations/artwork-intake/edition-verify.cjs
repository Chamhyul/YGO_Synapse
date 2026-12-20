'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const sharp=require('sharp');
const {root,base,anchor,low,json,bytes,save}=require('./edition-measure.cjs');
const {hash}=require('./consolidate.cjs');
const {loadArtworkAssets}=require('../artwork-delivery.cjs');
const {comparePrints}=require('./regions.cjs');
const {gray}=require('./shape.cjs');

async function verify(){
  const dir=root+'/'+process.argv[2],sub='system/illustrations/v2/';
  const names=await fs.readdir(dir+'/'+sub);assert.equal(names.length,1);
  const config={artworkManifestObject:sub+names[0]};
  const deployed=await loadArtworkAssets(config,p=>fs.readFile(dir+'/'+p));
  const raw=await fs.readFile(base+'/manifest.json'),old=JSON.parse(raw).index;
  const index=(await json(dir+'/manifest.json')).index,families=await json(dir+'/families.json');
  const {parent,proof,decisions}=await json(dir+'/audit.json');
  assert.equal(hash(raw),parent);
  for(const data of [index,deployed,families])assert.deepEqual(Object.keys(data).sort(),Object.keys(old).sort());
  const add=(await json(dir+'/additional-objects.json')).objects;
  const counts={},objects=new Map(),groups=new Map(),lowBefore=new Set(),lowAfter=new Set(),history=[];
  function inc(k){counts[k]=(counts[k]||0)+1;}
  const catalog=new Map((await fs.readFile(root+'/catalog.ndjson','utf8')).trim().split('\n').map(s=>{
    const row=JSON.parse(s);return [row.slice(0,3).join(':'),String(row[3])];
  }));
  for(const [k,r] of Object.entries(index)){
    const v=families[k],before=old[k],d=decisions[k],cid=k.split(':')[0];
    assert.equal(catalog.get(k)??null,r.sourceId,k);
    assert.deepEqual(deployed[k],{sha256:r.sha256,overframe:before.overframe,sourceId:before.sourceId});
    assert.equal(r.sourceId,before.sourceId);assert.equal(r.overframe,before.overframe);
    assert.equal(r.overframe,v.overframe);
    assert.equal(index[v.ref].sha256,r.sha256,k);
    assert.equal(v.sha256,r.sha256);
    assert(anchor(v.ref)&&v.ref.startsWith(cid+':'));
    assert(['ja','en','common'].includes(v.family));
    if(v.family!=='common')assert.equal(v.ref.split(':')[1],v.family);
    if(!anchor(k))inc(v.family);
    inc(v.status);
    if(low(before)){lowBefore.add(before.sha256);inc('lowBefore');assert(d);}
    if(low(r)){lowAfter.add(r.sha256);inc('lowAfter');assert(low(before));}
    if(d){
      assert.equal(d.h,r.sha256);assert.equal(d.from,before.sha256);
      assert.equal(v.status,d.why.length?'provisional':'verified');
    }else assert.deepEqual(r,before);
    if(r.sha256!==before.sha256){
      assert(d);inc('changed');
      history.push([k,before.sha256,r.sha256,d.method,v.status]);
    }
    objects.set(r.object,r);
    const group=[cid,k.split(':')[1],r.overframe,r.sha256].join('/');
    if(!groups.has(group))groups.set(group,[]);
    groups.get(group).push(k);
  }
  const metrics=new Map();
  for(const folder of ['measurements','supplemental-metrics','additional-metrics','overlap-metrics']){
    for(const name of await fs.readdir(root+'/'+folder))metrics.set(name.slice(0,-5),root+'/'+folder+'/'+name);
  }
  for(const [cid,digest] of Object.entries(proof))await bytes(metrics.get(cid),digest);
  const collisions=[];
  for(const keys of groups.values()){
    if(new Set(keys.map(k=>old[k].sha256)).size<2)continue;
    const {result}=await json(metrics.get(keys[0].split(':')[0]));
    const prints=[];
    for(const k of keys){
      const {ref,sha}=result[k],f='/out/'+ref+'/'+k;
      prints.push({info:await json(f+'.json'),card:await gray(await bytes(f+'.img',sha),true)});
    }
    for(let i=1;i<keys.length;i++){
      const pair=comparePrints(prints[0],prints[i]);
      collisions.push({keys,pair,scores:keys.map(k=>result[k].scores[index[k].sha256].s)});
    }
  }
  console.log('collisions',collisions.length,collisions.filter(x=>x.pair.kind!=='duplicate'&&x.pair.kind!=='strong'));
  assert.equal(index['22703:cn:2'].sha256,index['22703:en:2'].sha256);
  assert.notEqual(index['22703:cn:2'].sha256,index['22703:en:1'].sha256);
  assert.equal(index['13727:ko:1'].sha256,index['13727:en:1'].sha256);
  assert.notEqual(index['13727:ko:1'].sha256,index['13727:ja:1'].sha256);
  for(const name of Object.keys(add))assert(objects.has(name));
  const q=[...objects];
  async function worker(){
    while(q.length){
      const [o,r]=q.pop(),b=await bytes((add[o]?dir:'/release')+'/'+o,r.sha256);
      const img=sharp(b,{failOn:'warning'}),meta=await img.metadata();
      assert.equal(meta.format,'webp');assert.equal(meta.width,r.width);assert.equal(meta.height,r.height);
      if(add[o]){assert.equal(add[o].bytes,b.length);await img.stats();}
    }
  }
  await Promise.all(Array.from({length:6},worker));
  const stats={...counts,fileCount:objects.size,lowFilesBefore:lowBefore.size,lowFilesAfter:lowAfter.size,added:Object.keys(add).length,
    keys:Object.keys(index).length,manifest:names[0],unassigned:0,collisions};
  await save(dir+'/verification.json',stats);
  await save(dir+'/changes.json',history);
  console.log(counts,objects.size,lowAfter.size);
}
verify().catch(e=>{console.error(e);process.exitCode=1;});
