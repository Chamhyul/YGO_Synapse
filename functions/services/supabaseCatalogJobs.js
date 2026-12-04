'use strict';
const project='ygo-synapse',region='asia-northeast3';
const prefix=`projects/${project}/locations/${region}/jobs/`;
const jobNames=new Set(['ygo-supabase-crawler','ygo-supabase-auto-full','ygo-supabase-auto-quick','ygo-supabase-maintenance']);
const failure=code=>Object.assign(Error(code),{code,status:503});
function createCatalogJobs({request,now=Date.now,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}) {
  async function run(job,args,{wait=false}={}){
    if(!jobNames.has(job)||!Array.isArray(args)||args.some(v=>typeof v!=='string'||v.length>120))throw failure('CATALOG_JOB_INVALID');
    const operation=await request('POST',prefix+job+':run',{overrides:{containerOverrides:[{args}]}});
    if(!operation?.name?.startsWith(`projects/${project}/locations/${region}/operations/`))throw failure('CATALOG_JOB_INVALID_RESPONSE');
    if(!wait)return {success:true,status:'queued',operation:operation.name};
    const deadline=now()+45000;let result=operation;
    while(!result.done){
      if(now()>=deadline)throw failure('CATALOG_CRAWL_PENDING');
      await sleep(1000);result=await request('GET',operation.name);
    }
    if(result.error)throw failure('CATALOG_CRAWL_FAILED');
    if(!result.response?.name?.startsWith(prefix+job+'/executions/'))throw failure('CATALOG_JOB_INVALID_RESPONSE');
    const execution=result.response.completionTime?result.response:await request('GET',result.response.name);
    if(!execution.completionTime||execution.failedCount||execution.cancelledCount||execution.succeededCount!==1)throw failure('CATALOG_CRAWL_FAILED');
    return {success:true,status:'completed',execution:execution.name};
  }
  const pending=new Map();
  function crawlCard(cid){
    if(!/^[1-9]\d{0,8}$/.test(String(cid)))return Promise.reject(failure('INVALID_CID'));
    const key=String(cid);
    if(pending.has(key))return pending.get(key);
    const work=run('ygo-supabase-crawler',['crawler/run.cjs',key],{wait:true});
    pending.set(key,work);work.then(()=>pending.delete(key),()=>pending.delete(key));return work;
  }
  return {run,crawlCard};
}
let current;
function getCatalogJobs(env=process.env){
  if(!env.K_SERVICE||!env.K_REVISION||env.GCLOUD_PROJECT!==project||env.GOOGLE_APPLICATION_CREDENTIALS
      ||Object.entries(env).some(([k,v])=>k.includes('EMULATOR')&&v))throw failure('CATALOG_JOB_CONFIG_INVALID');
  if(!current){
    const {GoogleAuth}=require('google-auth-library');const auth=new GoogleAuth({scopes:['https://www.googleapis.com/auth/cloud-platform']});
    current=createCatalogJobs({async request(method,name,body){
      const client=await auth.getClient();
      const {data}=await client.request({url:'https://run.googleapis.com/v2/'+name,method,
        ...(body?{data:body}:{}),timeout:15000});
      return data;
    }});
  }
  return current;
}
module.exports={createCatalogJobs,getCatalogJobs};
