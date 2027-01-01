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
const retiredStartupFiles = [
  'tasks/membershipClaims.js', 'tasks/inventoryReadSnapshot.js', 'schedules/autoCrawler.js',
  'schedules/userWriterHistory.js', 'tasks/cardIndexes.js', 'tasks/autoCrawler.js',
  'tasks/cardNumbers.js', 'tasks/cardIllustrations.js',
];
const readDeploymentMetadata = `
    const names = Object.keys(functions).sort();
    const accounts = Object.fromEntries(names.map(name => [name, functions[name].__endpoint?.serviceAccountEmail ?? null]));
    const loaded = Object.keys(require.cache);
    const retiredFiles = ${JSON.stringify(retiredStartupFiles)};
    const retiredLoads = loaded.filter(file => retiredFiles.some(retired => file.endsWith('/' + retired)));
`;

function runStartupProbe(script, extraEnv = {}, args = []) {
  const output = execFileSync(process.execPath, ['-e', script, ...args], {
    cwd: path.resolve(__dirname, '..'), timeout: 20000, encoding: 'utf8',
    env: { PATH: process.env.PATH, NODE_ENV: 'test', GCLOUD_PROJECT: 'demo-startup', ...extraEnv },
  });
  return JSON.parse(output.trim().split('\n').at(-1));
}

