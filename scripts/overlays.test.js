const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../public/overlays.js'), 'utf8');

function fixture({ mobile = false, reduced = false } = {}) {
  const events = new Map();
  const element = (names = '') => {
    const classes = new Set(names.split(/\s+/));
    const animations = [];
    const style = { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } };
    return {
      style, animations, dataset: {}, hidden: false, offsetWidth: 400, offsetHeight: 240,
      classList: {
        contains: value => classes.has(value), remove: value => classes.delete(value), add: (...values) => values.forEach(value => classes.add(value)),
        toggle(value, active) { if (active) classes.add(value); else classes.delete(value); },
      },
      animate(frames, options) {
        let resolve, reject;
        const finished = new Promise((yes, no) => { resolve = yes; reject = no; });
        const animation = { frames, options, finished, finish: resolve, cancel: () => reject(new Error('cancelled')) };
        animations.push(animation);
        return animation;
      },
    };
  };
  const html = element(mobile ? 'is-mobile-device' : '');
  html.clientHeight = 800;
  html.clientWidth = 600;
  const document = { documentElement: html, querySelector: () => null, addEventListener: (name, callback) => events.set(name, callback) };
  const window = {
    innerHeight: 800, innerWidth: 600,
    matchMedia: () => ({ matches: reduced }),
    addEventListener: (name, callback) => events.set(name, callback),
    visualViewport: { height: 800, width: 600, offsetTop: 0, offsetLeft: 0, addEventListener: (name, callback) => events.set(`visual-${name}`, callback) },
  };
  const context = vm.createContext({ window, document, setTimeout, clearTimeout,
    getComputedStyle: el => ({ opacity: el.style.opacity ?? '1', transform: 'none' }) });
  vm.runInContext(source, context);
  const calls = [];
  const modal = element('ui-overlay ui-overlay__panel');
  modal.hidden = true;
  const backdrop = element();
  const instance = { el: modal, $overlay: { 0: backdrop, remove: () => calls.push('remove') },
    options: { onOpenEnd: () => calls.push('openEnd'), onCloseEnd: () => calls.push('closeEnd') } };
  window.AppOverlays.installModal(instance);
  const flush = async (...elements) => {
    elements.forEach(el => el.animations.at(-1)?.finish());
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  };
  return { api: window.AppOverlays, window, document, html, events, element, modal, backdrop, instance, calls, flush };
}

test('모달과 배경막의 공통 전환이 끝난 후 종료 콜백을 한 번 호출한다', async () => {
  const f = fixture();
  f.instance._animateIn();
  assert.equal(f.modal.hidden, false);
  assert.equal(f.modal.classList.contains('ui-overlay--modal'), true);
  assert.equal(f.modal.animations[0].options.duration, 200);
  assert.equal(f.modal.animations[0].options.easing, 'ease');
  assert.equal(f.backdrop.classList.contains('color-backdrop-navi'), true);
  assert.deepEqual(Array.from(f.backdrop.animations[0].frames, frame => frame.opacity), [0, 1]);
  await f.flush(f.modal, f.backdrop);
  assert.equal(f.backdrop.classList.contains('active'), true);
  assert.equal(f.backdrop.style.opacity, undefined);
  assert.deepEqual(f.calls, ['openEnd']);
  f.instance._animateOut();
  assert.equal(f.modal.hidden, false, '종료 전에는 공통 수명주기가 잠금을 계속 소유한다');
  await f.flush(f.modal, f.backdrop);
  assert.equal(f.backdrop.classList.contains('active'), false);
  assert.equal(f.modal.hidden, true);
  assert.deepEqual(f.calls, ['openEnd', 'remove', 'closeEnd']);
});

test('닫힘 도중 다시 열면 이전 종료가 패널을 숨기거나 closeEnd를 실행하지 않는다', async () => {
  const f = fixture();
  f.instance._animateIn(); await f.flush(f.modal, f.backdrop);
  f.instance._animateOut();
  const stale = [f.modal.animations.at(-1), f.backdrop.animations.at(-1)];
  f.instance._animateIn();
  stale.forEach(animation => animation.finish());
  await f.flush(f.modal, f.backdrop);
  assert.equal(f.modal.hidden, false);
  assert.equal(f.modal.style.opacity, undefined);
  assert.deepEqual(f.calls, ['openEnd', 'openEnd']);
});

