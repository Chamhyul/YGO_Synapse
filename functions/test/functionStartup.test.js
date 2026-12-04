'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fixture = require('./functionExports.fixture.json');

const authenticationTargets = {
  adminPages: 'routes/admin/pages.js',
  adminBackend: 'routes/admin/pages.js',
  startYoutubeMembershipVerification: 'routes/youtubeMembership.js',
  verifyYoutubeMembership: 'routes/youtubeMembership.js',
  startDiscordMembershipVerification: 'routes/discordMembership.js',
  verifyDiscordMembership: 'routes/discordMembership.js',
  getUserData: 'routes/user.js',
};

// 인증 없는 실제 HTTP 거부와 SDK endpoint 메타정보를 전체 로딩 경로와 대조한다.
function authenticationProbe(target, extraEnv = {}) {
  const script = `
    const functions = require('./index'), target = process.env.FUNCTION_TARGET;
    const ownRoute = ${JSON.stringify(authenticationTargets)}[target];
    const routes = ['routes/cardCatalog.js', 'routes/inventory.js', 'routes/deck.js',
      'schedules/autoCrawler.js', 'tasks/membershipClaims.js',
      ...Object.values(${JSON.stringify(authenticationTargets)})].filter(route => route !== ownRoute);
    const unrelated = Object.keys(require.cache).filter(p => routes.some(route => p.endsWith('/' + route)));
    const endpoint = functions[target]?.__endpoint;
    (async () => {
      const app = require('express')(); app.use(require('express').json()); app.use(functions[target]);
      const server = app.listen(0, '127.0.0.1');
      await new Promise(resolve => server.on('listening', resolve));
      try {
        const url = 'http://127.0.0.1:' + server.address().port;
        const options = await fetch(url, { method: 'OPTIONS' });
        const denied = await fetch(url, { method: 'POST', headers: {'content-type':'application/json'}, body:'{}' });
        console.log(JSON.stringify({names:Object.keys(functions).sort(), endpoint, unrelated,
          options:options.status, denied:denied.status, body:await denied.text()}));
      } finally { server.closeAllConnections(); server.close(); }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const output = execFileSync(process.execPath, ['-e', script], {
    cwd: path.resolve(__dirname, '..'), timeout: 20000, encoding: 'utf8',
    env: { PATH: process.env.PATH, NODE_ENV: 'test', GCLOUD_PROJECT: 'demo-startup',
      FUNCTION_TARGET: target, ...extraEnv },
  });
  return JSON.parse(output.trim().split('\n').at(-1));
}

test('전환 설정은 관리형 직접 HTTP 진입점과 배포 Secret을 함께 차단한다', () => {
  for (const [target,settings,needsSecret] of [
    ['getUserData',{},false],
    ['adminBackend',{ADMIN_SESSION_BACKEND:'supabase',MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase'},true],
    ['uploadMembershipCsv',{MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase'},true],
  ]) {
    const probe = authenticationProbe(target,{K_SERVICE:'synthetic',K_REVISION:'test',USER_CUTOVER_WRITE_GATE:'required',...settings});
    assert.equal(probe.options,503);
    assert.equal(probe.denied,503);
    assert.equal(JSON.parse(probe.body).code,'CUTOVER_WRITE_UNAVAILABLE');
    assert.equal(Boolean(probe.endpoint.secretEnvironmentVariables?.some(item=>item.key==='USER_CUTOVER_GATE_SUPABASE_URL')),needsSecret);
  }
});

test('같은 핸들러를 공유하는 함수에는 전환 시크릿을 한 번만 등록한다', () => {
  const { registerCutoverGuards } = require('../services/cutoverWriteGate');
  const handler = Object.assign(() => {}, { __endpoint: { secretEnvironmentVariables: [] } });
  const routes = { getCardMetadata: handler, getCardFullMetaByCid: handler };
  registerCutoverGuards(routes, { env: { USER_CUTOVER_WRITE_GATE: 'required' } });
  for (const route of Object.values(routes)) {
    assert.deepEqual(route.__endpoint.secretEnvironmentVariables, [{ key: 'USER_CUTOVER_GATE_SUPABASE_URL' }]);
  }
});
test('Supabase 운영 설정의 전체 SDK 진입점은 폐기 DB 없이 기동하고 DB 접근을 거부한다', () => {
  const output = execFileSync(process.execPath, ['-e', `
    const functions=require('./index'),config=require('./config/firebase');
    let code;try{config.db.collection('synthetic');}catch(error){code=error.code;}
    console.log(JSON.stringify({names:Object.keys(functions).sort(),code}));
  `], {cwd:path.resolve(__dirname,'..'),timeout:20000,encoding:'utf8',env:{PATH:process.env.PATH,
    NODE_ENV:'test',GCLOUD_PROJECT:'demo-startup',K_SERVICE:'synthetic',K_REVISION:'synthetic-1',
    CARD_CATALOG_BACKEND:'supabase',CARD_API_ACCESS_BACKEND:'supabase',ADMIN_SESSION_BACKEND:'supabase',
    MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase',USER_CUTOVER_WRITE_GATE:'required'}});
  const result=JSON.parse(output.trim().split('\n').at(-1));
  assert.deepEqual(result.names,fixture);assert.equal(result.code,'LEGACY_DATABASE_RETIRED');
});

test('멤버십 갱신 작업은 운영 검증 계정만 호출할 수 있고 전환 게이트를 거친다', () => {
  const output = execFileSync(process.execPath, ['-e', `
    const functions = require('./index');
    const task = functions.processMembershipClaimsTask;
    task.run({data:{uid:'synthetic-uid'}}).then(() => { process.exitCode = 1; }, error => {
      console.log(JSON.stringify({names:Object.keys(functions),endpoint:task.__endpoint,code:error.code}));
    });
  `], {cwd:path.resolve(__dirname,'..'),timeout:20000,encoding:'utf8',env:{PATH:process.env.PATH,
    NODE_ENV:'test',GCLOUD_PROJECT:'ygo-synapse',FUNCTION_TARGET:'processMembershipClaimsTask',
    K_SERVICE:'synthetic',K_REVISION:'synthetic',CARD_CATALOG_BACKEND:'supabase',
    MEMBERSHIP_DRIVE_ROSTER_BACKEND:'supabase',USER_CUTOVER_WRITE_GATE:'required'}});
  const { names, endpoint, code } = JSON.parse(output.trim().split('\n').at(-1));
  assert.deepEqual(names,['processMembershipClaimsTask']);
  assert.equal(code,'CUTOVER_WRITE_UNAVAILABLE');
  assert.equal(endpoint.serviceAccountEmail,'user-storage-writer@ygo-synapse.iam.gserviceaccount.com');
  assert.deepEqual(endpoint.taskQueueTrigger.invoker,[
    'synapse-transition-prod@ygo-synapse.iam.gserviceaccount.com',
    '271248187848-compute@developer.gserviceaccount.com',
  ]);
  assert.equal(endpoint.taskQueueTrigger.retryConfig.maxAttempts,1);
  assert.deepEqual(endpoint.secretEnvironmentVariables.map(secret=>secret.key).sort(),[
    'MEMBERSHIP_DRIVE_SUPABASE_URL','USER_CUTOVER_GATE_SUPABASE_URL',
  ]);
});

test('운영 함수 탐색은 dotenv를 적용하기 전에도 멤버십 작업의 전환 게이트 시크릿을 선언한다', () => {
  const output = execFileSync(process.execPath, ['-e', `
    const { processMembershipClaimsTask } = require('./tasks/supabaseMembershipClaims');
    console.log(JSON.stringify(processMembershipClaimsTask.__endpoint.secretEnvironmentVariables.map(secret => secret.key).sort()));
  `], {cwd:path.resolve(__dirname,'..'),timeout:20000,encoding:'utf8',env:{PATH:process.env.PATH,
    NODE_ENV:'test',GCLOUD_PROJECT:'ygo-synapse'}});
  assert.deepEqual(JSON.parse(output.trim()),[
    'MEMBERSHIP_DRIVE_SUPABASE_URL','USER_CUTOVER_GATE_SUPABASE_URL',
  ]);
});

for (const target of Object.keys(authenticationTargets)) {
  test(`${target} 관리형 기동은 자체 라우트만 로드하고 인증 거부·배포 옵션을 유지한다`, () => {
    const full = authenticationProbe(target);
    const scoped = authenticationProbe(target, { K_SERVICE: 'synthetic-authentication', K_REVISION: 'synthetic' });
    assert.deepEqual(full.names, fixture);
    assert.deepEqual(scoped.names, [target]);
    assert.deepEqual(scoped.unrelated, []);
    assert.deepEqual(scoped.endpoint, full.endpoint);
    assert.equal(scoped.options, full.options);
    assert(scoped.denied >= 400);
    assert.equal(scoped.denied, full.denied);
    assert.equal(scoped.body, full.body);
  });
}

test('인증 함수의 에뮬레이터·불완전 관리형 환경은 전체 export를 유지한다', () => {
  for (const extra of [{ K_SERVICE: 'synthetic' }, { K_REVISION: 'synthetic' },
    { K_SERVICE: 'synthetic', K_REVISION: 'synthetic', FUNCTIONS_EMULATOR: 'true' },
    { K_SERVICE: 'synthetic', K_REVISION: 'synthetic', FIREBASE_EMULATOR_HUB: '127.0.0.1:4400' }]) {
    assert.deepEqual(authenticationProbe('startDiscordMembershipVerification', extra).names, fixture);
  }
});

test('선택 대상의 프로토타입 속성은 모듈 경로로 사용하지 않는다', () => {
  const output = execFileSync(process.execPath, ['-e',
    "console.log(JSON.stringify(Object.keys(require('./index')).sort()))"], {
    cwd: path.resolve(__dirname, '..'), timeout: 20000, encoding: 'utf8',
    env: { PATH: process.env.PATH, NODE_ENV: 'test', GCLOUD_PROJECT: 'demo-startup',
      FUNCTION_TARGET: 'constructor', K_SERVICE: 'synthetic', K_REVISION: 'synthetic' },
  });
  assert.deepEqual(JSON.parse(output.trim().split('\n').at(-1)), fixture);
});

// 실제 SDK와 별도 프로세스를 사용한다. 자격증명·운영 설정을 전달하지 않으며
// OPTIONS/미인증 요청만 로컬 소켓으로 실행한다.
function probe(env) {
  const script = `
    const http = require('node:http');
    const functions = require('./index');
    const target = process.env.FUNCTION_TARGET || 'addCards';
    const fn = functions[target];
    (async () => {
      const app = require('express')();
      app.use(require('express').json()); app.use(fn);
      const server = http.createServer(app);
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const url = 'http://127.0.0.1:' + server.address().port;
        const options = await fetch(url, { method: 'OPTIONS' });
        const denied = await fetch(url, { method: 'POST', headers: {'content-type':'application/json'}, body:'{}' });
        console.log(JSON.stringify({ names: Object.keys(functions).sort(),
          endpoint: fn.__endpoint, options: options.status, denied: denied.status,
          code: (await denied.json()).code,
          unrelated: Object.keys(require.cache).filter(p => ['routes/cardCatalog.js', 'routes/deck.js', 'routes/admin/pages.js'].some(route => p.endsWith('/' + route))) }));
      } finally { server.closeAllConnections(); server.close(); }
    })().catch(e => { console.error(e); process.exitCode = 1; });
  `;
  const cleanEnv = { PATH: process.env.PATH, NODE_ENV: 'test', GCLOUD_PROJECT: 'demo-startup', ...env };
  const output = execFileSync(process.execPath, ['-e', script], {
    cwd: path.resolve(__dirname, '..'), env: cleanEnv, timeout: 20000, encoding: 'utf8',
  });
  return JSON.parse(output.trim().split('\n').at(-1));
}

test('배포 탐색과 에뮬레이터는 전체 진입점을 유지한다', () => {
  for (const env of [{}, { FUNCTION_TARGET: 'addCards' },
    { K_SERVICE: 'addcards', K_REVISION: 'test', FUNCTION_TARGET: 'addCards', FUNCTIONS_EMULATOR: 'true' },
    { K_SERVICE: 'addcards', K_REVISION: 'test', FUNCTION_TARGET: 'addCards', FIREBASE_EMULATOR_HUB: '127.0.0.1:4400' }]) {
    assert.deepEqual(probe(env).names, fixture);
  }
});

for (const target of ['addCards', 'discardCards']) {
  test(`${target} 관리형 기동은 불필요한 라우트 없이 기존 HTTP·메타정보를 유지한다`, () => {
    const full = probe({ FUNCTION_TARGET: target });
    const scoped = probe({ K_SERVICE: target.toLowerCase(), K_REVISION: 'test', FUNCTION_TARGET: target });
    assert.deepEqual(scoped.names, [target]);
    assert.deepEqual(scoped.unrelated, []);
    assert.deepEqual(scoped.endpoint, full.endpoint);
    assert.equal(scoped.options, 204);
    assert.equal(scoped.denied, 401);
    assert.equal(scoped.code, 'AUTH_INVALID');
  });
}

test('폐기한 DB 이벤트·큐·예약 함수는 export와 기동 의존성에서 제외한다', () => {
  const retired = ["syncMembershipClaimsAfterProfile", "refreshInventoryReadSnapshot", "prepareInventoryReadSnapshot", "autoCrawlFull", "autoCrawlQuick", "compactUserWriterHistory", "processCardIndexTask", "autoCrawlTask", "migrateCardNumbersTask", "migrateCardIllustrationsTask"];
  for (const name of retired) assert.ok(!fixture.includes(name));
  const output = execFileSync(process.execPath, ['-e', `
    const functions=require('./index');
    console.log(JSON.stringify({names:Object.keys(functions),loaded:Object.keys(require.cache)
      .filter(p=>['tasks/membershipClaims.js','tasks/inventoryReadSnapshot.js',
        'schedules/autoCrawler.js','schedules/userWriterHistory.js','tasks/cardIndexes.js',
        'tasks/autoCrawler.js','tasks/cardNumbers.js','tasks/cardIllustrations.js'].some(n=>p.endsWith('/'+n)))}));
  `],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',timeout:20000,
    env:{PATH:process.env.PATH,NODE_ENV:'test',GCLOUD_PROJECT:'demo-startup'}});
  const result=JSON.parse(output.trim().split('\n').at(-1));
  for (const name of retired) assert.ok(!result.names.includes(name));
  assert.deepEqual(result.loaded,[]);
});
