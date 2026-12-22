const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/script.js'), 'utf8');

function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\nfunction ', start + 1);
  if (start < 0 || end < 0) throw new Error(`함수 추출 실패: ${name}`);
  return source.slice(start, end);
}

function fixture({ initialPage = 'home' } = {}) {
  const nodes = new Map();
  const document = { activeElement: null };
  function matches(node, selector) {
    return selector.split(',').some(part => {
      part = part.trim();
      const id = part.match(/#([\w-]+)/)?.[1];
      const tag = part.match(/^[a-z]+/)?.[0];
      const classes = [...part.matchAll(/\.([\w-]+)/g)].map(match => match[1]);
      const attributes = [...part.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
      return (!id || node.id === id) && (!tag || node.tagName === tag)
        && classes.every(name => node.classList.contains(name))
        && attributes.every(([, name, value]) => node.hasAttribute(name)
          && (value === undefined || node.getAttribute(name) === value));
    });
  }
  function element(id, classNames = '', parent = null, tagName = 'div') {
    const classes = new Set(classNames.split(/\s+/).filter(Boolean));
    const attrs = new Map();
    const node = {
      id, tagName, parentNode: parent, children: [], style: {}, rendered: true,
      focusCalls: [],
      classList: {
        contains: name => classes.has(name),
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        toggle(name, force = !classes.has(name)) {
          if (force) classes.add(name); else classes.delete(name);
          return force;
        },
      },
      setAttribute: (name, value) => attrs.set(name, String(value)),
      getAttribute: name => attrs.get(name) ?? null,
      hasAttribute: name => attrs.has(name),
      removeAttribute: name => attrs.delete(name),
      get inert() { return attrs.has('inert'); },
      set inert(value) { if (value) attrs.set('inert', ''); else attrs.delete('inert'); },
      get hidden() { return attrs.has('hidden'); },
      set hidden(value) { if (value) attrs.set('hidden', ''); else attrs.delete('hidden'); },
      contains(target) {
        for (; target; target = target.parentNode) if (target === this) return true;
        return false;
      },
      closest(selector) {
        for (let current = this; current; current = current.parentNode) {
          if (matches(current, selector)) return current;
        }
        return null;
      },
      querySelectorAll(selector) {
        return this.children.flatMap(child => [
          ...(matches(child, selector) ? [child] : []), ...child.querySelectorAll(selector),
        ]);
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
      focus(options) {
        this.focusCalls.push(options);
        if (!this.closest('[inert], [hidden]')) document.activeElement = this;
      },
      blur() { if (document.activeElement === this) document.activeElement = document.body; },
      getClientRects() { return this.rendered && !this.closest('[hidden]') ? [{}] : []; },
    };
    nodes.set(id, node);
    parent?.children.push(node);
    return node;
  }
  document.documentElement = element('html', '', null, 'html');
  document.body = element('body', '', document.documentElement, 'body');
  document.activeElement = document.body;
  const shell = element('shell', 'app-page-content', document.body);
  const stack = element('app-page-stack', '', shell);
  stack.style.setProperty = (name, value) => { stack.style[name] = value; };
  const pages = Object.fromEntries(['home', 'search', 'manage', 'inventory', 'settings'].map(name => {
    const page = element(`app-page-${name}`, 'content-section', stack);
    page.heading = element(`${name}-title`, 'content-title', page, 'h1');
    return [name, page];
  }));
  for (const id of ['card-search', 'clear-btn', 'custom-dropdown', 'result-area']) element(id, '', shell);
  const manageSegment = element('manage-top-segment', 'ui-segment', pages.manage);
  for (const mode of ['add', 'move', 'discard', 'location']) element(`tab-mode-${mode}`, '', manageSegment, 'input');
  const manageForms = element('manage-mode-forms', '', pages.manage);
  for (const id of ['general-mode-wrapper', 'manage-move-wrapper', 'manage-discard-wrapper', 'manage-location-wrapper']) {
    element(id, 'mode-form anim-hidden', manageForms);
  }
  element('manage-auto-loc-container', '', pages.manage);
  element('add-location', 'manage-top-action anim-hidden', pages.manage, 'button');
  const inventorySegment = element('inventory-segment', 'ui-segment', pages.inventory);
  const inventoryForms = element('inventory-mode-forms', '', pages.inventory);
  for (const mode of ['dashboard', 'list']) {
    const radio = element(`inv-mode-${mode}`, '', inventorySegment, 'input');
    radio.setAttribute('name', 'inventory-mode');
    radio.setAttribute('value', mode);
    element(`form-inventory-${mode}`, 'mode-form anim-hidden', inventoryForms);
  }
  document.getElementById = id => nodes.get(id) || null;
  document.querySelectorAll = selector => selector === '#app-page-stack > .content-section'
    ? stack.children : document.documentElement.querySelectorAll(selector);
  document.querySelector = selector => selector === '#app-page-inventory .ui-segment'
    ? inventorySegment : document.querySelectorAll(selector)[0] || null;

  // Keep cancelled callbacks available so tests can simulate a stale queued delivery.
  let frameId = 0, timerId = 0;
  const frames = new Map();
  const timers = new Map();
  const cancelledFrames = [];
  const location = { hash: '', pathname: '/', search: '' };
  const context = vm.createContext({
    document, URLSearchParams,
    window: { location, isAuthInitialized: true, scrollTo() {} },
    history: { pushState() { location.hash = ''; } },
    UIStore: { mode: initialPage, lastManageMode: 'add', inventoryMode: 'dashboard' },
    currentToastInstance: null, currentToastMessage: null,
    updateActiveNav() {}, toggleSearchWrapper() {}, observeDesktopCardAlignment() {}, initPageAdd() {}, initPageMove() {}, initPageDiscard() {},
    prepareMembershipEntry() {},
    updateManageFooter() {}, renderInventoryGrid() {}, updateDashboardStats() {}, measureDeferredCardWidths() {},
    requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
    cancelAnimationFrame(id) { cancelledFrames.push(id); },
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  });
  const stateStart = source.indexOf('let transitionTimer =');
  const helpersStart = source.indexOf('function setViewActive(');
  vm.runInContext(source.slice(stateStart, helpersStart) + [
    'setViewActive', 'setModePanelActive', 'setActivePage',
    'switchToMode', 'switchInventoryMode', 'handleManageUI',
  ].map(functionSource).join('\n'), context);
  context.setActivePage(pages[initialPage]);
  const flushFrames = () => {
    for (const [id, fn] of [...frames]) {
      frames.delete(id);
      if (!cancelledFrames.includes(id)) fn();
    }
  };
  return { context, document, pages, shell, nodes, element, frames, cancelledFrames, flushFrames };
}

test('이동 탭의 두 위치만 최소 너비 없이 측정하고 화살표 여백을 중복해서 더하지 않는다', () => {
  const geometry = { setProperty(key, value) { this[key] = value; } };
  const context = vm.createContext({
    window: { getComputedStyle: element => element.styles },
    inputAutoWidthMinimums: { no: 120, loc: 120, to: 120 },
    getDesktopCardGeometry: () => geometry,
  });
  vm.runInContext(source.slice(source.indexOf('function readInputWidth('), source.indexOf('function getQueryTarget(')), context);
  function width(field, textWidth, display, move = false) {
    const styles = { paddingLeft: '10px', paddingRight: '24px', borderLeftWidth: '1px', borderRightWidth: '1px' };
    const wrapper = { dataset: { cardField: field }, querySelector: () => ({ styles: { display } }) };
    wrapper.parentElement = { classList: { contains: name => move && name === 'desktop-card-move-locations' } };
    const data = context.readInputWidth({ dataset: { field }, styles, value: 'hgp04-kr004' }, wrapper);
    if (field === 'no') assert.equal(data.text, 'HGP04-KR004');
    context.applyInputWidth(data, textWidth);
    return field === 'no' ? geometry['--card-number-value-width'] : geometry.width;
  }
  for (const display of ['none', 'block']) {
    assert.equal(width('no', 91, display), '127px');
    assert.equal(width('no', 70, display), '120px');
    for (const field of ['loc', 'to']) {
      assert.equal(width(field, 69, display), '120px');
      assert.equal(width(field, 69, display, true), '105px');
      assert.equal(width(field, 133, display, true), '169px');
      assert.equal(width(field, 133, display), '169px');
    }
  }
});

test('숨은 등록 행의 너비는 읽지 않고 페이지가 처음 보일 때 적용한다', () => {
  let hidden = true;
  let reads = 0;
  let applied;
  const wrapper = { dataset: { cardField: 'name' }, querySelector: () => null };
  const input = {
    classList: { contains: () => true },
    dataset: { field: 'name' },
    value: '블랙 매지션',
    closest: selector => selector === '.custom-select-wrapper' ? wrapper : (hidden ? {} : null),
  };
  const tester = { getBoundingClientRect() { reads++; return { width: 48 }; } };
  const context = vm.createContext({
    document: { getElementById: () => tester },
    window: { getComputedStyle: () => ({ paddingLeft: '4px', paddingRight: '4px' }) },
    inputAutoWidthMinimums: { name: 0 },
    getDesktopCardGeometry: element => element === tester ? {} : { setProperty(key, value) { applied = [key, value]; } },
  });
  vm.runInContext(source.slice(source.indexOf('function readInputWidth('), source.indexOf('function getQueryTarget(')), context);
  const view = { querySelectorAll: () => [input] };
  context.updateInputAutoWidth(input);
  context.measureDeferredCardWidths(view);
  assert.equal(reads, 0);
  assert.equal(applied, undefined);
  hidden = false;
  context.measureDeferredCardWidths(view);
  assert.equal(reads, 1);
  assert.deepEqual(applied, ['--card-name-value-width', '57px']);
  context.measureDeferredCardWidths(view);
  assert.equal(reads, 1);
});

test('최초 진입과 새로고침은 페이지를 표시하되 제목으로 초점을 옮기지 않는다', () => {
  for (const isInstant of [true, false]) {
    for (const [mode, pageName] of [['home', 'home'], ['add', 'manage'], ['inventory', 'inventory'], ['settings', 'settings'], ['search', 'search']]) {
      const { context: c, pages, document, flushFrames } = fixture({ initialPage: null });
      c.switchToMode(mode, isInstant);
      flushFrames();
      assert.equal(pages[pageName].classList.contains('active'), true, mode);
      assert.equal(pages[pageName].inert, false, mode);
      assert.equal(document.activeElement, document.body, mode);
      assert.equal(pages[pageName].heading.focusCalls.length, 0, mode);
      assert.equal(pages[pageName].heading.hasAttribute('tabindex'), false, mode);
    }
  }
});

test('인증 응답 전에도 카드 관리의 네 탭을 즉시 연다', () => {
  for (const mode of ['add', 'move', 'discard', 'location']) {
    const { context: c, pages, flushFrames } = fixture({ initialPage: null });
    c.window.isAuthInitialized = false;
    c.switchToMode(mode, true);
    flushFrames();
    assert.equal(c.UIStore.mode, mode);
    assert.equal(pages.manage.inert, false);
  }
});

test('새로고침의 인증 복원을 기다린 뒤에도 제목에 자동 초점을 주지 않는다', async () => {
  const { context: c, pages, document, flushFrames } = fixture({ initialPage: null });
  let finishAuth;
  c.window.isAuthInitialized = false;
  c.waitForAuthInit = () => new Promise(resolve => { finishAuth = resolve; });
  c.switchToMode('settings', true);
  assert.equal(pages.settings.classList.contains('active'), false);
  c.window.isAuthInitialized = true;
  finishAuth();
  await Promise.resolve();
  flushFrames();
  assert.equal(pages.settings.classList.contains('active'), true);
  assert.equal(document.activeElement, document.body);
  assert.equal(pages.settings.heading.focusCalls.length, 0);
});

test('인증 대기 중 공개 검색으로 이동하면 이전 설정 화면 진입을 취소한다', async () => {
  const { context: c, pages, flushFrames } = fixture();
  let finishAuth;
  c.window.isAuthInitialized = false;
  c.waitForAuthInit = () => new Promise(resolve => { finishAuth = resolve; });
  c.switchToMode('settings', true);
  c.switchToMode('search', true);
  c.window.isAuthInitialized = true;
  finishAuth();
  await Promise.resolve();
  flushFrames();
  assert.equal(pages.search.classList.contains('active'), true);
});

test('관리 페이지를 열어도 비활성 페이지와 내부 패널은 조작 불가능한 상태를 유지한다', () => {
  const { context: c, pages, nodes, document, flushFrames } = fixture();
  c.switchToMode('add', true);
  flushFrames();
  for (const [name, page] of Object.entries(pages)) {
    assert.equal(page.inert, name !== 'manage', name);
    assert.equal(page.classList.contains('active'), name === 'manage', name);
  }
  assert.equal(nodes.get('general-mode-wrapper').inert, false);
  for (const id of ['manage-move-wrapper', 'manage-discard-wrapper', 'manage-location-wrapper']) {
    assert.equal(nodes.get(id).inert, true, id);
    assert.equal(nodes.get(id).classList.contains('anim-hidden'), true, id);
  }
  assert.equal(document.activeElement, document.body);
  assert.equal(pages.manage.heading.hasAttribute('tabindex'), false);
  assert.equal(pages.manage.heading.focusCalls.length, 0);
});

test('관리 패널 변경은 세그먼트 초점을 보존하고 비활성 패널만 잠근다', () => {
  const { context: c, nodes, document, flushFrames } = fixture();
  c.switchToMode('add', true);
  flushFrames();
  const segment = nodes.get('tab-mode-move');
  segment.focus();
  c.switchToMode('move');
  flushFrames();
  assert.equal(document.activeElement, segment);
  assert.equal(nodes.get('general-mode-wrapper').inert, true);
  assert.equal(nodes.get('manage-move-wrapper').inert, false);
  assert.equal(nodes.get('manage-discard-wrapper').inert, true);
  assert.equal(nodes.get('manage-auto-loc-container').inert, true);
});

test('현황 대시보드와 목록의 inert가 전환되고 선택한 라디오 초점은 유지된다', () => {
  const { context: c, nodes, document, flushFrames } = fixture();
  c.switchToMode('inventory', true, 'dashboard');
  flushFrames();
  assert.equal(nodes.get('form-inventory-dashboard').inert, false);
  assert.equal(nodes.get('form-inventory-list').inert, true);
  const segment = nodes.get('inv-mode-list');
  segment.focus();
  c.switchToMode('inventory', false, 'list');
  flushFrames();
  assert.equal(document.activeElement, segment);
  assert.equal(nodes.get('form-inventory-dashboard').inert, true);
  assert.equal(nodes.get('form-inventory-list').inert, false);
});

test('페이지 활성화는 모달이 설정한 상위 inert를 해제하거나 초점을 가져오지 않는다', () => {
  const { context: c, pages, shell, document, flushFrames } = fixture();
  shell.inert = true;
  c.switchToMode('settings', true);
  flushFrames();
  assert.equal(shell.inert, true);
  assert.equal(pages.settings.inert, false);
  assert.equal(document.activeElement, document.body);
  assert.equal(pages.settings.heading.focusCalls.length, 0);
});

test('열림 또는 닫힘 중인 모달은 페이지 전환 뒤에도 초점을 소유한다', () => {
  for (const state of ['open', 'closing']) {
    const { context: c, pages, document, element, flushFrames } = fixture();
    const modal = element('test-modal', `modal ${state}`, document.body);
    const control = element('modal-control', '', modal, 'button');
    control.focus();
    c.switchToMode('settings');
    flushFrames();
    assert.equal(document.activeElement, control, state);
    assert.equal(pages.settings.heading.focusCalls.length, 0, state);
  }
});

test('전환을 기다리는 동안 사용자가 옮긴 초점을 페이지 제목이 가로채지 않는다', () => {
  const { context: c, pages, document, element, flushFrames } = fixture();
  const control = element('header-control', '', document.body, 'button');
  c.switchToMode('settings');
  control.focus();
  flushFrames();
  assert.equal(document.activeElement, control);
  assert.equal(pages.settings.heading.focusCalls.length, 0);
});

test('카드 상세로 들어가는 페이지 전환에만 전달된 300ms를 사용한다', () => {
  const { context, nodes, flushFrames } = fixture();
  const stack = nodes.get('app-page-stack');
  context.switchToMode('search', false, null, 300);
  flushFrames();
  assert.equal(stack.style['--page-transition-duration'], '300ms');
  context.switchToMode('home');
  assert.equal(stack.style['--page-transition-duration'], '400ms');
});

test('취소된 이전 프레임이 늦게 실행되어도 최신 페이지와 초점을 덮지 않는다', () => {
  const { context: c, pages, document, frames, cancelledFrames, flushFrames } = fixture();
  c.switchToMode('settings');
  const [oldId, staleFrame] = [...frames][0];
  c.switchToMode('search');
  assert.ok(cancelledFrames.includes(oldId));
  flushFrames();
  assert.equal(document.activeElement, document.body);
  staleFrame();
  assert.equal(pages.search.inert, false);
  assert.equal(pages.search.classList.contains('active'), true);
  assert.equal(pages.settings.inert, true);
  assert.equal(pages.settings.classList.contains('active'), false);
  assert.equal(document.activeElement, document.body);
});

test('즉시 전환 직후 같은 관리 페이지의 패널을 바꾸면 no-transition이 남지 않는다', () => {
  const { context: c, pages, nodes, document, frames, cancelledFrames, flushFrames } = fixture();
  c.switchToMode('add', true);
  assert.equal(document.body.classList.contains('no-transition'), true);
  const [oldId, staleFrame] = [...frames][0];
  const segment = nodes.get('tab-mode-move');
  segment.focus();
  c.switchToMode('move');
  assert.ok(cancelledFrames.includes(oldId));
  assert.equal(document.body.classList.contains('no-transition'), false);
  flushFrames();
  staleFrame();
  assert.equal(document.body.classList.contains('no-transition'), false);
  assert.equal(pages.manage.inert, false);
  assert.equal(nodes.get('general-mode-wrapper').inert, true);
  assert.equal(nodes.get('manage-move-wrapper').inert, false);
  assert.equal(document.activeElement, segment);
});


test('검색 상단 사용법은 홈에서만 초점을 받고 홈 온보딩을 연다', () => {
  const { context: c, document, shell, element } = fixture();
  const help = element('home-desktop-help', '', shell, 'button');
  document.createElement = tag => element(tag, '', null, tag);
  help.appendChild = node => help.children.push(node);
  vm.runInContext(fs.readFileSync(require.resolve('../public/help-button.js'), 'utf8'), c);
  c.createHelpButton('home', { button: help });
  const starts = [];
  c.OnboardingManager = { isActive: () => false, start: (...args) => starts.push(args) };
  c.switchToMode('settings', true);
  help.focus();
  assert.equal(help.inert, true);
  assert.notEqual(document.activeElement, help);
  help.onclick();
  assert.deepEqual(starts, []);
  c.switchToMode('home', true);
  help.focus();
  assert.equal(document.activeElement, help);
  help.onclick();
  assert.deepEqual(starts, [['home', true]]);
});

test('모바일 로고는 홈 이탈 직후 탐색에서 제외되고 홈 복귀 시 다시 조작할 수 있다', () => {
  for (const mobile of [true, false]) {
    const { context: c, document, shell, element, flushFrames } = fixture();
    document.documentElement.classList.toggle('is-mobile-device', mobile);
    const masthead = element('app-search-masthead', '', shell);
    const logo = element('logo-link', 'app-title-container', masthead, 'a');
    for (const mode of ['settings', 'inventory', 'search']) {
      c.switchToMode(mode);
      assert.equal(masthead.inert, mobile, `${mobile}: ${mode} 퇴장 중`);
      flushFrames();
      logo.blur();
      logo.focus();
      assert.equal(document.activeElement === logo, !mobile, `${mobile}: ${mode} 로고 초점`);
      c.switchToMode('home');
      flushFrames();
      assert.equal(masthead.inert, false);
      logo.focus();
      assert.equal(document.activeElement, logo);
    }
  }
});

test('위치 탭을 열면 등록 자동입력과 등록 입력 행이 탐색에서 빠지고 돌아오면 복원된다', () => {
  const fixtureState = fixture();
  const { context, nodes, flushFrames } = fixtureState;
  context.switchToMode('add', true);
  flushFrames();
  context.switchToMode('location', true);
  assert.equal(context.UIStore.lastManageMode, 'location');
  assert.equal(nodes.get('tab-mode-location').checked, true);
  assert.equal(nodes.get('manage-location-wrapper').inert, false);
  assert.equal(nodes.get('add-location').inert, false);
  assert.equal(nodes.get('add-location').classList.contains('anim-active'), true);
  assert.equal(nodes.get('general-mode-wrapper').inert, true);
  assert.equal(nodes.get('manage-auto-loc-container').inert, true);
  context.switchToMode('add', true);
  assert.equal(nodes.get('general-mode-wrapper').inert, false);
  assert.equal(nodes.get('manage-auto-loc-container').inert, false);
  assert.equal(nodes.get('add-location').inert, true);
  assert.equal(nodes.get('add-location').classList.contains('anim-hidden'), true);
  assert.equal(nodes.get('manage-location-wrapper').inert, true);
});