test('모바일 모달은 시트 외곽·그림자를 선택하고 감소된 모션에서는 즉시 끝난다', () => {
  const f = fixture({ mobile: true, reduced: true });
  f.instance._animateIn();
  assert.equal(f.modal.classList.contains('ui-overlay--sheet'), true);
  assert.equal(f.modal.classList.contains('shadow-mobile-sheet'), true);
  assert.equal(f.modal.classList.contains('shadow-modal'), false);
  assert.equal(f.modal.animations.length, 0);
  f.instance._animateOut();
  assert.equal(f.modal.hidden, true);
  assert.deepEqual(f.calls, ['openEnd', 'remove', 'closeEnd']);
});

test('CSS 표시 모달은 종료까지 배치하고 재열기 뒤 이전 숨김을 무시한다', async () => {
  const f = fixture();
  assert.equal(f.modal.hidden, true);
  f.instance._animateIn(); await f.flush(f.modal, f.backdrop);
  f.instance._animateOut();
  assert.equal(f.modal.hidden, false);
  f.instance._animateIn(); await f.flush(f.modal, f.backdrop);
  assert.equal(f.modal.hidden, false);
  assert.deepEqual(f.calls, ['openEnd', 'openEnd']);
  f.instance._animateOut(); await f.flush(f.modal, f.backdrop);
  assert.equal(f.modal.hidden, true);
  assert.equal(f.modal.style.display, undefined);
  assert.equal(f.modal.style.opacity, undefined);
  assert.deepEqual(f.calls, ['openEnd', 'openEnd', 'remove', 'closeEnd']);
});

test('키보드의 visualViewport 변화는 공통 가용 높이와 상단 위치에 반영된다', () => {
  const f = fixture();
  f.window.visualViewport.height = 320;
  f.window.visualViewport.offsetTop = 60;
  f.events.get('visual-resize')();
  assert.equal(f.html.style['--overlay-viewport-height'], '320px');
  assert.equal(f.html.style['--overlay-viewport-top'], '60px');
});

test('모바일 입력 셸만 키보드 높이 급변을 보간하고 연속 프레임과 회전은 바로 반영한다', () => {
  const f = fixture({ mobile: true });
  const shell = f.element('ui-input-shell active');
  shell.getBoundingClientRect = () => ({ height: 800, top: 0 });
  f.document.querySelector = selector => selector.includes('.ui-input-shell') ? shell : null;
  const resize = height => {
    f.window.visualViewport.height = height;
    f.events.get('visual-resize')();
  };
  resize(480);
  assert.equal(shell.animations[0].frames[0].height, '800px');
  assert.equal(shell.animations[0].options.duration, 300);
  shell.animations[0].onfinish();
  resize(800);
  assert.equal(shell.animations[1].options.duration, 300);
  assert.equal(shell.animations[1].options.easing, 'ease-out');
  shell.animations[1].onfinish();
  for (let height = 780; height >= 480; height -= 20) resize(height);
  f.html.clientHeight = 600;
  f.html.clientWidth = 800;
  resize(600);
  assert.equal(shell.animations.length, 2);
  assert.equal(f.html.style['--overlay-viewport-height'], '600px');
});

