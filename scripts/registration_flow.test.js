const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../public/script.js'), 'utf8');
const versions = { terms: 'terms-version', privacy: 'privacy-version' };

function load(context, names) {
  for (const name of names) {
    const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
    assert.notEqual(start, -1, name);
    const rest = source.slice(start), end = rest.slice(1).search(/\n(?:async )?function /);
    vm.runInContext(end < 0 ? rest : rest.slice(0, end + 1), context);
  }
}

function signup({ request, finish } = {}) {
  const nodes = new Map(), calls = [];
  for (const id of ['signup-modal', 'terms-agree-cb', 'privacy-agree-cb', 'signup-status', 'signup-complete-btn']) {
    nodes.set(id, { id, checked: false, disabled: true, hidden: true, options: { dismissible: true },
      setAttribute() {}, querySelectorAll: () => [nodes.get('terms-agree-cb'), nodes.get('privacy-agree-cb')] });
  }
  const user = { uid: 'new' };
  const auth = { currentUser: user, async signOut() { calls.push('sign-out'); auth.currentUser = null; } };
  const appBackend = {
    async request(action, params, body) {
      calls.push(['api', action, params, body]);
      assert.ok(request);
      return request(action);
    },
    async finishRegistration(currentUser) {
      assert.equal(currentUser, user);
      calls.push('finish-registration');
      await finish?.();
      context.UserStore.user = currentUser;
    },
  };
  const context = vm.createContext({
    document: { getElementById: id => nodes.get(id) },
    UserStore: { user: null },
    AppBackend: appBackend,
    firebase: { auth: () => auth },
    getAppModal: node => ({ open() { node.hidden = false; } }),
    M: { Modal: { getInstance: node => ({ options: node.options, close() {
      node.hidden = true;
      context.cancelServiceRegistration();
    } }) } },
    callApi: (...args) => appBackend.request(...args),
    applyServiceAuthState: () => assert.fail('구형 로그인 경로를 사용하지 않는다'),
  });
  vm.runInContext('let authStateRevision = 0, pendingRegistrationUser, pendingConsentVersions, registrationSaving = false;', context);
  load(context, ['openServiceRegistration', 'toggleRegistrationButton', 'setRegistrationSaving',
    'completeServiceRegistration', 'cancelServiceRegistration']);
  // AppBackend의 가입 상태 조회가 미가입으로 끝났을 때 열리는 공통 가입 화면이다.
  context.openServiceRegistration(user, versions);
  return { context, nodes, calls, auth, user,
    agree() {
      nodes.get('terms-agree-cb').checked = nodes.get('privacy-agree-cb').checked = true;
      context.toggleRegistrationButton();
    },
    cancel() { context.M.Modal.getInstance(nodes.get('signup-modal')).close(); },
  };
}

test('신규 회원은 서비스 로그인 전 동의창을 열며 취소하면 가입 호출 없이 로그아웃한다', () => {
  const f = signup();
  assert.equal(f.context.UserStore.user, null);
  assert.equal(f.nodes.get('signup-modal').hidden, false);
  assert.equal(f.nodes.get('signup-complete-btn').disabled, true);
  f.cancel();
  assert.deepEqual(f.calls, ['sign-out']);
  assert.equal(f.auth.currentUser, null);
});

test('두 동의와 버전을 보내고 AppBackend 가입 복원이 끝난 뒤에만 화면을 닫는다', async () => {
  let finish;
  const f = signup({
    request: async () => ({ success: true, registered: true }),
    finish: () => new Promise(resolve => { finish = resolve; }),
  });
  f.agree();
  const saving = f.context.completeServiceRegistration();
  await new Promise(setImmediate);
  assert.equal(f.context.UserStore.user, null);
  assert.equal(f.nodes.get('signup-modal').hidden, false);
  assert.equal(f.calls[0][1], 'completeRegistration');
  const body = f.calls[0][3];
  assert.equal(body.agreements.terms, true);
  assert.equal(body.agreements.privacy, true);
  assert.deepEqual(body.consentVersions, versions);
  finish();
  await saving;
  assert.equal(f.context.UserStore.user, f.user);
  assert.equal(f.nodes.get('signup-modal').hidden, true);
  assert.deepEqual(f.calls.slice(1), ['finish-registration']);
});

test('가입 저장 중 중복 가입과 취소를 막고 실패 후 재시도를 허용한다', async () => {
  let reject;
  const f = signup({ request: () => new Promise((_, no) => { reject = no; }) });
  f.agree();
  const saving = f.context.completeServiceRegistration();
  assert.equal(f.nodes.get('signup-modal').options.dismissible, false);
  await f.context.completeServiceRegistration();
  f.context.cancelServiceRegistration();
  assert.equal(f.calls.length, 1);
  assert.equal(f.auth.currentUser, f.user);
  reject(Error('fixture'));
  await saving;
  assert.equal(f.context.UserStore.user, null);
  assert.equal(f.nodes.get('signup-complete-btn').disabled, false);
  assert.equal(f.nodes.get('signup-modal').options.dismissible, true);
});

