'use strict';
// 인증이나 외부 쓰기 없이 전용 Job, 예약, 업로드 목록을 생성한다.
const fs=require('node:fs/promises');
const path=require('node:path');
const {digest}=require('../../functions/services/artworkObjects');
const {endpoint}=require('../../transition/api/crawler/artwork-trigger.cjs');
const account=name=>name+'@ygo-synapse.iam.gserviceaccount.com';
const bucket='ygo-synapse-transition-artworks',project='xeipznzgzvmybnsxavin';
const hash=/^[a-f0-9]{64}$/;

async function prepare({release,previous,index,imageDigest,secretVersion}){
  if(!hash.test(imageDigest)||!/^[1-9]\d*$/.test(secretVersion))throw Error('INVALID_JOB_VERSION');
  const files=[];
  async function input(filename){
    const bytes=await fs.readFile(filename),sha256=digest(bytes);
    files.push({file:filename,object:'private/intake/config/'+sha256+'.json',sha256});
    return {sha256,data:JSON.parse(bytes)};
  }
  const base=await input(path.join(release,'manifest.json'));
  const source=await input(path.join(release,'source-map.json'));
  const hd=await input(index);
  if(!hd.data.files||hd.data.version!==1||!source.data.sources||source.data.schemaVersion!==1)throw Error('INVALID_INTAKE_INPUT');
  const before=JSON.parse(await fs.readFile(path.join(previous,'manifest.json')));
  if(base.data.schemaVersion!==1 || before.schemaVersion!==1 || !Object.keys(before.index).length ||
      Object.keys(before.index).some(key=>!Object.hasOwn(base.data.index,key)))throw Error('INCOMPLETE_RELEASE');
  for(const [id,row] of Object.entries(source.data.sources)){
    if(row.active && String(base.data.index[row.key]?.sourceId)!==id)throw Error('UNMAPPED_ACTIVE_SOURCE');
  }
  const slim={};
  for(const [key,asset] of Object.entries(base.data.index)){
    const {sourceId,sha256,overframe,object}=asset;
    const cid=key.split(':')[0];
    if(!hash.test(sha256)||!(/^[1-9]\d*$/.test(cid))||object!=='private/illustrations/v2/'+cid+'/'+sha256+'.webp'||
      (sourceId!=null&&source.data.sources[sourceId]?.key!==key))throw Error('INVALID_RELEASE_ENTRY');
    slim[key]={sha256,overframe,sourceId};
    if(before.index[key]?.sha256===sha256)continue;
    const file=path.join(release,object);
    if(digest(await fs.readFile(file))!==sha256)throw Error('INVALID_WEBP');
    files.push({file,object,sha256});
  }
  const bytes=Buffer.from(JSON.stringify({schemaVersion:1,imageSpec:{mimeType:'image/webp',longestSide:512},index:slim})+'\n');
  const manifestHash=digest(bytes),object='system/illustrations/v2/'+manifestHash+'.json';
  const file=path.join(release,object);
  if(digest(await fs.readFile(file))!==manifestHash)throw Error('MISSING_SERVING_MANIFEST');
  files.push({file,object,sha256:manifestHash});
  const env=Object.entries({TRANSITION_ARTWORK_BUCKET:bucket,SUPABASE_PROJECT_REF:project,ARTWORK_BASE_HASH:base.sha256,
    ARTWORK_SOURCE_HASH:source.sha256,ARTWORK_HD_INDEX_HASH:hd.sha256}).map(([name,value])=>({name,value}));
  env.push({name:'ARTWORK_CATALOG_DATABASE_URL',valueFrom:{secretKeyRef:{name:'ARTWORK_CATALOG_DATABASE_URL',key:secretVersion}}});
  const job={apiVersion:'run.googleapis.com/v1',kind:'Job',metadata:{name:'ygo-artwork-intake'},spec:{template:{spec:{
    taskCount:1,parallelism:1,template:{spec:{serviceAccountName:account('synapse-artwork-job'),timeoutSeconds:'5100',maxRetries:0,
      containers:[{image:'asia-northeast3-docker.pkg.dev/ygo-synapse/supabase-transition/artwork-intake@sha256:'+imageDigest,
        resources:{limits:{cpu:'2',memory:'4Gi'}},env}]}}}}}};
  const scheduler={name:'projects/ygo-synapse/locations/asia-northeast3/jobs/ygo-artwork-intake',
    schedule:'0 */6 * * *',timeZone:'Asia/Seoul',httpTarget:{uri:endpoint,httpMethod:'POST',headers:{'Content-Type':'application/json'},
      body:Buffer.from('{}').toString('base64'),oauthToken:{serviceAccountEmail:account('synapse-artwork-scheduler')}}};
  return {job,scheduler,bucket,files,artwork:{manifestHash,reviewEnabled:true},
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
module.exports={prepare};
