'use strict';
// 인증이나 외부 쓰기 없이 전용 Job, 예약, 업로드 목록을 생성한다.
const fs=require('node:fs/promises');
const path=require('node:path');
const {digest}=require('../../functions/services/artworkObjects');
const {endpoint}=require('../../transition/api/crawler/artwork-trigger.cjs');
const {servingManifest}=require('../../transition/prepare-artwork-manifest.cjs');
const {artworkObjectPath}=require('../../transition/api/artwork-delivery.cjs');
const account=name=>name+'@ygo-synapse.iam.gserviceaccount.com';
const bucket='ygo-synapse-transition-artworks',project='xeipznzgzvmybnsxavin';
const hash=/^[a-f0-9]{64}$/;

const displayKey=row=>[row.cid,row.locale,row.displayCiid??row.officialCiid].join(':');
const validNumber=n=>/^-?[1-9]\d{0,9}$/.test(n)&&Number(n)>=-2147483648&&Number(n)<=2147483647;

// 기존 공식 번호와 검수 이력은 소스 ID로 보존하고 변경된 표시 번호로 서빙한다.
function verifyBindings(assets,sources,before,retired){
  const keys=new Set(), mapped=new Set();
  for(const [id,row] of Object.entries(sources)){
    const key=displayKey(row);
    if(!/^[1-9]\d{0,17}$/.test(id)||!validNumber(row.cid)||!validNumber(row.officialCiid)||
        !validNumber(row.displayCiid??row.officialCiid)||!/^(ko|ja|en|ae|cn|de|es|fr|it|pt)$/.test(row.locale)||
        row.key!==[row.cid,row.locale,row.officialCiid].join(':')||
        keys.has(row.key)||typeof row.active!=='boolean')throw Error('INVALID_SOURCE_IDENTITY');
    keys.add(row.key);
    if(!row.active)continue;
    if(String(assets[key]?.sourceId)!==id)throw Error('UNMAPPED_ACTIVE_SOURCE');
    mapped.add(key);
  }
  for(const [key,asset] of Object.entries(assets)){
    if(asset.sourceId!=null&&(!sources[asset.sourceId]||displayKey(sources[asset.sourceId])!==key))
      throw Error('INVALID_RELEASE_ENTRY');
    if(asset.sourceId==null&&asset.printKey)throw Error('UNBOUND_SPECIAL_SOURCE');
  }
  if(!mapped.size)throw Error('INCOMPLETE_RELEASE');
  const missing=new Set();
  for(const [key,asset] of Object.entries(before)){
    if(asset.sourceId!=null){
      const row=sources[asset.sourceId];
      if(!row||![row.key,displayKey(row)].includes(key)||String(assets[displayKey(row)]?.sourceId)!==String(asset.sourceId))
        throw Error('PREVIOUS_SOURCE_LOST');
    }else if(!assets[key]){
      // 과거에 소스가 없었던 로컬 키도 검토한 원래 해시가 있어야 명시적으로 제외한다.
      if(retired[key]!==asset.sha256)throw Error('INCOMPLETE_RELEASE');
      missing.add(key);
    }
  }
  if(Object.keys(retired).some(key=>!missing.has(key)))throw Error('INVALID_RETIRED_KEY');
}

