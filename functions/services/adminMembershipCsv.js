'use strict';

const { createMembershipCsvService } = require('./membershipCsvService');
const { createManagedSupabaseYoutubeRoster } = require('./supabaseYoutubeRoster');
const { randomBytes } = require('node:crypto');

function createAdminSupabaseMembershipCsv({ config, auth, now, createPublisher=createManagedSupabaseYoutubeRoster }) {
  async function use(work) {
    const publisher=createPublisher(config,auth);
    try {
      await publisher.ready?.();
      return await work(publisher);
    } finally { await publisher.close(); }
  }
  const csv = store => createMembershipCsvService({store,now});
  async function resultWithClaims(publisher,result) {
    let pending=true;
    try { pending=Boolean(await publisher.syncClaims({limit:8,budgetMs:5000})); }
    catch (_) { /* 발행 영수증을 유지하고 결과 확인에서 다시 시도한다. */ }
    return {...result,claimsPending:pending};
  }
  const service = {
    summary:()=>use(publisher=>csv(publisher.store).summary()),
    preview:body=>use(publisher=>csv(publisher.store).preview(body)),
    apply(body,uid,authorize){
      return use(async publisher=>{
        const store={...publisher.store,
          commit:(id,revision,result)=>publisher.store.commit(id,revision,result,authorize),
        };
        if(typeof authorize!=='function')throw Error('ADMIN_MEMBERSHIP_AUTH_REQUIRED');
        return resultWithClaims(publisher,await csv(store).apply(body,uid));
      });
    },
    status:(body,uid)=>use(async publisher=>{
      const status=await csv(publisher.store).status(body,uid);
      return status.status==='completed'
        ? {...status,result:await resultWithClaims(publisher,status.result)} : status;
    }),
  };
  service.applyLatest=async(body,uid,authorize)=>{
    const preview=await service.preview(body);
    return service.apply({...body,...preview,operationId:body.operationId || randomBytes(16).toString('hex')},uid,authorize);
  };
  return service;
}

function createSupabaseLegacyCsvHandler({ config, auth, verifyAdmin, audit, createCsv=createAdminSupabaseMembershipCsv }) {
  return async(req,res)=>{
    if(req.method!=='POST')return res.status(405).json({success:false});
    const access=await verifyAdmin(req,res);
    if(!access)return;
    const authorize=async()=>{
      const bearer=/^Bearer (\S+)$/.exec(req.headers?.authorization || '')?.[1];
      let role, uid;
      try {
        ({uid}=await auth.verifyIdToken(bearer,true));
        const user=await auth.getUser(uid);
        role=!user.disabled && require('./adminSessionIdentity').roleOf(user);
      }catch (_) { /* 권한 확정 실패 */ }
      if(uid!==access.uid || role!==access.role)throw Object.assign(Error('관리자 권한을 다시 확인해 주세요.'),
        {code:'MEMBERSHIP_CSV_FORBIDDEN',status:401});
    };
    const service=createCsv({config,auth});
    const result=await audit({uid:access.uid,role:access.role,action:'membership.replace'},
      ()=>service.applyLatest(req.body,access.uid,authorize));
    return res.json({success:true,...result});
  };
}
module.exports = { createAdminSupabaseMembershipCsv, createSupabaseLegacyCsvHandler };