// 한 프로세스에서 SDK를 한 번 준비하고 각 라우트의 실제 HTTP 응답을 확인한다.
function authenticationProbes(targets, extraEnv = {}) {
  const script = `
    const functions = require('./index');
    ${readDeploymentMetadata}
    const express = require('express');
    const authenticationRoutes = ${JSON.stringify(authenticationTargets)};
    const routes = ['routes/cardCatalog.js', 'routes/inventory.js', 'routes/deck.js',
      'schedules/autoCrawler.js', 'tasks/membershipClaims.js', ...Object.values(authenticationRoutes)];
    async function probe(target) {
      const ownRoute = ['addCards', 'discardCards'].includes(target)
        ? 'routes/inventory.js' : authenticationRoutes[target];
      const unrelated = loaded.filter(p => routes.some(route => route !== ownRoute && p.endsWith('/' + route)));
      const endpoint = functions[target]?.__endpoint;
      const app = express();
      app.use(express.json());
      app.use(functions[target]);
      const server = app.listen(0, '127.0.0.1');
      await new Promise(resolve => server.on('listening', resolve));
      try {
        const url = 'http://127.0.0.1:' + server.address().port;
        const options = await fetch(url, { method: 'OPTIONS' });
        const denied = await fetch(url, { method: 'POST', headers: {'content-type':'application/json'}, body:'{}' });
        return { endpoint, unrelated, options: options.status, denied: denied.status, body: await denied.text() };
      } finally {
        await new Promise(resolve => {
          server.close(resolve);
          server.closeAllConnections();
        });
      }
    }
    (async () => {
      const results = {};
      for (const target of process.argv.slice(1)) results[target] = await probe(target);
      console.log(JSON.stringify({ names, retiredLoads, accounts, results }));
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  return runStartupProbe(script, extraEnv, targets);
}

function authenticationProbe(target, extraEnv = {}) {
  const { names, results } = authenticationProbes([target], { FUNCTION_TARGET: target, ...extraEnv });
  return { names, ...results[target] };
}

function startupMetadata(extraEnv) {
  return runStartupProbe(`
    const functions = require('./index');
    ${readDeploymentMetadata}
    console.log(JSON.stringify({ names, accounts, retiredLoads }));
  `, extraEnv);
}

function assertDefaultRuntimeAccounts(accounts) {
  for (const name of ['processMembershipClaimsTask', 'syncYoutubeMembershipCsvFromDrive']) {
    assert.ok(Object.hasOwn(accounts, name), name);
  }
  for (const [name, account] of Object.entries(accounts)) assert.equal(account, null, name);
}

test('전환 설정은 관리형 직접 HTTP 진입점과 배포 Secret을 함께 차단한다', () => {
  const cutoverEnv = { K_SERVICE: 'synthetic', K_REVISION: 'test', USER_CUTOVER_WRITE_GATE: 'required' };
  function assertUnavailable(probe, target, needsSecret) {
    assert.equal(probe.options, 503, target);
    assert.equal(probe.denied, 503, target);
    assert.equal(JSON.parse(probe.body).code, 'CUTOVER_WRITE_UNAVAILABLE', target);
    const hasSecret = probe.endpoint.secretEnvironmentVariables?.some(item => item.key === 'USER_CUTOVER_GATE_SUPABASE_URL');
    assert.equal(Boolean(hasSecret), needsSecret, target);
  }

  // 관리형 설정에서 전체 SDK를 사용하는 라우트는 같은 프로세스에서 실제 HTTP로 검사한다.
  const fullTargets = [
    'moveCards', 'clearUserData', 'updateUserSettings', 'updateNickname', 'getRegistrationStatus',
    'completeRegistration', 'migrateFromData', 'migrateFromSheet', 'membershipCsvPrepareLookup',
  ];
  const full = authenticationProbes(fullTargets, cutoverEnv);
  assert.deepEqual(full.names, fixture);
  for (const target of fullTargets) assertUnavailable(full.results[target], target, false);

  for (const [target, settings, needsSecret] of [
    ['addCards', {}, false],
    ['discardCards', {}, false],
    ['getUserData', {}, false],
    ['adminBackend', { ADMIN_SESSION_BACKEND: 'supabase', MEMBERSHIP_DRIVE_ROSTER_BACKEND: 'supabase' }, true],
    ['uploadMembershipCsv', { MEMBERSHIP_DRIVE_ROSTER_BACKEND: 'supabase' }, true],
  ]) {
    const probe = authenticationProbe(target, { ...cutoverEnv, ...settings });
    assertUnavailable(probe, target, needsSecret);
    if (['addCards', 'discardCards'].includes(target)) {
      assert.deepEqual(probe.names, [target]);
      assert.deepEqual(probe.unrelated, []);
    }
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
    'synapse-member-runtime@ygo-synapse.iam.gserviceaccount.com',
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

const authenticationRouteNames = Object.keys(authenticationTargets);
let fullAuthentication;
function getFullAuthentication() {
  fullAuthentication ??= authenticationProbes(authenticationRouteNames, { GCLOUD_PROJECT: 'demo-ygo' });
  return fullAuthentication;
}
for (const target of authenticationRouteNames) {
  test(`${target} 관리형 기동은 자체 라우트만 로드하고 인증 거부·배포 옵션을 유지한다`, () => {
    const full = getFullAuthentication().results[target];
    const scoped = authenticationProbe(target, {
      GCLOUD_PROJECT: 'demo-ygo', K_SERVICE: 'synthetic-authentication', K_REVISION: 'synthetic',
    });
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
  for (const extra of [
    { K_SERVICE: 'synthetic' },
    { K_REVISION: 'synthetic' },
    { K_SERVICE: 'synthetic', K_REVISION: 'synthetic', FUNCTIONS_EMULATOR: 'true', GCLOUD_PROJECT: 'ygo-synapse' },
    { K_SERVICE: 'synthetic', K_REVISION: 'synthetic', FIREBASE_EMULATOR_HUB: '127.0.0.1:4400' },
  ]) {
    const { names, accounts } = startupMetadata({ FUNCTION_TARGET: 'startDiscordMembershipVerification', ...extra });
    assert.deepEqual(names, fixture);
    if (extra.FUNCTIONS_EMULATOR) assertDefaultRuntimeAccounts(accounts);
  }
});

test('선택 대상의 프로토타입 속성은 모듈 경로로 사용하지 않는다', () => {
  const { names, retiredLoads } = startupMetadata({ FUNCTION_TARGET: 'constructor', K_SERVICE: 'synthetic', K_REVISION: 'synthetic' });
  assert.deepEqual(names, fixture);
  assert.deepEqual(retiredLoads, []);
});

test('배포 탐색과 에뮬레이터는 전체 진입점을 유지한다', () => {
  const { names, accounts } = getFullAuthentication();
  assert.deepEqual(names, fixture);
  assertDefaultRuntimeAccounts(accounts);
  for (const env of [{ FUNCTION_TARGET: 'addCards' },
    { K_SERVICE: 'addcards', K_REVISION: 'test', FUNCTION_TARGET: 'addCards', FUNCTIONS_EMULATOR: 'true' },
    { K_SERVICE: 'addcards', K_REVISION: 'test', FUNCTION_TARGET: 'addCards', FIREBASE_EMULATOR_HUB: '127.0.0.1:4400' }]) {
    assert.deepEqual(startupMetadata(env).names, fixture);
  }
});

test('폐기한 DB 이벤트·큐·예약 함수는 export와 기동 의존성에서 제외한다', () => {
  const retired = ["syncMembershipClaimsAfterProfile", "refreshInventoryReadSnapshot", "prepareInventoryReadSnapshot", "autoCrawlFull", "autoCrawlQuick", "compactUserWriterHistory", "processCardIndexTask", "autoCrawlTask", "migrateCardNumbersTask", "migrateCardIllustrationsTask"];
  const { names, retiredLoads } = getFullAuthentication();
  for (const name of retired) assert.ok(!names.includes(name));
  assert.deepEqual(retiredLoads, []);
});
