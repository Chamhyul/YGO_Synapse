'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getDiscordMembershipWithCode, DISCORD_REDIRECTS } = require('../integrations/discordMembership');
const { createMembershipProviders } = require('../services/supabaseMembershipProviders');
const { createMembershipVerification } = require('../services/supabaseMembershipVerification');

const memberId='123456789012345678',role='1462257396020809800';

function providerFixture({scope='identify guilds.members.read',missing=false,failAt=null}={}){
 const urls=[];const fetchImpl=async(url,options)=>{urls.push(url);assert.equal(options.redirect,'error');
 if(failAt===urls.length)throw Error('PRIVATE');
 if(url.endsWith('/oauth2/token')){assert.ok(options.body.includes('client_secret=private-secret'));return{ok:true,json:async()=>({access_token:'temporary-token',scope,token_type:'Bearer'})};}
 assert.equal(options.headers.Authorization,'Bearer temporary-token');assert.ok(!url.includes('/members/'));
 return missing&&url.endsWith('/member')?{ok:false,status:404,json:async()=>({code:10004})}:{ok:true,json:async()=>url.endsWith('/@me')?{id:memberId}:{roles:[role]}};};
 return{urls,run:()=>getDiscordMembershipWithCode({code:'c',redirectUri:'http://localhost:5005/',clientId:'app',clientSecret:'private-secret',guildId:'guild'},fetchImpl)};
}
test('Discord는 허용 주소만 사용하고 사용자 동의 범위와 제공자 요청을 보존한다', async () => {
  const f = providerFixture();
  const result = await f.run();
  assert.deepEqual(result, { discordId: memberId, roles: [role] });
  assert.ok(!JSON.stringify(result).includes('token'));
  assert.equal(f.urls[2], 'https://discord.com/api/v10/users/@me/guilds/guild/member');

  const local = 'http://localhost:5005/';
  const production = 'https://ygo-synapse.web.app/';
  const providers = createMembershipProviders({
    database: {},
    discord: { clientId: memberId, guildId: role, clientSecret: 'private-secret', redirectUri: local },
  });
  let nonceWrites = 0;
  const verification = createMembershipVerification({
    providers,
    database: {
      async writeMembershipNonce() { nonceWrites++; return { rowCount: 1 }; },
    },
  });
  const primary = 'https://ygosynapse.com/';
  for (const redirectUri of [local, production, primary]) {
    const started = await verification.start('synthetic', 'discord', {}, { redirectUri });
    const authorize = new URL(started.authorizationUrl);
    assert.equal(authorize.origin, 'https://discord.com');
    assert.equal(authorize.searchParams.get('redirect_uri'), redirectUri);
    assert.equal(authorize.searchParams.get('scope'), 'identify guilds.members.read');
    assert.equal(authorize.searchParams.get('state'), started.verificationId);
  }
  for (const redirectUri of [
    'https://ygosynapse.com.evil.invalid/', 'https://www.ygosynapse.com/', 'http://ygosynapse.com/',
    'https://ygosynapse.com/admin', 'https://ygosynapse.com/?next=x', 'http://127.0.0.1:5005/', 'http://localhost:5006/', 'https://evil.invalid/', 'http://localhost:5005/admin',
  ]) {
    await assert.rejects(verification.start('synthetic', 'discord', {}, { redirectUri }),
      { message: 'DISCORD_REDIRECT_INVALID', status: 400 });
  }
  assert.equal(nonceWrites, 3);
  assert.deepEqual(DISCORD_REDIRECTS, new Set([local, production, primary]));
});
test('동의 범위 누락과 외부 오류를 거부하고 비회원404는 빈 역할로 반환한다',async()=>{await assert.rejects(providerFixture({scope:'identify'}).run(),e=>e.code==='DISCORD_SCOPE_REQUIRED');for(const failAt of [1,2,3])await assert.rejects(providerFixture({failAt}).run(),e=>!e.message.includes('PRIVATE'));assert.deepEqual((await providerFixture({missing:true}).run()).roles,[]);});

test('기존 저장 방식도 Discord 인증을 시작한 주소만 기록한다',()=>{
  const {validateVerificationState}=require('../services/user-storage/membershipStore');
  const value={nonceHash:'a'.repeat(64),startedAt:1,expiresAt:300001,localOnly:false};
  for(const redirectUri of DISCORD_REDIRECTS)assert.equal(validateVerificationState({...value,redirectUri},'discord',false).redirectUri,redirectUri);
  assert.throws(()=>validateVerificationState({...value,redirectUri:'https://ygosynapse.com/unexpected'},'discord',false));
});