test('포커스 직후 상승을 시작하고 실측값으로 위치와 속도를 이어서 목표를 바꾼다', () => {
  const f = fixture({ mobile: true });
  const shell = f.element('ui-input-shell active');
  shell.getBoundingClientRect = () => ({ height: 800, top: 0 });
  let now = 0, frame, timeout;
  Object.assign(f.window, {
    performance: { now: () => now },
    requestAnimationFrame(callback) { frame = callback; return 1; },
    cancelAnimationFrame() { frame = null; },
    setTimeout(callback) { timeout = callback; return 1; },
    clearTimeout() { timeout = null; },
  });
  const focus = () => f.events.get('focusin')({ target: { closest: () => shell, matches: () => true } });
  const tick = time => { frame(now = time); return parseFloat(shell.style.height); };
  const measure = height => {
    f.window.visualViewport.height = height;
    f.events.get('visual-resize')();
  };
  focus();
  const before = tick(149);
  assert.equal(tick(150), 660);
  measure(460);
  assert.equal(shell.style.height, '660px');
  assert.ok(Math.abs((before - 660) - (660 - tick(151))) < 0.02);
  assert.equal(timeout, null);
  tick(300);
  assert.equal(shell.style.height, undefined);
  assert.equal(f.html.style['--overlay-viewport-height'], '460px');

  f.window.visualViewport.height = 800;
  focus();
  assert.equal(tick(600), 520);
  now = 650;
  measure(490);
  assert.equal(tick(695), 505);
  tick(740);
  assert.equal(shell.style.height, undefined);
});

test('키보드 실측 높이는 종류와 화면 방향별로 구분하고 연속 변경 중간값은 저장하지 않는다', () => {
  const f = fixture({ mobile: true });
  const shell = f.element('ui-input-shell active');
  shell.getBoundingClientRect = () => ({ height: f.html.clientHeight, top: 0 });
  let now = 0, frame;
  const timers = new Map();
  Object.assign(f.window, {
    performance: { now: () => now },
    requestAnimationFrame(callback) { frame = callback; return 1; },
    cancelAnimationFrame() { frame = null; },
    setTimeout(callback, ms) { timers.set(ms, callback); return ms; },
    clearTimeout(ms) { timers.delete(ms); },
  });
  const resize = height => {
    f.window.visualViewport.height = height;
    f.events.get('visual-resize')();
  };
  function open(inputMode, expected, actual) {
    const target = { inputMode, closest: () => shell, matches: () => true };
    f.document.activeElement = target;
    f.window.visualViewport.height = f.html.clientHeight;
    f.events.get('focusin')({ target });
    frame(now += 300);
    assert.equal(parseFloat(shell.style.height), expected);
    resize(actual + 30);
    resize(actual);
    timers.get(80)();
    if (frame) frame(now += 100);
    assert.equal(shell.style.height, undefined);
  }
  open('numeric', 520, 450);
  open('numeric', 450, 470);
  open('text', 520, 410);
  open('numeric', 470, 470);
  open('text', 410, 410);
  f.html.clientWidth = 900;
  resize(800);
  open('numeric', 520, 500);
  open('numeric', 500, 500);
  f.html.clientWidth = 600;
  resize(800);
  open('numeric', 470, 470);
});

test('수량은 즉시 포커스하고 마지막 이동 후에만 전체 선택한다', async () => {
  for (const action of ['close', 'input', 'pointerdown', 'blur', 'retarget', 'normal', 'reduced']) {
    const f = fixture({ mobile: true, reduced: action === 'reduced' });
    const panel = f.element('qty-overlay-content');
    panel.closest = () => null;
    const calls = [];
    const input = Object.assign(new EventTarget(), {
      id: 'qty-inline-input', type: 'number', value: '4', closest: () => panel,
      focus() {
        f.document.activeElement = input;
        calls.push('focus');
        f.events.get('focusin')({ target: input });
      },
      select() { calls.push('select'); },
    });
    Object.assign(f.window, { performance: { now: () => 0 }, setTimeout() {}, clearTimeout() {} });
    const transition = () => {
      const motion = panel.animate([], {});
      motion.transitionProperty = 'transform';
      panel.getAnimations = () => [motion];
      return motion;
    };
    const motion = action === 'reduced' ? null : transition();
    const entry = f.api.startQuantityEntry(input);
    assert.deepEqual(calls, motion ? ['focus'] : ['focus', 'select']);
    assert.equal(input.value, motion ? '' : '4');
    assert.equal(input.placeholder, motion ? '4' : '');
    if (action === 'close') f.api.endQuantityEntry();
    if (action === 'input') input.value += '2';
    if (['input', 'pointerdown', 'blur'].includes(action)) input.dispatchEvent(new Event(action));
    if (action === 'retarget') {
      const replacement = transition();
      motion.cancel();
      await Promise.resolve();
      await Promise.resolve();
      assert.deepEqual(calls, ['focus']);
      replacement.finish();
    } else motion?.finish();
    await entry;
    if (!['close', 'blur'].includes(action)) {
      assert.equal(input.value, action === 'input' ? '2' : '4');
      assert.equal(input.placeholder, '');
    }
    const select = ['retarget', 'normal', 'reduced'].includes(action);
    assert.deepEqual(calls, select ? ['focus', 'select'] : ['focus']);
  }
});

