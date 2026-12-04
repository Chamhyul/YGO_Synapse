'use strict';

const { createMembershipVerification, membershipRegistered } = require('./supabaseMembershipVerification');
const { prepareFirebaseAccountCheck } = require('./requestAccount');
const { resolveAccountRole, resolveEffectiveMembership } = require('./membershipPolicy');
const { DISCORD_REDIRECTS } = require('../integrations/discordMembership');
const deny = (status, code) => Object.assign(Error(code),{status,code});

function createSupabaseMembershipHttp({database, providers, auth, verifyAppCheck, setCors, enqueueClaims}) {
  const verification=createMembershipVerification({database,providers,enqueueClaims});
  function idToken(req) {
    const token=/^Bearer (\S+)$/.exec(req.headers?.authorization || '')?.[1];
    if(!token || token.length>8192)throw deny(401,'AUTH_INVALID');
    return token;
  }
  async function account(req) {
    try {
      const decoded=await auth.verifyIdToken(idToken(req),true);
      const user=await auth.getUser(decoded.uid);
      if(user.disabled)throw Error();
      return user;
    } catch (_) { throw deny(401,'AUTH_INVALID'); }
  }
  async function prepareAccount(req,uid) {
    let recheck;
    try { recheck=await prepareFirebaseAccountCheck(auth,idToken(req),uid); }
    catch (_) { throw deny(401,'AUTH_INVALID'); }
    return async()=>{
      try { return await recheck(); }
      catch (_) { throw deny(401,'AUTH_INVALID'); }
    };
  }
  return (provider, action)=>async(req,res)=>{
    setCors(res,req);
    res.set('Cache-Control','no-store');
    if(req.method==='OPTIONS')return res.status(204).send('');
    if(req.method!=='POST')return res.status(405).json({success:false});
    if(!await verifyAppCheck(req,res))return;
    try {
      const user=await account(req), uid=user.uid;
      const input=req.body ?? {};
      if(typeof input!=='object' || Array.isArray(input))throw deny(400,'INVALID_COMMAND');
      const {membershipPrepare,authenticationResultStream,localOnly,...body}=input;
      if(localOnly!==undefined && typeof localOnly!=='boolean')throw deny(400,'INVALID_COMMAND');
      if(localOnly === true)throw deny(403,'MEMBERSHIP_LOCAL_WRITE_DISABLED');
      if(!await database.withUser(uid,membershipRegistered))throw deny(403,'REGISTRATION_REQUIRED');
      if(membershipPrepare===true)return res.json({success:true});
      if(action==='start'){
        const {redirectUri,...command}=body;
        if(provider==='discord' && !DISCORD_REDIRECTS.has(redirectUri))throw deny(400,'DISCORD_REDIRECT_INVALID');
        return res.json({success:true,uid,...await verification.start(uid,provider,command,{redirectUri})});
      }
      const {account:latest,sourceMembership,claimsPending,membershipClaims}=await verification.verify(uid,provider,body,
        ()=>prepareAccount(req,uid),{includeSource:true});
      const membership=resolveEffectiveMembership(resolveAccountRole(latest.customClaims),sourceMembership);
      return res.json({success:true,uid,membership,sourceMembership,isMemberActive:membership.status==='active',claimsPending,membershipClaims});
    } catch(error) {
      const status=[400,401,403,409,429,503].includes(error.status)?error.status:503;
      const safeCode=error.code || error.message;
      const code=status===503 || !/^[A-Z][A-Z0-9_]+$/.test(safeCode || '') ? 'MEMBERSHIP_PROVIDER_UNAVAILABLE' : safeCode;
      return res.status(status).json({success:false,code,message:'멤버십 인증 결과를 확인해 주세요.'});
    }
  };
}

function managedMembershipHandler({provider, action, auth, verifyAppCheck, setCors, discord, env=process.env}) {
  let handler;
  return async(req,res)=>{
    try {
      const config=require('../config/membershipDriveSync').resolveSupabaseVerificationConfig(env);
      if(!config)throw Error();
      if(!handler){
        const {Pool}=require('pg');
        const {createMembershipProviders}=require('./supabaseMembershipProviders');
        const {createMembershipClaimsEnqueue}=require('./supabaseMembershipClaimsDispatch');
        const enqueueClaims=createMembershipClaimsEnqueue(()=>require('firebase-admin/functions')
          .getFunctions(require('../config/firebase').admin.app()),{
          projectId:env.GCLOUD_PROJECT,env,
        });
        const pool=new Pool({connectionString:config.databaseUrl,max:2,connectionTimeoutMillis:5000,statement_timeout:8000});
        pool.on('error',()=>{});
        const database={pool,async withUser(uid,work){
          const client=await pool.connect();
          try {
            await client.query('begin');
            await client.query("select set_config('synapse.uid',$1,true)",[uid]);
            const value=await work(client);
            await client.query('commit');
            return value;
          }catch(error){await client.query('rollback').catch(()=>{});throw error;}
          finally{client.release();}
        }};
        handler=createSupabaseMembershipHttp({database,providers:createMembershipProviders({database,discord:discord?.()}),
          auth:auth(),verifyAppCheck,setCors,enqueueClaims})(provider,action);
      }
      return await handler(req,res);
    } catch (_) {
      setCors(res,req);
      return res.status(503).set('Cache-Control','no-store').json({success:false,code:'MEMBERSHIP_PROVIDER_UNAVAILABLE'});
    }
  };
}

module.exports={createSupabaseMembershipHttp,managedMembershipHandler};
