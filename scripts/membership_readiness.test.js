'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const source = fs.readFileSync('public/script.js', 'utf8');
const start = source.indexOf('let youtubeMembershipVerificationPending = false;');
const youtube = source.slice(start, source.indexOf('/**', start));

function gate() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
async function flush() { for (let i = 0; i < 25; i++) await Promise.resolve(); }

function harness(inventorySyncStatus = 'error') {
  const popup = gate(), sync = gate(), calls = [], events = [], user = { uid: 'synthetic-a' };
  const context = vm.createContext({
    UserStore: { user, settings: {}, inventorySyncStatus },
    authStateRevision: 1,
    AppBackend: { membershipEnabled: () => true, prepareMembershipEntry: () => events.push('entry') },
    requireInventoryReady: () => true, followMembershipClaims() {},
    setInventorySyncStatus: status => { context.UserStore.inventorySyncStatus = status; },
    firebase: { auth: () => ({ currentUser: context.UserStore.user }) },
    getYoutubeAccessTokenViaSecondaryApp: () => { events.push('popup'); return popup.promise; },
    setDiscordMembershipHeader: state => events.push(state), showToast: () => events.push('toast'), applyMembershipStatus() {},
    M: { Modal: { getInstance: () => ({ close() {} }) } }, document: { getElementById: () => null },
    resetMembershipVerifyModal() {},
    loadUserData: async () => { events.push('sync'); await sync.promise; return true; },
    async callApi(name) {
      calls.push(name);
      if (name === 'startYoutubeMembershipVerification') return { success: true, uid: user.uid, verificationId: 'synthetic' };
      assert.equal(name, 'verifyYoutubeMembership');
      return { success: true, uid: user.uid, membership: { status: 'active' }, sourceMembership: { status: 'active' } };
    },
  });
  vm.runInContext(youtube, context);
  return { context, calls, events, popup, sync, run: () => context.startYoutubeMembershipVerify() };
}

test('YouTube 팝업을 기다리는 중 계정이 바뀌면 이전 계정의 검증·동기화를 제출하지 않는다', async () => {
  const f = harness(), run = f.run();
  await flush();
  f.context.authStateRevision++;
  f.context.UserStore.user = { uid: 'synthetic-b' };
  f.popup.resolve('synthetic');
  await run;
  assert.deepEqual(f.calls, ['startYoutubeMembershipVerification']);
  assert(!f.events.includes('sync'));
  assert(!f.events.includes('complete'));
});

test('준비된 인벤토리는 YouTube 인증 후 다시 조회하지 않는다', async () => {
  const f = harness('ready'), run = f.run();
  f.popup.resolve('synthetic');
  await run;
  assert.deepEqual(f.calls, ['startYoutubeMembershipVerification', 'verifyYoutubeMembership']);
  assert(!f.events.includes('sync'));
  assert.equal(f.events.at(-1), 'complete');
});

test('Supabase YouTube 인증은 선행 상태 조회 없이 필요한 전체 복구를 시작한다', async () => {
  const f = harness();
  f.popup.resolve('synthetic');
  f.sync.resolve();
  await f.run();
  assert.deepEqual(f.calls, ['startYoutubeMembershipVerification', 'verifyYoutubeMembership']);
  assert.deepEqual(f.events, ['pending', 'popup', 'complete', 'sync']);
});

test('인벤토리 미준비·로그아웃·인증 진행 중에는 계정 진입 준비를 시작하지 않는다', async () => {
  for (const status of ['idle', 'error', 'loading']) {
    const f = harness(status);
    f.context.prepareMembershipEntry();
    assert.deepEqual(f.events, []);
  }
  const signedOut = harness('ready');
  signedOut.context.UserStore.user = null;
  signedOut.context.prepareMembershipEntry();
  assert.deepEqual(signedOut.events, []);
  const pending = harness('ready');
  vm.runInContext('let discordMembershipStarting = true;', pending.context);
  pending.context.prepareMembershipEntry();
  assert.deepEqual(pending.events, []);
  vm.runInContext('discordMembershipStarting = false;', pending.context);
  pending.context.prepareMembershipEntry();
  assert.deepEqual(pending.events, ['entry']);
});

test('내 계정·설정 라우팅은 화면 대기 없이 준비를 호출하고 인증 초기화 전에는 시작하지 않는다', async () => {
  const ready = gate();
  let started = 0;
  const context = vm.createContext({
    UIStore: { mode: 'settings' },
    window: { isAuthInitialized: true, location: { hash: '#settings' } },
    document: { getElementById: () => null },
    currentToastInstance: null,
    prepareMembershipEntry: () => { started++; },
    waitForAuthInit: () => ready.promise,
  });
  const a = source.indexOf('function switchToMode('), b = source.indexOf('function checkClearBtn(', a);
  vm.runInContext(source.slice(a, b), context);
  context.switchToMode('settings');
  assert.equal(started, 1);
  context.window.isAuthInitialized = false;
  context.switchToMode('settings');
  assert.equal(started, 1);
  context.window.isAuthInitialized = true;
  ready.resolve();
  await flush();
  assert.equal(started, 2);
});
