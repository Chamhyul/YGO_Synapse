'use strict';
const endpoint='https://run.googleapis.com/v2/projects/ygo-synapse/locations/asia-northeast3/jobs/ygo-artwork-intake:run';

async function triggerArtwork(result,env=process.env,invoke=runJob) {
  if(env.ARTWORK_AFTER_CRAWL!=='1'||!env.CLOUD_RUN_EXECUTION||env.AUTO_PLAN_ONLY==='true'||
      !['complete','yielded'].includes(result.status)||!result.stored)return false;
  // 이미 저장된 공식 카드 수집 결과는 유지하고 다음 독립 예약에서 재시도한다.
  try{
    await invoke(endpoint);
    return true;
  }catch{
    console.warn(JSON.stringify({stage:'artwork-trigger',code:'ARTWORK_JOB_NOT_STARTED'}));
    return false;
  }
}
async function runJob(url) {
  const {GoogleAuth}=require('google-auth-library');
  const auth=new GoogleAuth({scopes:['https://www.googleapis.com/auth/cloud-platform']});
  const client=await auth.getClient();
  await client.request({url,method:'POST',data:{},timeout:10000,retry:false});
}
module.exports={endpoint,triggerArtwork};