test('수량은 배경막 높이를 바꾸지 않고 연속 알림의 마지막 가시 영역에 맞춰 패널만 옮긴다', () => {
  const f = fixture({ mobile: true });
  const panel = f.element('qty-overlay-content');
  const target = { id: 'qty-inline-input', type: 'number', matches: () => true, closest: () => panel };
  f.document.activeElement = target;
  const timers = new Map();
  Object.assign(f.window, {
    performance: { now: () => 0 },
    setTimeout(callback, ms) { timers.set(ms, callback); return ms; },
    clearTimeout(ms) { timers.delete(ms); },
    requestAnimationFrame(callback) { callback(); },
  });
  f.events.get('focusin')({ target });
  assert.equal(panel.style['--qty-y'], '-280px');
  for (const height of [650, 525, 420]) {
    Object.assign(f.window.visualViewport, { height, offsetTop: 20 });
    f.events.get('visual-resize')();
    assert.equal(panel.style['--qty-y'], '-280px');
  }
  assert.equal(timers.has(500), false);
  timers.get(45)();
  assert.equal(panel.style['--qty-y'], '-360px');
  assert.equal(panel.style.height, undefined);
  f.document.activeElement = null;
  f.events.get('focusout')({ target });
  assert.equal(panel.style['--qty-y'], '0px');
  assert.equal(panel.style['--qty-motion'], '300ms');
});

test('입력 셸은 포커스 이동을 구별하고 지연된 키보드 복원 신호 전에 한 번만 하강한다', () => {
  const f = fixture({ mobile: true });
  const shell = f.element('ui-input-shell active');
  shell.matches = () => true;
  shell.getBoundingClientRect = () => ({ height: 480, top: 15 });
  const target = { closest: () => shell, matches: () => true };
  let frame;
  f.window.requestAnimationFrame = callback => { frame = callback; };
  const resize = height => {
    f.window.visualViewport.height = height;
    f.events.get('visual-resize')();
  };
  resize(480);
  f.events.get('focusout')({ target });
  f.document.activeElement = target;
  frame();
  assert.equal(shell.animations.length, 0);
  f.document.activeElement = null;
  f.events.get('focusout')({ target });
  frame();
  assert.ok(shell.classList.contains('is-keyboard-closing'));
  assert.equal(shell.animations[0].frames[0].height, '480px');
  assert.equal(shell.animations[0].options.duration, 300);
  assert.equal(f.html.style['--overlay-viewport-height'], '480px');
  resize(530);
  resize(800);
  assert.equal(shell.classList.contains('is-keyboard-closing'), false);
  assert.equal(shell.animations.length, 1);
});

test('입력 시트는 키보드와 입력 레이어가 모두 닫힌 뒤에만 화면 높이를 다시 따른다', () => {
  const f = fixture({ mobile: true });
  f.html.clientHeight = 800;
  const sheet = f.element('ui-overlay--sheet');
  sheet.isConnected = true;
  const trigger = { closest: () => sheet };
  const overlay = f.element();
  const covered = () => sheet.classList.contains('is-under-input');
  f.api.coverInputSheet(overlay, trigger);
  f.window.visualViewport.height = 400;
  f.events.get('visual-resize')();
  assert.equal(f.html.style['--overlay-viewport-height'], '400px');
  overlay.hidden = true;
  f.api.releaseInputSheets();
  assert.ok(covered());

  // 복원 중 다른 입력을 열면 앞선 닫기 처리가 새 입력의 보호를 풀지 않는다.
  const next = f.element();
  f.api.coverInputSheet(next, trigger);
  f.window.visualViewport.height = 800;
  f.events.get('visual-resize')();
  assert.ok(covered());
  next.hidden = true;
  f.api.releaseInputSheets();
  assert.ok(!covered());

  overlay.hidden = false;
  f.api.coverInputSheet(overlay, trigger);
  f.window.visualViewport.height = 420;
  overlay.hidden = true;
  f.api.releaseInputSheets();
  assert.ok(covered());
  f.html.clientHeight = f.window.visualViewport.height = 390;
  f.events.get('visual-resize')();
  assert.ok(!covered());
});

