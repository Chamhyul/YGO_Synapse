'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const project='ygo-synapse',region='asia-northeast3';
function changes(expected,actual){
 const byName=new Map(actual.map(v=>[v.name,v]));const result=[];
 for(const [target,keys] of Object.entries(expected)){
  const name=`projects/${project}/locations/${region}/functions/${target}`,fn=byName.get(name);
  if(!fn || fn.state!=='ACTIVE' || (fn.labels?.['firebase-functions-codebase']||'default')!=='default')throw Error('FUNCTION_STATE_INVALID_'+target);
  const env=fn.serviceConfig.environmentVariables || {};
  if(env.CARD_CATALOG_BACKEND!=='supabase'||env.USER_CUTOVER_WRITE_GATE!=='required'
      ||Object.keys(env).some(k=>k.startsWith('USER_PROFILE_WRITER_')||['USER_DATABASE_URL','USER_STORAGE_BACKEND','USER_STORAGE_MODE','USER_STORAGE_TARGET'].includes(k)))throw Error('FUNCTION_ENVIRONMENT_INVALID_'+target);
  const existing=fn.serviceConfig.secretEnvironmentVariables || [];
  if(JSON.stringify(existing.map(s=>s.key).sort())!==JSON.stringify([...keys].sort()))result.push({name,keys,existing});
 }
 return result;
}
async function main(args=process.argv.slice(2)){
 if(args.length>1||args.length===1&&args[0]!=='--apply')throw Error('INVALID_ARGUMENT');
 for(const key of ['CARD_CATALOG_BACKEND','CARD_API_ACCESS_BACKEND','ADMIN_SESSION_BACKEND','MEMBERSHIP_DRIVE_ROSTER_BACKEND'])if(process.env[key]!=='supabase')throw Error('SUPABASE_DISCOVERY_ENVIRONMENT_REQUIRED');
 if(process.env.USER_CUTOVER_WRITE_GATE!=='required')throw Error('CUTOVER_GATE_REQUIRED');
 const root=path.resolve(__dirname,'..'),functions=path.join(root,'functions');
 const stack=await require(path.join(functions,'node_modules/firebase-functions/lib/runtime/loader.js')).loadStack(functions);
 const expected=Object.fromEntries(Object.entries(stack.endpoints).map(([name,value])=>[name,(value.secretEnvironmentVariables||[]).map(s=>s.key).sort()]));
 if(Object.keys(expected).length!==55)throw Error('UNEXPECTED_FUNCTION_SCOPE');
 const token=execFileSync('gcloud',['auth','print-access-token'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 async function request(url,{method='GET',body}={}){
  const response=await fetch(url,{method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw Error('GOOGLE_API_'+response.status);return response.json();
 }
 const list=()=>request(`https://cloudfunctions.googleapis.com/v2/projects/${project}/locations/${region}/functions?pageSize=1000`);
 const listBefore=await list();if(listBefore.nextPageToken)throw Error('FUNCTION_SCOPE_TRUNCATED');
 const differences=changes(expected,listBefore.functions||[]);
 if(differences.length&&!args.includes('--apply'))throw Error('FUNCTION_SECRET_REFERENCES_DIFFER');
 for(const change of differences){
  const secrets=[];
  for(const key of change.keys){
   let reference=change.existing.find(s=>s.key===key);
   if(!reference){
    const version=await request(`https://secretmanager.googleapis.com/v1/projects/${project}/secrets/${key}/versions/latest`);
    if(version.state!=='ENABLED')throw Error('SECRET_VERSION_DISABLED');
    reference={key,secret:key,projectId:project,version:version.name.split('/').at(-1)};
   }
   secrets.push(reference);
  }
  const op=await request(`https://cloudfunctions.googleapis.com/v2/${change.name}?updateMask=serviceConfig.secretEnvironmentVariables,serviceConfig.allTrafficOnLatestRevision`,{method:'PATCH',body:{name:change.name,serviceConfig:{secretEnvironmentVariables:secrets,allTrafficOnLatestRevision:true}}});
  let complete=false;
  for(let i=0;i<150;i++){
   const result=await request('https://cloudfunctions.googleapis.com/v2/'+op.name);
   if(result.done){if(result.error)throw Error('FUNCTION_CONFIGURATION_FAILED');complete=true;break;}
   await new Promise(resolve=>setTimeout(resolve,2000));
  }
  if(!complete)throw Error('FUNCTION_CONFIGURATION_PENDING');
 }
 const after=await list();if(after.nextPageToken||changes(expected,after.functions||[]).length)throw Error('FUNCTION_CONFIGURATION_NOT_VERIFIED');
 console.log(JSON.stringify({verified:true,functions:Object.keys(expected).length,repaired:differences.length}));
}
if(require.main===module)main().catch(()=>{console.error('Supabase 함수의 환경·시크릿 적용 대조에 실패했습니다. Hosting 배포를 중단합니다.');process.exitCode=1;});
module.exports={changes,main};