async function prepareArtifacts({release,previous,index}){
  const files=[];
  async function input(filename){
    const bytes=await fs.readFile(filename),sha256=digest(bytes);
    files.push({file:filename,object:'private/intake/config/'+sha256+'.json',sha256});
    return {sha256,data:JSON.parse(bytes),bytes};
  }
  const base=await input(path.join(release,'manifest.json'));
  const source=await input(path.join(release,'source-map.json'));
  const hd=await input(index);
  if(!hd.data.files||hd.data.version!==1||!source.data.sources||source.data.schemaVersion!==1)throw Error('INVALID_INTAKE_INPUT');
  const {index:before}=await servingManifest(await fs.readFile(path.join(previous,'manifest.json')));
  const {index:assets,hash:manifestHash,object:manifestObject}=await servingManifest(base.bytes);
  const retired=JSON.parse(await fs.readFile(path.join(release,'retired-keys.json'),'utf8').catch(error=>{
    if(error.code!=='ENOENT')throw error;
    return '{}';
  }));
  verifyBindings(assets,source.data.sources,before,retired);
  const paths=new Set();
  for(const [key,asset] of Object.entries(before)){
    paths.add(asset.object||artworkObjectPath(key.split(':')[0],asset.sha256));
  }
  for(const [key,asset] of Object.entries(assets)){
    const {sha256}=asset;
    const object=asset.object||artworkObjectPath(key.split(':')[0],sha256);
    const original=base.data.index[key]??base.data.specialIndex?.[key];
    if(original.object!==object)throw Error('INVALID_RELEASE_ENTRY');
    if(paths.has(object))continue;
    const file=path.join(release,object);
    if(digest(await fs.readFile(file))!==sha256)throw Error('INVALID_WEBP');
    files.push({file,object,sha256});
    paths.add(object);
  }
  const file=path.join(release,manifestObject);
  if(digest(await fs.readFile(file))!==manifestHash)throw Error('MISSING_SERVING_MANIFEST');
  files.push({file,object:manifestObject,sha256:manifestHash});
  return {bucket,files,artwork:{manifestHash,reviewEnabled:true},inputs:{
    ARTWORK_BASE_HASH:base.sha256,ARTWORK_SOURCE_HASH:source.sha256,ARTWORK_HD_INDEX_HASH:hd.sha256}};
}

async function prepare({release,previous,index,imageDigest,secretVersion}){
  if(!hash.test(imageDigest)||!/^[1-9]\d*$/.test(secretVersion))throw Error('INVALID_JOB_VERSION');
  const {files,artwork,inputs}=await prepareArtifacts({release,previous,index});
  const env=Object.entries({TRANSITION_ARTWORK_BUCKET:bucket,SUPABASE_PROJECT_REF:project,...inputs})
    .map(([name,value])=>({name,value}));
  env.push({name:'ARTWORK_CATALOG_DATABASE_URL',valueFrom:{secretKeyRef:{name:'ARTWORK_CATALOG_DATABASE_URL',key:secretVersion}}});
  const job={apiVersion:'run.googleapis.com/v1',kind:'Job',metadata:{name:'ygo-artwork-intake'},spec:{template:{spec:{
    taskCount:1,parallelism:1,template:{spec:{serviceAccountName:account('synapse-artwork-job'),timeoutSeconds:'5100',maxRetries:0,
      containers:[{image:'asia-northeast3-docker.pkg.dev/ygo-synapse/supabase-transition/artwork-intake@sha256:'+imageDigest,
        resources:{limits:{cpu:'2',memory:'4Gi'}},env}]}}}}}};
  const scheduler={name:'projects/ygo-synapse/locations/asia-northeast3/jobs/ygo-artwork-intake',
    schedule:'0 */6 * * *',timeZone:'Asia/Seoul',httpTarget:{uri:endpoint,httpMethod:'POST',headers:{'Content-Type':'application/json'},
      body:Buffer.from('{}').toString('base64'),oauthToken:{serviceAccountEmail:account('synapse-artwork-scheduler')}}};
  return {job,scheduler,bucket,files,artwork,
    admin:{ARTWORK_REVIEW_ENABLED:'1',TRANSITION_ARTWORK_BUCKET:bucket,SUPABASE_PROJECT_REF:project},
    crawler:{ARTWORK_AFTER_CRAWL:'1'}};
}
if(require.main===module){
  const [release,previous,index,imageDigest,secretVersion,output]=process.argv.slice(2);
  if(!output)throw Error('사용법: prepare-cloud.cjs RELEASE PREVIOUS HD_INDEX IMAGE_SHA256 SECRET_VERSION OUTPUT');
  prepare({release,previous,index,imageDigest,secretVersion}).then(async result=>{
    await fs.mkdir(output,{recursive:true,mode:0o700});
    const {job,scheduler,...plan}=result;
    for(const [name,data] of Object.entries({job,scheduler,plan}))await fs.writeFile(path.join(output,name+'.json'),
      JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
    console.log(JSON.stringify({objects:plan.files.length,manifest:plan.artwork.manifestHash}));
  }).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={prepare,prepareArtifacts};
