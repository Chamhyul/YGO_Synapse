const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../public/script.js'), 'utf8');

test('모바일 자동완성은 최근 검색 기록을 대체한다', () => {
  const list = { children: [], style: {}, classList: { add() {} }, appendChild(child) { this.children.push(child); }, replaceChildren() { this.children = []; } };
  function element(className = '') {
    const node = { className, setAttribute() {} };
    node.classList = { contains: name => node.className.split(/\s+/).includes(name) };
    return node;
  }
  list.children.push(element('mobile-recent-item'), element('mobile-recent-item'));
  const context = vm.createContext({
    document: { getElementById: () => list, createElement: () => element() },
    UIStore: {}, collectCatalogMatches: () => [],
  });
  const start = source.indexOf('function setCatalogDropdownCandidates(');
  vm.runInContext(source.slice(start, source.indexOf('\nfunction deleteRecentItem', start)), context);
  context.filterAndShowDropdown('없는 카드', true);
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].classList.contains('no-result-item'), true);
});

test('데스크톱 지우기는 입력값이 있고 사진 검색으로 비활성화되지 않았을 때만 표시한다', () => {
  const input = { value: '', disabled: false }, button = {};
  const context = vm.createContext({ document: { getElementById: id => id === 'card-search' ? input : button } });
  const start = source.indexOf('function checkClearBtn()');
  vm.runInContext(source.slice(start, source.indexOf('\nfunction toggleSearchWrapper', start)), context);
  for (const [value, disabled, hidden] of [['', false, true], ['카드', false, false], ['카드', true, true]]) {
    Object.assign(input, { value, disabled });
    context.checkClearBtn();
    assert.equal(button.hidden, hidden);
  }
});

test('모바일 지우기 후 예약된 검색은 최근 검색 목록을 덮어쓰지 않는다', () => {
  const listeners = {};
  const input = { value: '카드', addEventListener: (name, fn) => { listeners[name] = fn; }, focus() {} };
  const clear = { hidden: true, addEventListener: (_, fn) => { listeners.clear = fn; } };
  let pending, filtered = 0, recent = 0;
  const context = vm.createContext({
    document: { getElementById: id => id === 'mobile-card-search' ? input : id === 'mobile-search-clear-btn' ? clear : null },
    window: { addEventListener() {} },
    debounce: fn => value => { pending = () => fn(value); },
    mobileFilterAndShowDropdown() { filtered++; },
    showMobileRecentInDropdown() { recent++; },
  });
  const start = source.indexOf('function initMobileSearchListeners()');
  vm.runInContext(source.match(/^const CARD_SUGGESTION_DEBOUNCE_MS = .+;$/m)[0], context);
  vm.runInContext(source.slice(start, source.indexOf('\n/* ===', start)), context);
  context.initMobileSearchListeners();
  listeners.input({ target: input });
  assert.equal(clear.hidden, false);
  listeners.clear({ preventDefault() {} });
  pending();
  assert.equal(input.value, '');
  assert.equal(clear.hidden, true);
  assert.equal(recent, 1);
  assert.equal(filtered, 0);
});

test('최근 검색 개별 삭제는 선택한 일반·상세 기록만 제거한다', () => {
  const entries = ['과거 검색', { keyword: '합성 카드', searchType: 'name', isTarget: true },
    { keyword: '합성 카드', searchType: 'name', isTarget: false }];
  let saved;
  const context = vm.createContext({
    RECENT_KEY: 'recent',
    localStorage: { getItem: () => JSON.stringify(entries), setItem: (_, value) => { saved = JSON.parse(value); } },
  });
  const start = source.indexOf('function deleteRecentItem(');
  vm.runInContext(source.slice(start, source.indexOf('\nfunction getLocalTheme', start)), context);
  context.deleteRecentItem('합성 카드', 'name', true);
  assert.deepEqual(saved, [entries[0], entries[2]]);
  context.deleteRecentItem('과거 검색');
  assert.deepEqual(saved, entries.slice(1));
});