test('화면 경계의 팝업은 앵커 위에 배치되고 마지막 닫힘만 제거 콜백을 실행한다', async () => {
  const f = fixture();
  const panel = f.element('ui-overlay--popup');
  const trigger = { getBoundingClientRect: () => ({ left: 550, top: 700, bottom: 730 }) };
  let removed = 0;
  f.api.openPopup(panel, trigger);
  assert.equal(panel.style.left, '184px');
  assert.equal(panel.style.top, '452px');
  await f.flush(panel);
  f.api.closePopup(panel, () => removed++);
  assert.equal(panel.inert, true);
  f.api.openPopup(panel, trigger);
  await f.flush(panel);
  assert.equal(panel.inert, false);
  assert.equal(panel.hidden, false);
  assert.notEqual(panel.style.display, 'none');
  assert.equal(removed, 0);
  f.api.closePopup(panel, () => removed++);
  await f.flush(panel);
  assert.equal(panel.hidden, true);
  assert.equal(panel.style.display, undefined);
  assert.equal(removed, 1);
});

test('더보기 팝업은 창 크기가 바뀌어도 버튼 우측 경계와 화면 여백을 지킨다', () => {
  const f = fixture({ reduced: true });
  const panel = f.element('ui-overlay--popup');
  panel.getBoundingClientRect = () => ({ width: 108.25 });
  let right = 545.5;
  const trigger = { getBoundingClientRect: () => ({ left: right - 40, right, top: 80, bottom: 120 }) };
  f.api.openPopup(panel, trigger, { rightBoundary: trigger });
  assert.equal(panel.style.left, '437.25px');
  assert.equal(panel.style.top, '128px');
  right = 600;
  f.events.get('resize')();
  assert.equal(panel.style.left, '475.75px');
});

test('CSS 기본 불투명도를 사용하는 팝업은 전환 뒤 인라인 opacity를 남기지 않는다', async () => {
  const f = fixture();
  const panel = f.element('ui-overlay--popup');
  f.api.openPopup(panel); await f.flush(panel);
  assert.equal(panel.style.opacity, undefined);
  f.api.closePopup(panel); await f.flush(panel);
  assert.equal(panel.hidden, true);
  assert.equal(panel.style.opacity, undefined);
});


test('스크롤 시 열린 팝업의 앵커를 다시 따라가고 제거된 팝업은 재배치하지 않는다', () => {
  const f = fixture({ reduced: true });
  const panel = f.element('ui-overlay--popup');
  let bottom = 120;
  const trigger = { getBoundingClientRect: () => ({ left: 40, top: bottom - 30, bottom }) };
  f.api.openPopup(panel, trigger);
  assert.equal(panel.style.top, '128px');
  bottom = 70; f.events.get('scroll')();
  assert.equal(panel.style.top, '78px');
  panel.isConnected = false;
  bottom = 40; f.events.get('scroll')();
  assert.equal(panel.style.top, '78px');
});

