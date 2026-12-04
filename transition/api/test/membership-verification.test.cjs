'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { Pool } = require('pg');
const { configuration } = require('../config.cjs');
const { createAuthentication } = require('../auth.cjs');
const { createDatabase } = require('../db.cjs');
const { createServer } = require('../server.cjs');
const { accountView } = require('../account.cjs');
const expected=(provider,status,level_name,provider_account_id)=>accountView({customClaims:{}},{provider,status,level_name,provider_account_id},{demo:true});

test('인증된 UID의 제공자 검증만 한 번 저장하고 이전·만료·회수된 요청을 차단한다', async () => {
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname,'database-test');
  assert.equal(url.pathname,'/demo_synapse_transition_test');
  const admin = new Pool({connectionString:url.href});
  const config = configuration();
  const authentication = createAuthentication(config);
  const queued = [];
  let waitForDispatch;
  authentication.enqueueMembershipClaims = async uid => {
    const {rows:[row]}=await admin.query(`select phase from app.membership_verifications
      join app.membership_claims_pending using(user_id) where user_id=$1`,[uid]);
    assert.equal(row?.phase,'completed');
    queued.push(uid);
    await waitForDispatch;
  };
  let timestamp = 1000000;
  let verificationCalls = 0;
  let waitForProvider, providerStarted, revokeToken, disabledUid;
  let accountReads = 0, customClaims = {}, duringAccountRead;
  const verify = authentication.verify;
  authentication.verify = header => header === revokeToken
    ? Promise.reject(Object.assign(Error('UNAUTHORIZED'),{status:401})) : verify(header);
  authentication.verifyAppCheck = async token => {
    if(token!=='synthetic-app-check')throw Object.assign(Error('APPCHECK_INVALID'),{status:401});
  };
  authentication.currentAccount = async uid => {
    accountReads++;
    if (uid === disabledUid) throw Object.assign(Error('UNAUTHORIZED'),{status:401});
    await duringAccountRead?.(uid);
    return {uid,customClaims};
  };
  const providers = {
    discord: {
      authorizationUrl: nonce => 'https://discord.com/oauth2/authorize?state='+nonce,
      async verify(proof) {
        verificationCalls++;
        assert.equal(proof,'synthetic-discord-code');
        await providerStarted?.();
        if(waitForProvider)await waitForProvider;
        return {accountId:'123456789012345678',status:'active',levelName:'합성 Discord 회원'};
      },
    },
    youtube: {
      async verify(proof) {
        verificationCalls++;
        assert.equal(proof,'synthetic-youtube-token');
        return {accountId:'UC'+'A'.repeat(22),status:'none'};
      },
    },
  };
  let writer, app;
  try {
    await admin.query(`
      do $$ begin
        if not exists (select from pg_roles where rolname='synapse_membership_test') then
          create role synapse_membership_test login password 'local_test_only' in role synapse_membership_writer;
        end if;
      end $$`);
    url.username='synapse_membership_test';
    writer=createDatabase(url.href,2,undefined,{prepareMembership:true});
    app=createServer({config,authentication,membershipWriter:{database:writer,providers,now:()=>timestamp}});
    await app.database.ready();
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
    const base='http://127.0.0.1:'+app.server.address().port+'/api/v2/';
    function send(path, session, body, appCheck='synthetic-app-check', accept='application/json'){
      return fetch(base+path,{method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(5000),headers:{
        ...(session?{Authorization:'Bearer '+session.token}:{}),
        'Content-Type':'application/json','X-Firebase-AppCheck':appCheck,Accept:accept,
      },body:body===undefined?undefined:JSON.stringify(body)});
    }
    async function request(...args){
      const response=await send(...args);
      return {status:response.status,body:await response.json()};
    }
    const a=(await request('demo/session',null,{})).body;
    const b=(await request('demo/session',null,{})).body;
    const status=async session=>(await request('membership',session)).body.membership;
    const discordStart='membership/discord/start', discordVerify='membership/discord/verify';
    const youtubeStart='membership/youtube/start', youtubeVerify='membership/youtube/verify';
    const discordProof=verificationId=>({verificationId,code:'synthetic-discord-code'});
    assert.equal((await request(discordStart,b,{prepare:true})).status,400);
    assert.equal((await request(youtubeStart,b,{prepare:true})).status,400);
    assert.equal((await request(discordStart,null,{})).status,401);
    assert.equal((await request(discordStart,a,{},'wrong')).status,401);
    assert.equal((await request(discordStart,authentication.createDemoSession(),{})).status,403);
    assert.equal((await request(discordStart,a,{uid:b.profile.userId})).status,400);
    assert.equal((await request(discordStart,a,{redirectUri:'https://example.invalid/'})).status,400);
    const started=await request(discordStart,a,{redirectUri:'https://ygo-synapse.web.app/'});
    assert.equal(started.status,200);
    const {verificationId,authorizationUrl}=started.body;
    assert.equal(new URL(authorizationUrl).searchParams.get('state'),verificationId);
    const {rows:[attempt]}=await admin.query('select nonce_hash,phase from app.membership_verifications where user_id=$1',[a.profile.userId]);
    assert.deepEqual(attempt,{nonce_hash:createHash('sha256').update(verificationId).digest('hex'),phase:'pending'});
    assert.equal((await admin.query('select redirect_uri from app.membership_verifications where user_id=$1',[a.profile.userId])).rows[0].redirect_uri,'https://ygo-synapse.web.app/');
    assert.equal((await request(youtubeStart,a,{})).status,429);
    assert.equal((await request(discordVerify,b,discordProof(verificationId))).status,403);
    assert.equal((await request(discordVerify,a,{...discordProof(verificationId),status:'active'})).status,400);
    assert.equal(verificationCalls,0);

    const replay=await Promise.all([request(discordVerify,a,discordProof(verificationId)),request(discordVerify,a,discordProof(verificationId))]);
    assert.deepEqual(replay.map(result=>result.status).sort(),[200,403]);
    const active=expected('discord','active','합성 Discord 회원','123456789012345678');
    assert.deepEqual(replay.find(result=>result.status===200).body,{success:true,uid:a.profile.userId,...active});
    assert.deepEqual(await status(a),active.membership);
    assert.equal((await status(b)).status,'unknown');
    assert.equal(verificationCalls,1);
    await assert.rejects(app.database.withUser(a.profile.userId,client=>client.query('select provider_account_id from app.user_memberships')),{code:'42501'});
    await assert.rejects(app.database.withUser(a.profile.userId,client=>client.query('select nonce_hash from app.membership_verifications')),{code:'42501'});
    await assert.rejects(writer.withUser(a.profile.userId,client=>client.query('select quantity from app.inventory_items')),{code:'42501'});
    assert.equal(await writer.withUser(b.profile.userId,async client=>(await client.query('select user_id from app.user_memberships')).rowCount),0);

    timestamp+=3000;
    const older=(await request(discordStart,a,{})).body;
    let resumeProvider;
    waitForProvider=new Promise(resolve=>{resumeProvider=resolve;});
    const inProvider=new Promise(resolve=>{providerStarted=resolve;});
    const pending=request(discordVerify,a,discordProof(older.verificationId));
    await inProvider;
    let newer;
    try {
      timestamp+=3000;
      newer=await request(youtubeStart,a,{});
      assert.equal(newer.status,200);
      const cleared=await request(youtubeVerify,a,{verificationId:newer.body.verificationId,accessToken:'synthetic-youtube-token'});
      assert.deepEqual(cleared.body,{success:true,uid:a.profile.userId,...expected('youtube','none',null,'UC'+'A'.repeat(22))});
    } finally {resumeProvider(); await pending;}
    assert.equal((await pending).status,403);
    assert.deepEqual(await status(a),expected('youtube','none',null,'UC'+'A'.repeat(22)).membership);

    timestamp+=3000;
    const expiring=(await request(discordStart,a,{})).body;
    timestamp+=300000;
    assert.equal((await request(discordVerify,a,discordProof(expiring.verificationId))).status,403);
    const revoked=(await request(discordStart,a,{})).body;
    providerStarted=()=>{revokeToken='Bearer '+a.token;};
    assert.equal((await request(discordVerify,a,discordProof(revoked.verificationId))).status,401);
    revokeToken=undefined;
    assert.equal((await status(a)).status,'none');
    assert.equal(verificationCalls,4);

    timestamp+=3000;
    const disabled=(await request(discordStart,a,{})).body;
    providerStarted=()=>{disabledUid=a.profile.userId;};
    assert.equal((await request(discordVerify,a,discordProof(disabled.verificationId))).status,401);
    disabledUid=undefined;
    assert.equal((await status(a)).status,'none');

    const profileOnly=authentication.createDemoSession();
    await admin.query('insert into app.user_subjects(user_id) values($1)',[profileOnly.uid]);
    await admin.query('insert into app.user_profiles(user_id,registration_completed) values($1,true)',[profileOnly.uid]);
    const unregistered=await request(discordStart,profileOnly,{});
    assert.equal(unregistered.status,200);
    providerStarted=undefined;
    duringAccountRead=uid=>admin.query('delete from app.user_profiles where user_id=$1',[uid]);
    const noRegistration=await request(discordVerify,profileOnly,discordProof(unregistered.body.verificationId));
    duringAccountRead=undefined;
    assert.equal(noRegistration.status,403);
    assert.equal(noRegistration.body.code,'REGISTRATION_REQUIRED');
    assert.equal((await admin.query('select 1 from app.user_memberships where user_id=$1',[profileOnly.uid])).rowCount,0);

    timestamp+=3000;
    const promoted=(await request(discordStart,a,{})).body;
    providerStarted=()=>{customClaims={role:'admin'};};
    accountReads=0;
    const response=await request(discordVerify,a,discordProof(promoted.verificationId));
    assert.equal(accountReads,1);
    assert.equal(response.status,200);
    const current=await request('membership',a);
    assert.deepEqual(response.body,{...current.body,uid:a.profile.userId});
    assert.equal(response.body.accountRole,'admin');
    assert.equal(response.body.sourceMembership.status,'active');
    assert.equal('provider_account_id' in response.body.sourceMembership,false);
    assert.deepEqual(queued,Array(3).fill(a.profile.userId));

    await admin.query(`create function app.reject_membership_test_commit() returns trigger language plpgsql as $$
      begin raise exception 'synthetic commit failure'; end; $$;
      create constraint trigger reject_membership_test_commit after update on app.user_memberships
      deferrable initially deferred for each row execute function app.reject_membership_test_commit()`);
    try {
      timestamp+=3000;
      const reject=(await request(youtubeStart,a,{})).body;
      const response=await send(youtubeVerify,a,{verificationId:reject.verificationId,accessToken:'synthetic-youtube-token'},
        'synthetic-app-check','application/x-ndjson');
      assert.equal(response.status,503);
      assert.match(response.headers.get('content-type'),/^application\/json/);
      assert.deepEqual(queued,Array(3).fill(a.profile.userId));
      assert.equal((await request('membership',a)).body.sourceMembership.type,'discord');
    } finally {
      await admin.query('drop trigger reject_membership_test_commit on app.user_memberships; drop function app.reject_membership_test_commit()');
    }
    const startedB=await request(discordStart,b,{});
    assert.equal(startedB.status,200);
    let releaseDispatch;
    waitForDispatch=new Promise(resolve=>{releaseDispatch=resolve;});
    const stream=await send(discordVerify,b,discordProof(startedB.body.verificationId),
      'synthetic-app-check','application/x-ndjson');
    assert.match(stream.headers.get('content-type'),/^application\/x-ndjson/);
    const reader=stream.body.getReader(), decoder=new TextDecoder();
    let first;
    try {
      first=JSON.parse(decoder.decode((await reader.read()).value).trim());
      assert.equal(first.type,'result');
      assert.equal(first.result.uid,b.profile.userId);
      assert.equal((await admin.query('select phase from app.membership_verifications where user_id=$1',[b.profile.userId])).rows[0].phase,'completed');
    } finally {
      releaseDispatch();
    }
    const recorded=JSON.parse(decoder.decode((await reader.read()).value).trim());
    assert.deepEqual(recorded,{v:1,type:'recorded',success:true,result:first.result});
    assert.equal((await reader.read()).done,true);
    assert.equal((await request(discordVerify,b,discordProof(startedB.body.verificationId))).status,403);
  } finally {
    if(app)await app.close();
    if(writer)await writer.close();
    await admin.end();
  }
});