function mobileSearchMotionFixture({ reduced = false } = {}) {
  const classes = new Set();
  const overlay = { hidden: true, offsetHeight: 800,
    classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) } };
  const nav = { inert: false };
  const input = { value: '이전 검색', focus() {} };
  const clear = { hidden: false };
  const dropdown = { classList: { remove() {} } };
  const frames = new Map(), timers = new Map();
  let serial = 0;
  const history = { state: {}, pushState(state) { this.state = state; }, replaceState(state) { this.state = state; }, back() { this.state = {}; } };
  const c = vm.createContext({
    document: {
      getElementById: id => ({ 'mobile-search-overlay': overlay, 'mobile-card-search': input,
        'mobile-search-clear-btn': clear, 'mobile-custom-dropdown': dropdown })[id] || null,
      querySelectorAll: () => [], querySelector: selector => selector === '.app-navi--mobile' ? nav : null,
    },
    history, UIStore: { mode: 'home' }, AppOverlays: { duration: () => reduced ? 0 : 200 },
    showMobileRecentInDropdown() {}, updateActiveNav() {},
    requestAnimationFrame: fn => { const id = ++serial; frames.set(id, fn); return id; },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: (fn, duration) => { const id = ++serial; timers.set(id, { fn, duration }); return id; },
    clearTimeout: id => timers.delete(id),
  });
  const start = source.indexOf('let mobileSearchOpenFrame =');
  const end = source.indexOf('\nfunction appendMobileRecentHistory(', start);
  vm.runInContext(source.slice(start, end), c);
  return { c, overlay, nav, input, clear, history, timers,
    flushFrames() { const tasks = [...frames.values()]; frames.clear(); tasks.forEach(fn => fn()); },
    flushTimers() { const tasks = [...timers.values()]; timers.clear(); tasks.forEach(({ fn }) => fn()); } };
}

test('모바일 검색을 닫는 중 다시 열면 이전 종료가 새 화면과 검색어를 지우지 않는다', () => {
  const f = mobileSearchMotionFixture();
  f.c.openMobileSearch(); f.flushFrames();
  assert.equal(f.overlay.classList.contains('active'), true);
  assert.equal(f.clear.hidden, true);
  const previousEntry = f.history.state.mobileSearchOpen;
  f.c.closeMobileSearch(true);
  assert.equal(f.overlay.hidden, false);
  assert.equal(f.nav.inert, true);
  assert.equal([...f.timers.values()][0].duration, 200);
  f.c.openMobileSearch(); f.flushFrames();
  assert.notEqual(f.history.state.mobileSearchOpen, previousEntry);
  f.input.value = '새 검색';
  f.flushTimers();
  assert.equal(f.overlay.hidden, false);
  assert.equal(f.overlay.classList.contains('active'), true);
  assert.equal(f.input.value, '새 검색');
  assert.equal(f.nav.inert, true);
  f.c.closeMobileSearch(); f.flushTimers();
  assert.equal(f.nav.inert, false);
  assert.equal(f.overlay.hidden, true);
  assert.equal(f.input.value, '');
});

test('모바일 검색이 열림 프레임 전에 닫혀도 뒤늦게 활성화되지 않는다', () => {
  const f = mobileSearchMotionFixture();
  f.c.openMobileSearch(); f.c.closeMobileSearch(true);
  f.flushFrames(); f.flushTimers();
  assert.equal(f.overlay.classList.contains('active'), false);
  assert.equal(f.overlay.hidden, true);
});

test('모바일 검색은 감소된 모션에서 애니메이션 지연 없이 종료한다', () => {
  const f = mobileSearchMotionFixture({ reduced: true });
  f.c.openMobileSearch(); f.flushFrames(); f.c.closeMobileSearch(true);
  assert.equal([...f.timers.values()][0].duration, 0);
  f.flushTimers();
  assert.equal(f.overlay.hidden, true);
});