function sizeFixture({ reduced = false, popup = false, entering = false } = {}) {
  let mutationCallback, resizeCallback;
  const observed = new Set();
  const animations = [];
  const panel = {
    nodeType: 1, isConnected: true, height: 400, width: 600, hidden: false, activeAnimation: null,
    matches: selector => selector === '.ui-overlay__panel' || selector.includes(popup ? '.ui-overlay--popup' : '.ui-overlay--modal'),
    closest: selector => selector.includes('.ui-overlay__panel') ? panel : panel.hidden ? panel : null,
    contains: node => node === panel || node === body,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ height: panel.activeAnimation?.currentHeight ?? (panel.hidden ? 0 : panel.height), width: panel.width }),
    animate(frames, options) {
      let finish, reject;
      const animation = { frames, options, currentHeight: parseFloat(frames[0].height), cancelled: false,
        finished: new Promise((yes, no) => { finish = yes; reject = no; }),
        finish() { if (panel.activeAnimation === animation) panel.activeAnimation = null; finish(); },
        cancel() { this.cancelled = true; if (panel.activeAnimation === animation) panel.activeAnimation = null; reject(new Error('cancelled')); },
      };
      panel.activeAnimation = animation;
      animations.push(animation);
      return animation;
    },
  };
  const body = { nodeType: 1, closest: selector => selector.includes('.ui-overlay__panel') ? panel : null, contains: () => false };
  const window = {
    innerHeight: 800, matchMedia: () => ({ matches: reduced }), addEventListener() {},
    ResizeObserver: class { constructor(callback) { resizeCallback = callback; } observe(el) { observed.add(el); } unobserve(el) { observed.delete(el); } },
    MutationObserver: class { constructor(callback) { mutationCallback = callback; } observe() {} disconnect() {} },
  };
  const document = { documentElement: { style: { setProperty() {} }, hasAttribute: name => entering && name === 'data-entering' }, querySelectorAll: () => [panel], addEventListener() {} };
  vm.runInNewContext(source, { window, document, setTimeout, clearTimeout });
  const change = height => { panel.height = height; mutationCallback([{ type: 'childList', target: body, addedNodes: [] }]); };
  const resize = () => resizeCallback([{ target: panel }]);
  const flush = async () => { animations.at(-1)?.finish(); await Promise.resolve(); await Promise.resolve(); };
  return { panel, animations, change, resize, flush, observed, mutationCallback, api:window.AppOverlays,
    ready() { entering = false; mutationCallback([]); } };
}

test('진입 중 패널 변경을 합치고 확정된 높이부터 기존 전환을 시작한다', async () => {
  const f = sizeFixture({ entering: true });
  f.change(510);
  f.change(560);
  assert.equal(f.observed.size, 0);
  f.ready();
  assert.ok(f.observed.has(f.panel));
  assert.equal(f.animations.length, 0);
  f.change(600);
  assert.equal(f.animations[0].frames[0].height, '560px');
  assert.equal(f.animations[0].frames[1].height, '600px');
  assert.equal(f.animations[0].options.duration, 200);
  await f.flush();
});

test('수량 휠 내부 변경은 측정을 건너뛰고 패널 자체의 크기 변경은 감지한다', () => {
  const f = sizeFixture();
  let reads = 0;
  const rect = f.panel.getBoundingClientRect;
  f.panel.getBoundingClientRect = () => { reads++; return rect(); };
  const digit = { nodeType: 1, closest: selector => selector === '.qty-scroll-picker' ? digit : f.panel };
  f.mutationCallback([
    { type: 'attributes', target: digit, attributeName: 'class' },
    { type: 'characterData', target: { nodeType: 3, parentElement: digit } },
    { type: 'childList', target: digit, addedNodes: [] },
  ]);
  assert.equal(reads, 0);
  f.panel.height = 310;
  f.resize();
  assert.ok(reads > 0);
  assert.equal(f.animations[0].frames[1].height, '310px');
});

test('명시적으로 내용 전환을 요청한 팝업만 공통 높이 애니메이션을 사용한다', async () => {
  const f = sizeFixture({ popup:true });
  f.change(260);
  assert.equal(f.animations.length, 0);
  f.api.updatePopup(f.panel, () => { f.panel.height = 600; });
  assert.equal(f.animations[0].frames[0].height, '260px');
  assert.equal(f.animations[0].frames[1].height, '600px');
  assert.equal(f.animations[0].options.duration, 200);
  await f.flush();
  f.api.updatePopup(f.panel, () => { f.panel.height = 220; });
  assert.equal(f.animations[1].frames[0].height, '600px');
  assert.equal(f.animations[1].frames[1].height, '220px');
  await f.flush();
});

test('팝업 내용 전환도 감소된 모션에서는 즉시 높이를 반영한다', () => {
  const f = sizeFixture({ popup:true, reduced:true });
  f.api.updatePopup(f.panel, () => { f.panel.height = 220; });
  assert.equal(f.animations.length, 0);
  assert.equal(f.panel.height, 220);
});