test('문서 버전이 변경되면 최신 버전을 조회하고 두 동의를 다시 요구한다', async () => {
  const latest = { terms: 'new-terms', privacy: 'new-privacy' };
  const f = signup({ async request(action) {
    if (action === 'getRegistrationStatus') return { success: true, registered: false, consentVersions: latest };
    throw Object.assign(Error('changed'), { code: 'CONSENT_VERSION_CHANGED' });
  } });
  f.agree();
  await f.context.completeServiceRegistration();
  assert.deepEqual(f.calls.map(call => call[1]), ['completeRegistration', 'getRegistrationStatus']);
  assert.equal(vm.runInContext('pendingConsentVersions', f.context), latest);
  assert.equal(f.nodes.get('terms-agree-cb').checked, false);
  assert.equal(f.nodes.get('privacy-agree-cb').checked, false);
  assert.equal(f.nodes.get('signup-complete-btn').disabled, true);
});

test('공통 Escape 처리는 가입 저장 중 닫기를 막고 완료 후에는 허용한다', () => {
  let dismissible = false, closed = 0;
  const top = { classList: { contains: name => ['modal', 'ui-overlay'].includes(name) } };
  const context = vm.createContext({
    modalStates: new Map([[top, { closing: false }]]), sheetAnimationStates: new Map(),
    document: { querySelector: () => null, addEventListener() {} },
    M: { Modal: { getInstance: () => ({ options: { dismissible }, close() { closed++; } }) } },
  });
  load(context, ['handleManagedSheetKeydown']);
  const event = { key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} };
  context.handleManagedSheetKeydown(event);
  assert.equal(closed, 0);
  dismissible = true;
  context.handleManagedSheetKeydown(event);
  assert.equal(closed, 1);
});

function appCheck(getToken) {
  const context = vm.createContext({ firebase: { appCheck: () => ({ getToken }) }, IS_LOCAL_DEV: true });
  load(context, ['getApiAppCheckToken']);
  return context.getApiAppCheckToken;
}

test('App Check 강제 갱신 여부는 SDK에 전달한다', async () => {
  const flags = [], token = appCheck(async force => { flags.push(force); return { token: 'fixture-token' }; });
  await token();
  await token(true);
  assert.deepEqual(flags, [false, true]);
});

test('로그인 수단과 재시도 버튼은 hidden으로 표시 상태를 전환한다', () => {
  const user = { uid: 'new' };
  const buttons = new Map(['google-login-btn', 'twitter-login-btn', 'service-login-retry-btn'].map(id =>
    [id, { style: new Proxy({}, { set() { assert.fail('display 인라인 쓰기 금지'); } }) }]));
  const context = vm.createContext({ document: { getElementById: id => buttons.get(id) },
    firebase: { auth: () => ({ currentUser: user }) }, user, loginInProgress: false, registrationCheckPending: false });
  load(context, ['toggleLoginBtn']);
  vm.runInContext('let pendingServiceAuthUser = user; toggleLoginBtn();', context);
  assert.equal(buttons.get('google-login-btn').hidden, true);
  assert.equal(buttons.get('service-login-retry-btn').hidden, false);
  vm.runInContext('pendingServiceAuthUser = null; toggleLoginBtn();', context);
  assert.equal(buttons.get('google-login-btn').hidden, false);
  assert.equal(buttons.get('twitter-login-btn').hidden, false);
  assert.equal(buttons.get('service-login-retry-btn').hidden, true);
});

test('인증 진단은 원문 오류 속성과 허용하지 않은 code·name·stage를 노출하지 않는다', () => {
  const diagnostics = [], context = vm.createContext({ console: { warn: (...args) => diagnostics.push(args) } });
  load(context, ['reportAuthFailure']);
  const secret = 'never-log@example.invalid?token=never-log-token';
  const unsafe = { code: `auth/${secret}`, name: secret };
  for (const field of ['message', 'stack', 'email', 'credential', 'customData']) {
    Object.defineProperty(unsafe, field, { get() { assert.fail(`${field}를 읽지 않는다`); } });
  }
  context.reportAuthFailure('sign-in-popup', unsafe);
  context.reportAuthFailure(secret, unsafe);
  context.reportAuthFailure('sign-in-popup', { code: 'auth/popup-closed-by-user', name: 'FirebaseError', message: secret });
  context.reportAuthFailure('sign-in-popup', { get code() { throw Error(secret); } });
  assert.deepEqual(diagnostics, [
    ['[Firebase Auth] stage=sign-in-popup code=unknown name=unknown'],
    ['[Firebase Auth] stage=sign-in-popup code=auth/popup-closed-by-user name=FirebaseError'],
    ['[Firebase Auth] stage=sign-in-popup code=unknown name=unknown'],
  ]);
  assert.doesNotMatch(JSON.stringify(diagnostics), /never-log/);
});

for (const httpStatus of [400, 403, 404]) test(`App Check 설정 거부 ${httpStatus}는 토큰·SDK 원문 없이 구분한다`, async () => {
  const token = appCheck(async () => { throw { code: 'appCheck/fetch-status-error',
    customData: { httpStatus, token: 'secret' }, message: 'secret-token-url' }; });
  await assert.rejects(token(), error => error.code === 'APPCHECK_CONFIGURATION_REJECTED' && !JSON.stringify(error).includes('secret'));
});