test('패널 내용의 확대·축소는 200ms로 전환하고 자연 높이로 돌아온다', async () => {
  const f = sizeFixture();
  f.change(700);
  assert.equal(f.animations[0].frames[0].height, '400px');
  assert.equal(f.animations[0].frames[1].height, '700px');
  assert.equal(f.animations[0].options.duration, 200);
  assert.equal(f.animations[0].options.easing, 'ease');
  assert.equal(f.animations[0].options.fill, undefined, '완료 후 고정 높이를 남기지 않는다');
  await f.flush();
  f.change(260);
  assert.equal(f.animations[1].frames[0].height, '700px');
  assert.equal(f.animations[1].frames[1].height, '260px');
  await f.flush(); f.resize();
  assert.equal(f.animations.length, 2, '관찰자의 후속 알림은 중복 전환하지 않는다');
});

test('높이 전환 중 새 내용은 현재 보이는 높이에서 이어지고 늦은 완료는 무시한다', async () => {
  const f = sizeFixture();
  f.change(700);
  const previous = f.animations[0];
  previous.currentHeight = 510;
  f.resize();
  assert.equal(f.animations.length, 1, '애니메이션 중간 높이는 자연 높이 변경으로 처리하지 않는다');
  f.change(300);
  assert.equal(previous.cancelled, true);
  assert.equal(f.animations[1].frames[0].height, '510px');
  assert.equal(f.animations[1].frames[1].height, '300px');
  previous.finish(); await Promise.resolve();
  assert.equal(f.panel.activeAnimation, f.animations[1]);
  await f.flush();
  assert.equal(f.panel.activeAnimation, null);
});

test('감소된 모션·최초 표시·너비 변경은 높이 전환 없이 배치한다', () => {
  const reduced = sizeFixture({ reduced: true });
  reduced.change(600); assert.equal(reduced.animations.length, 0);
  const f = sizeFixture();
  f.panel.hidden = true; f.resize();
  f.panel.hidden = false; f.change(300);
  assert.equal(f.animations.length, 0);
  f.panel.width = 390; f.change(500);
  assert.equal(f.animations.length, 0, '반응형 너비 변경은 이전 너비의 높이와 섞지 않는다');
});

test('패널 종료·DOM 제거는 높이 전환을 취소하고 관찰도 해제한다', async () => {
  const f = sizeFixture();
  f.change(600);
  f.panel.hidden = true; f.change(240);
  assert.equal(f.animations[0].cancelled, true);
  assert.equal(f.animations.length, 1);
  f.panel.isConnected = false;
  f.mutationCallback([{ type: 'childList', target: { nodeType: 1, closest: () => null }, addedNodes: [] }]);
  assert.equal(f.observed.has(f.panel), false);
  await Promise.resolve();
});

test('나중에 추가한 시트도 관찰하되 팝업은 높이 전환 대상에서 제외한다', () => {
  const f = sizeFixture();
  let height = 260, sheet = true;
  const animations = [];
  const dynamic = {
    nodeType: 1, isConnected: true,
    contains: node => node === dynamic,
    matches: selector => selector.includes('.ui-overlay__panel') || (sheet && selector.includes('.ui-overlay--sheet')),
    closest: selector => selector.includes('.ui-overlay__panel') ? dynamic : null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ height, width: 375 }),
    animate(frames) {
      animations.push(frames);
      return { cancel() {}, finished: Promise.resolve() };
    },
  };
  f.mutationCallback([{ type: 'childList', target: { nodeType: 1, closest: () => null }, addedNodes: [dynamic] }]);
  assert.equal(f.observed.has(dynamic), true);
  height = 440;
  f.mutationCallback([{ type: 'childList', target: dynamic, addedNodes: [] }]);
  assert.equal(animations[0][0].height, '260px');
  assert.equal(animations[0][1].height, '440px');
  sheet = false; height = 300;
  f.mutationCallback([{ type: 'attributes', target: dynamic }]);
  assert.equal(animations.length, 1, '모바일 시트에서 데스크톱 팝업으로 바뀌면 전환을 멈춘다');
});
