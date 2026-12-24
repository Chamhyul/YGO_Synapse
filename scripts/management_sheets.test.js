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

function fixture() {
  const document = { activeElement: null };
  function matches(node, selector) {
    return selector.split(',').some(part => {
      part = part.trim();
      if ([...part.matchAll(/:not\(([^)]+)\)/g)].some(([, excluded]) => matches(node, excluded))) return false;
      part = part.replace(/:not\([^)]+\)/g, '');
      const id = part.match(/#([\w-]+)/)?.[1], tag = part.match(/^[a-z]+/)?.[0];
      return (!id || node.id === id) && (!tag || node.tagName === tag)
        && [...part.matchAll(/\.([\w-]+)/g)].every(([, name]) => node.classList.contains(name))
        && [...part.matchAll(/\[([\w-]+)(?:(\^?=)"([^"]*)")?\]/g)].every(([, name, operator, value]) => {
          const actual = node.getAttribute(name);
          return actual !== null && (!operator || (operator === '^=' ? actual.startsWith(value) : actual === value));
        });
    });
  }
  function element(id = '', className = '', parent = null, tagName = 'div') {
    const attrs = new Map(), classes = new Set(className.split(/\s+/).filter(Boolean));
    const node = {
      tagName, parentNode: null, children: [], style: { setProperty(key, value) { this[key] = value; } }, dataset: {}, value: '', disabled: false,
      offsetHeight: 400, offsetTop: 100, clientHeight: 100, scrollTop: 0,
      classList: {
        contains: name => classes.has(name),
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        toggle(name, force = !classes.has(name)) { if (force) classes.add(name); else classes.delete(name); },
      },
      get id() { return attrs.get('id') || ''; }, set id(value) { attrs.set('id', value); },
      firstChild: null,
      get textContent() { return this.firstChild?.data ?? ''; },
      set textContent(value) { this.firstChild = { data: String(value) }; },
      get className() { return [...classes].join(' '); },
      set className(value) { classes.clear(); value.split(/\s+/).filter(Boolean).forEach(name => classes.add(name)); },
      get innerHTML() { return ''; },
      set innerHTML(value) { for (const child of this.children) child.parentNode = null; this.children = []; },
      get inert() { return attrs.has('inert'); },
      set inert(value) { if (value) attrs.set('inert', ''); else attrs.delete('inert'); },
      get hidden() { return attrs.has('hidden'); },
      set hidden(value) { if (value) attrs.set('hidden', ''); else attrs.delete('hidden'); },
      get isConnected() { return document.documentElement?.contains(this) || false; },
      get parentElement() { return this.parentNode; },
      get tabIndex() { return attrs.has('tabindex') ? Number(attrs.get('tabindex')) : ['button', 'input', 'select', 'textarea'].includes(tagName) ? 0 : -1; },
      set tabIndex(value) { attrs.set('tabindex', String(value)); },
      setAttribute(name, value) {
        if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(value);
        else attrs.set(name, String(value));
      },
      getAttribute(name) {
        const value = name.startsWith('data-') ? this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] : attrs.get(name);
        return value == null ? null : String(value);
      },
      hasAttribute(name) { return this.getAttribute(name) !== null; },
      removeAttribute: name => attrs.delete(name),
      contains(target) { for (; target; target = target.parentNode) if (target === this) return true; return false; },
      closest(selector) { for (let node = this; node; node = node.parentNode) if (matches(node, selector)) return node; return null; },
      matches(selector) { return matches(this, selector); },
      querySelectorAll(selector) { return this.children.flatMap(child => [...(matches(child, selector) ? [child] : []), ...child.querySelectorAll(selector)]); },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
      appendChild(child) {
        if (child.parentNode) child.parentNode.children = child.parentNode.children.filter(node => node !== child);
        child.parentNode = this; this.children.push(child); return child;
      },
      getClientRects() {
        for (let node = this; node; node = node.parentNode) if (node.style.display === 'none' || node.hasAttribute('hidden')) return [];
        return [{}];
      },
      focus() { if (this.isConnected && !this.disabled && !this.closest('[inert], [hidden]') && this.getClientRects().length) document.activeElement = this; },
      blur() { if (document.activeElement === this) document.activeElement = document.body; this.onblur?.(); },
      remove() { const rows = this.parentNode.children; rows.splice(rows.indexOf(this), 1); this.parentNode = null; },
      click() { this.onclick?.({target:this}); this.parentNode?.onclick?.({target:this}); }, select() {}, addEventListener() {},
    };
    if (id) node.id = id;
    parent?.appendChild(node);
    return node;
  }
  document.documentElement = element('html', 'is-mobile-device');
  document.body = element('body', '', document.documentElement, 'body');
  document.activeElement = document.body;
  document.getElementById = id => document.documentElement.querySelector(`#${id}`);
  document.querySelectorAll = selector => document.documentElement.querySelectorAll(selector);
  document.querySelector = selector => document.querySelectorAll(selector)[0] || null;
  document.createElement = tag => element('', '', null, tag);
  document.addEventListener = () => {};
  const main = element('main', 'app-page-content', document.body), footer = element('main-footer', '', document.body);
  const trigger = element('edit-trigger', '', main, 'button');
  const lists = {};
  for (const mode of ['general', 'move', 'discard']) lists[mode] = element(`mobile-cards-list-${mode}`, '', main);
  const entry = element('mobile-entry-bottom-sheet', 'mobile-bottom-sheet', document.body);
  const fieldsContainer = element('sheet-fields-container', '', entry);
  for (const id of ['sheet-prev-btn', 'sheet-next-btn', 'sheet-card-progress']) element(id, '', entry, id === 'sheet-card-progress' ? 'span' : 'button');
  const backdrop = element('bottom-sheet-overlay', '', document.body);
  const inputSheet = element('mobile-sheet-input-overlay', '', document.body);
  const overlayInput = element('overlay-search-input', '', inputSheet, 'input');
  element('overlay-clear-btn', '', inputSheet, 'button');
  element('overlay-suggestions-list', '', inputSheet);
  const qty = element('mobile-sheet-qty-overlay', '', document.body);
  const qtyContent = element('qty-content', 'qty-overlay-content', qty);
  const picker = element('qty-picker-scroll-area', '', qtyContent);
  element('qty-wheel-face', 'qty-wheel-face', qtyContent);
  const qtyInline = element('qty-inline-input', '', qtyContent, 'input');
  for (const id of ['qty-reset-btn', 'qty-check-btn']) element(id, '', qtyContent, 'button');
  const dropdown = element('mobile-sheet-dropdown-select', 'mobile-bottom-sheet', document.body);
  const dropdownBackdrop = element('sheet-dropdown-overlay', '', document.body);
  for (const el of [entry, backdrop, inputSheet, qty, dropdown, dropdownBackdrop, qtyInline]) el.hidden = true;
  for (const el of [entry, inputSheet, qty, dropdown]) {
    el.tabIndex = -1;
    el.dataset.sheetDisplay = 'css';
  }

  let frameId = 0, timerId = 0;
  const frames = new Map(), timers = new Map(), cancelledFrames = new Set(), cancelledTimers = new Set();
  const calls = { displays: [], suggestions: [], renders: 0, illustrationClose: 0 };
  const c = vm.createContext({
    document, console, UIStore: { mode: 'add' },
    IllustrationPicker: { close() { calls.illustrationClose++; } },
    getDesktopCardData: row => ({ name: '카드', qty: '2' }), restoreDesktopDropdownOptions() {},
    updateBottomSheetClearButtons() {}, updateSheetDropdownState() {}, showOverlaySuggestions: query => calls.suggestions.push(query),
    updateMobileCardDisplay: row => calls.displays.push(row),
    renderMobileCards: () => calls.renders++,
    requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
    cancelAnimationFrame: id => cancelledFrames.add(id),
    setTimeout(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
    clearTimeout: id => cancelledTimers.add(id),
  });
  const variables = ['modalStates', 'modalAfterOpen', 'modalBackgroundSnapshot', 'modalReturnFocus', 'sheetAnimationStates',
    'currentEditingRowIndex', 'currentEditingRow', 'activeOverlayType', 'mobileAutoLocationOverlay',
    'packOverlaySelect', 'packOverlayLastSuggestions', 'registrationOverlayLastSuggestions', 'qtyDigitStyles', 'qtyPickerSelectedVal'];
  const declarations = variables.map(name => {
    const declaration = source.match(new RegExp(`^(?:let|const) ${name} = .*$`, 'm'))?.[0];
    if (!declaration) throw new Error(`상태 선언 추출 실패: ${name}`);
    return declaration;
  });
  vm.runInContext(declarations.join('\n') + '\n' + [
    'getModalBackgroundTargets', 'syncModalLayers', 'beginModalLifecycle', 'beginModalClose', 'focusModalReturnTarget', 'finishModalLifecycle',
    'isManagedSheetOpen', 'resetSheetAnimation', 'openManagedSheet', 'closeManagedSheet', 'getActiveMobileListContainer', 'returnEditingFields',
    'closeEntrySheetChildren', 'handleManagedSheetKeydown', 'getQueryTarget',
    'renderEntrySheet', 'openEditBottomSheet', 'closeEntryBottomSheet', 'openSheetOverlay', 'openSheetInputOverlay', 'closeSheetOverlay', 'closeSheetDropdownSelect',
    'activeQtyInput', 'getCurrentMaxQty', 'setQtyPickerItemSelected', 'updateQtySelection', 'openQtyOverlay', 'closeQtyOverlay', 'renderQtyWheel', 'handleQtyPickerScroll', 'selectQtyFromPicker',
    'startQtyInlineInput', 'finishQtyInlineInput',
  ].map(functionSource).join('\n'), c);
  const flushFrames = () => { for (const [id, fn] of [...frames]) { frames.delete(id); if (!cancelledFrames.has(id)) fn(); } };
  const flushTimers = () => { for (const [id, timer] of [...timers].sort((a, b) => a[1].delay - b[1].delay)) { timers.delete(id); if (!cancelledTimers.has(id)) timer.fn(); } };
  const makeRow = (mode = 'general', max = '7') => {
    const index = lists[mode].children.length;
    const row = element('', 'mobile-info-card', lists[mode]);
    row.dataset.index = String(index);
    row.dataset.cardData = '{"name":"카드"}'; row.dataset.searchMode = 'name';
    const fields = element('', 'mobile-card-fields', row);
    const inputs = {};
    for (const field of ['name', 'no', 'illust', 'rare', 'loc', 'to', 'qty']) {
      const wrap = element('', 'sheet-input-box custom-select-wrapper', fields);
      wrap.dataset.fieldWrap = field;
      const prefix = mode === 'move' ? 'move' : mode === 'discard' ? 'discard' : 'page';
      const input = element('', `${prefix}-card-${field}`, wrap, 'input');
      input.hidden = true;
      element('', 'sheet-field-button', wrap, 'button');
      input.dataset.field = field; input.dataset.lockedForName = 'true'; input.dataset.errorRetry = 'true'; input.dataset.prevCardNo = 'old';
      input.value = field === 'qty' ? '2' : field === 'name' ? '카드' : '';
      if (field === 'qty') input.setAttribute('max', max);
      inputs[field] = input;
    }
    fields.hidden = true;
    return { row, fields, inputs };
  };
  return { c, document, element, main, footer, trigger, lists, entry, backdrop, inputSheet, overlayInput, qty, picker, qtyInline,
    dropdown, fieldsContainer, makeRow, frames, timers, cancelledFrames, cancelledTimers, flushFrames, flushTimers, calls };
}

test('모바일 마지막 시트가 닫힐 때만 내비게이션을 먼저 복원하고 배경 잠금은 유지한다', () => {
  const f = fixture();
  const classes = f.document.documentElement.classList;
  f.entry.classList.add('ui-overlay--sheet');
  f.dropdown.classList.add('ui-overlay--sheet');
  f.c.openManagedSheet(f.entry);
  f.c.openManagedSheet(f.dropdown);
  f.flushFrames();
  f.c.closeManagedSheet(f.dropdown);
  assert.equal(classes.contains('last-sheet-closing'), false);
  f.flushTimers();
  f.c.closeManagedSheet(f.entry);
  assert.equal(classes.contains('last-sheet-closing'), true);
  assert.equal(classes.contains('modal-open'), true);
  assert.equal(f.main.inert, true);
  f.c.openManagedSheet(f.entry);
  assert.equal(classes.contains('last-sheet-closing'), false);
  f.flushFrames();
  f.c.closeManagedSheet(f.entry);
  f.flushTimers();
  assert.equal(classes.contains('last-sheet-closing'), false);
  assert.equal(classes.contains('modal-open'), false);
});

test('닫은 직후 다시 연 시트는 취소된 닫기 타이머가 실행되어도 숨겨지거나 잠금이 풀리지 않는다', () => {
  const f = fixture();
  f.trigger.focus();
  f.c.openManagedSheet(f.entry, { backdrop: f.backdrop });
  f.flushFrames();
  f.c.closeManagedSheet(f.entry, { backdrop: f.backdrop, duration: 350 });
  const [timerId, stale] = [...f.timers][0];
  f.c.openManagedSheet(f.entry, { backdrop: f.backdrop });
  f.flushFrames();
  assert.ok(f.cancelledTimers.has(timerId));
  stale.fn();
  assert.equal(f.c.isManagedSheetOpen(f.entry), true);
  assert.equal(f.entry.hidden, false);
  assert.equal(f.entry.classList.contains('active'), true);
  assert.equal(f.main.inert, true);
  assert.equal(f.footer.inert, true);
});

test('열림 프레임 전에 닫은 시트는 늦은 프레임이 다시 활성화하거나 초점을 가져오지 않는다', () => {
  const f = fixture();
  f.trigger.focus();
  f.c.openManagedSheet(f.entry, { backdrop: f.backdrop });
  const [frameId, stale] = [...f.frames][0];
  f.c.closeManagedSheet(f.entry, { backdrop: f.backdrop });
  f.flushTimers();
  assert.ok(f.cancelledFrames.has(frameId));
  stale();
  assert.equal(f.c.isManagedSheetOpen(f.entry), false);
  assert.equal(f.entry.hidden, true);
  assert.equal(f.entry.classList.contains('active'), false);
  assert.equal(f.document.activeElement, f.trigger);
  assert.equal(f.main.inert, false);
});

test('위치 상세는 카드 편집 행이 없어도 해당 일러스트의 수량을 선택한다', () => {
  const f = fixture();
  const stock = f.element('stock-popup', 'active', f.document.body);
  const input = f.element('stock-sheet-qty', '', stock, 'input');
  const desktop = f.element('stock-qty', '', stock, 'input');
  input.setAttribute('max', '3');
  f.c.openQtyOverlay('1');
  f.flushFrames();
  assert.equal(f.c.isManagedSheetOpen(f.qty), true);
  assert.equal(f.picker.children.length, 3);
  f.c.selectQtyFromPicker(3);
  f.c.closeQtyOverlay();
  assert.equal(input.value, '3');
  assert.equal(desktop.value, '3');
  assert.equal(f.c.isManagedSheetOpen(f.qty), false);
});

test('부모 시트 종료는 수량 인라인 값을 정규화하고 같은 입력 노드를 원래 행으로 반환한다', () => {
  for (const [value, expected] of [['999', '7'], ['0', '1'], ['', '1']]) {
    const f = fixture(), { row, fields, inputs } = f.makeRow();
    f.trigger.focus();
    f.c.openEditBottomSheet(0);
    f.flushFrames();
    assert.equal(fields.parentNode, f.fieldsContainer);
    f.c.openQtyOverlay('2');
    f.flushFrames();
    f.c.startQtyInlineInput(f.picker.querySelector('.qty-picker-selected'));
    f.qtyInline.value = value;
    f.c.closeEntryBottomSheet();
    assert.equal(fields.parentNode, row);
    assert.equal(row.querySelector('[data-field="qty"]'), inputs.qty);
    assert.equal(inputs.qty.value, expected, value);
    for (const input of Object.values(inputs)) {
      assert.equal(input.hasAttribute('readonly'), true);
      assert.equal(input.id, '');
      for (const key of ['lockedForName', 'errorRetry', 'prevCardNo']) assert.equal(input.dataset[key], undefined);
    }
    assert.equal(fields.querySelector('[id^="wrap-sheet-"]'), null);
    assert.equal(row.dataset.searchMode, undefined);
    assert.equal(row.dataset.cardData, '{"name":"카드"}');
    assert.equal(vm.runInContext('currentEditingRowIndex', f.c), -1);
    assert.equal(vm.runInContext('currentEditingRow', f.c), null);
    assert.equal(f.main.inert, true, '닫기 애니메이션 중 잠금 유지');
    f.flushTimers();
    assert.equal(f.main.inert, false);
  }
});

test('수량 시트는 처음 닫을 때만 값을 확정하고 중복 닫기로 값이나 행을 다시 변경하지 않는다', () => {
  const f = fixture(), { inputs } = f.makeRow();
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  f.c.openQtyOverlay('2');
  f.flushFrames();
  f.c.selectQtyFromPicker(5);
  f.c.closeQtyOverlay();
  assert.equal(inputs.qty.value, '5');
  const mutations = f.calls.displays.length + f.calls.renders;
  f.c.selectQtyFromPicker(6);
  f.c.closeQtyOverlay();
  f.flushTimers();
  f.c.closeQtyOverlay();
  assert.equal(inputs.qty.value, '5');
  assert.equal(f.calls.displays.length + f.calls.renders, mutations);
});

test('편집 중 모드가 바뀌어도 입력 노드는 새 목록의 같은 인덱스가 아닌 원래 소유 행으로 돌아간다', () => {
  const f = fixture(), original = f.makeRow('general'), other = f.makeRow('move');
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  f.c.openQtyOverlay('2');
  f.flushFrames();
  f.c.selectQtyFromPicker(4);
  f.c.UIStore.mode = 'move';
  f.c.closeEntryBottomSheet();
  assert.equal(original.fields.parentNode, original.row);
  assert.equal(other.fields.parentNode, other.row);
  assert.equal(original.inputs.qty.value, '4');
  assert.equal(other.inputs.qty.value, '2');
  assert.ok(f.calls.displays.includes(original.row));
  assert.equal(original.row.querySelector('[data-field="name"]'), original.inputs.name);
});

test('부모 종료는 입력 중인 자식의 미확정 값을 취소하고 모든 시트의 잠금을 해제한다', () => {
  const f = fixture(), { inputs } = f.makeRow();
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  f.c.openSheetOverlay('name');
  f.flushFrames();
  f.overlayInput.value = '미확정 이름';
  f.c.closeEntryBottomSheet();
  assert.equal(inputs.name.value, '카드');
  assert.equal(f.c.isManagedSheetOpen(f.inputSheet), false);
  f.flushTimers();
  assert.equal(f.inputSheet.hidden, true);
  assert.equal(f.entry.hidden, true);
  assert.equal(f.main.inert, false);
  assert.equal(f.document.documentElement.classList.contains('modal-open'), false);
});

test('입력 시트를 다른 필드로 다시 열고 닫으면 마지막 필드 버튼으로 복귀한다', () => {
  const f = fixture();
  f.makeRow();
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  f.c.openSheetOverlay('name');
  f.flushFrames();
  f.c.closeSheetOverlay();
  const staleClose = [...f.timers.values()][0].fn;
  f.c.openSheetOverlay('loc');
  f.flushFrames();
  staleClose();
  assert.equal(f.c.isManagedSheetOpen(f.inputSheet), true);
  assert.equal(f.document.activeElement, f.overlayInput);
  f.c.closeSheetOverlay();
  f.flushTimers();
  assert.equal(f.document.activeElement, f.fieldsContainer.querySelector('[data-field="loc"]').parentNode.querySelector('.sheet-field-button'));
  assert.equal(f.c.isManagedSheetOpen(f.entry), true);
});

test('다른 행의 조회·수정은 편집 중인 시트 필드로 새지 않는다', () => {
  const f = fixture(), owner = f.makeRow(), sibling = f.makeRow();
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  assert.equal(f.c.getQueryTarget(owner.row), f.fieldsContainer);
  assert.equal(f.c.getQueryTarget(sibling.row), sibling.row);
  f.c.getQueryTarget(sibling.row).querySelector('[data-field="qty"]').value = '6';
  assert.equal(sibling.inputs.qty.value, '6');
  assert.equal(owner.inputs.qty.value, '2');
  f.c.closeEntryBottomSheet();
  assert.equal(f.c.getQueryTarget(owner.row), owner.row);
});

function keyEvent(key, target, extra = {}) {
  return { key, target, ...extra, prevented: false, stopped: false,
    preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
}

test('등록의 보관 위치 자동 입력은 입력창에 바로 포커스하고 Escape로 버튼에 돌아온다', () => {
  const f = fixture();
  f.trigger.focus();
  const type = vm.runInContext('mobileAutoLocationOverlay', f.c);
  f.c.openSheetInputOverlay(type, f.trigger, '보관 위치 자동 입력', '시험 위치');
  assert.equal(f.inputSheet.dataset.sheetInputType, type);
  assert.equal(f.overlayInput.value, '시험 위치');
  assert.equal(f.document.activeElement, f.overlayInput, '열림 프레임 전에 입력 포커스');
  assert.deepEqual(f.calls.suggestions, [''], '현재 값이 있어도 전체 위치를 제안');
  f.flushFrames();
  f.c.handleManagedSheetKeydown(keyEvent('Escape', f.overlayInput));
  f.flushTimers();
  assert.equal(f.inputSheet.hidden, true);
  assert.equal(f.document.activeElement, f.trigger);
  assert.equal(f.main.inert, false);
});

test('필드 버튼의 기본 Enter 동작을 유지하고 Tab 순환·Escape는 최상위 시트에만 적용된다', () => {
  const f = fixture(), { inputs } = f.makeRow();
  f.trigger.focus();
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  assert.equal(inputs.name.hasAttribute('readonly'), false);
  inputs.name.parentNode.onclick = () => f.c.openSheetOverlay('name');
  const button = inputs.name.parentNode.querySelector('.sheet-field-button');
  const enter = keyEvent('Enter', button);
  f.c.handleManagedSheetKeydown(enter);
  assert.ok(!enter.prevented);
  button.click();
  f.flushFrames();
  assert.equal(f.document.activeElement, f.overlayInput);
  assert.equal(f.entry.inert, true);
  const last = f.document.getElementById('overlay-clear-btn');
  last.focus();
  const tab = keyEvent('Tab', last);
  f.c.handleManagedSheetKeydown(tab);
  assert.equal(tab.prevented, true);
  assert.equal(f.document.activeElement, f.overlayInput);
  f.c.handleManagedSheetKeydown(keyEvent('Tab', f.overlayInput, { shiftKey: true }));
  assert.equal(f.document.activeElement, last);
  const submit = keyEvent('Enter', last, { ctrlKey: true });
  f.c.handleManagedSheetKeydown(submit);
  assert.equal(submit.prevented && submit.stopped, true);
  assert.equal(f.c.isManagedSheetOpen(f.inputSheet), true);
  f.c.handleManagedSheetKeydown(keyEvent('Escape', last));
  f.flushTimers();
  assert.equal(f.c.isManagedSheetOpen(f.inputSheet), false);
  assert.equal(f.c.isManagedSheetOpen(f.entry), true);
  assert.equal(f.document.activeElement, button);
  assert.equal(f.main.inert, true);
});

test('수량 휠은 중심에서 멀어질수록 숫자와 간격을 줄이고 스크롤 끝에서도 정확히 선택한다', () => {
  const f = fixture();
  f.makeRow();
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  f.c.openQtyOverlay('4');
  f.flushFrames();
  const rows = f.picker.children;
  const scroll = position => {
    f.picker.scrollTop = position * rows[0].clientHeight;
    f.c.handleQtyPickerScroll(f.picker);
    return Number(f.picker.querySelector('.qty-picker-selected').dataset.val);
  };
  assert.equal(scroll(3), 4);
  const digits = f.document.getElementById('qty-wheel-face').children;
  const digit = index => digits.find(el => el.style.visibility !== 'hidden' && el.textContent === String(index + 1));
  const project = index => {
    const transform = digit(index).style.transform;
    const [offset, scale] = transform.match(/-?[0-9.]+/g).map(Number);
    return { y: offset, scale };
  };
  const center = project(3), near = project(4), far = project(5);
  assert.equal(center.y, 0);
  assert.ok(center.scale > near.scale && near.scale > far.scale);
  assert.ok(near.y < far.y && far.y - near.y < near.y);
  assert.equal(project(1).y, -far.y);
  const emphasis = index => digit(index).style['--qty-emphasis'];
  assert.equal(scroll(3.25), 4);
  assert.deepEqual([emphasis(3), emphasis(4)], ['0.75', '0.25']);
  assert.equal(scroll(3.5), 5);
  assert.deepEqual([emphasis(3), emphasis(4)], ['0.5', '0.5']);
  assert.equal(scroll(3.6), 5);
  assert.equal(scroll(4), 5);
  assert.deepEqual([emphasis(3), emphasis(4)], ['0', '1']);
  assert.equal(scroll(7), 7);
  assert.equal(scroll(-0.1), 1);
});

test('수량 휠은 20칸씩 건너뛰어도 같은 표시 영역에서 중앙을 유지한다', () => {
  const f = fixture();
  f.makeRow('general', '99');
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  f.c.openQtyOverlay('40');
  f.flushFrames();
  const face = f.document.getElementById('qty-wheel-face');
  assert.equal(f.picker.contains(face), false);
  for (const value of [60, 80, 60, 40, 20]) {
    f.picker.scrollTop = (value - 1) * f.picker.children[0].clientHeight;
    f.c.handleQtyPickerScroll(f.picker);
    const center = face.querySelector('.qty-wheel-center');
    assert.equal(center.textContent, String(value));
    assert.equal(center.style.transform, 'translateY(0px) scale(1, 1)');
    assert.equal(face.children.length, 7);
    assert.equal(f.picker.querySelector('.qty-picker-selected').dataset.val, value);
  }
});

test('수량 휠은 새로 진입한 숫자만 교체하고 역방향에서는 남아 있는 숫자를 재사용한다', () => {
  const f = fixture();
  f.makeRow('general', '99');
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  f.c.openQtyOverlay('40');
  f.flushFrames();
  const face = f.document.getElementById('qty-wheel-face');
  const pool = [...face.children];
  for (const value of [41, 42, 43, 44, 45, 46, 47, 48, 47, 46, 45, 44, 43, 42, 41, 40]) {
    const labels = pool.map(el => el.textContent);
    const nodes = pool.map(el => el.firstChild);
    const previous = Number(face.querySelector('.qty-wheel-center').textContent);
    const incoming = String(value + Math.sign(value - previous) * 2);
    f.c.renderQtyWheel(f.picker, value - 1);
    nodes.forEach((text, i) => { if (text) assert.equal(pool[i].firstChild, text); });
    const changed = pool.filter((el, i) => el.textContent !== labels[i]).map(el => el.textContent);
    assert.deepEqual(changed, labels.includes(incoming) ? [] : [incoming]);
    assert.equal(face.children.length, pool.length);
    assert.equal(face.querySelector('.qty-wheel-center').textContent, String(value));
    assert.deepEqual(pool.filter(el => el.style.visibility !== 'hidden').map(el => +el.textContent).sort((a, b) => a - b),
      [value - 2, value - 1, value, value + 1, value + 2]);
  }
});

test('수량 휠은 숫자가 바뀌어도 같은 위치·강조·숨김 상태를 다시 쓰지 않는다', () => {
  const f = fixture();
  f.makeRow('general', '99');
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  f.c.openQtyOverlay('40');
  f.flushFrames();
  const digits = f.document.getElementById('qty-wheel-face').children;
  const writes = { transform: 0, emphasis: 0, hidden: 0 };
  for (const digit of digits) {
    digit.style = new Proxy(digit.style, {
      set(style, key, value) {
        if (key === 'visibility') writes.hidden++;
        if (key === 'transform') writes.transform++;
        if (key === '--qty-emphasis') writes.emphasis++;
        style[key] = value;
        return true;
      },
    });
  }
  // 7칸 순환을 세 바퀴 건너뛰면 같은 요소가 같은 위치에 온다.
  f.c.renderQtyWheel(f.picker, 60);
  assert.equal(digits.find(el => el.classList.contains('qty-wheel-center')).textContent, '61');
  assert.deepEqual(writes, { transform: 0, emphasis: 0, hidden: 0 });
  // 0.25칸 이동하면 88도 지점에 여섯 번째 숫자가 새로 보인다.
  f.c.renderQtyWheel(f.picker, 60.25);
  assert.deepEqual(writes, { transform: 6, emphasis: 3, hidden: 1 });
  f.c.renderQtyWheel(f.picker, 60.25);
  assert.deepEqual(writes, { transform: 6, emphasis: 3, hidden: 1 });
  f.picker.children[0].clientHeight += 1;
  f.c.renderQtyWheel(f.picker, 60.25);
  assert.deepEqual(writes, { transform: 12, emphasis: 3, hidden: 1 });
});

test('수량 휠의 방향키·Home·End와 Enter 인라인 편집 후 Escape 확정이 수량 버튼으로 돌아온다', () => {
  const f = fixture(), { inputs } = f.makeRow();
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  f.c.openQtyOverlay('2');
  f.flushFrames();
  for (const [key, expected] of [['End', 7], ['ArrowUp', 6], ['Home', 1]]) {
    const selected = f.picker.querySelector('.qty-picker-selected');
    f.picker.onkeydown(keyEvent(key, selected));
    const current = f.picker.querySelector('.qty-picker-selected');
    assert.equal(Number(current.dataset.val), expected);
    assert.equal(f.document.activeElement, current);
    assert.equal(f.picker.children.filter(item => item.tabIndex === 0).length, 1);
  }
  f.c.handleManagedSheetKeydown(keyEvent('Enter', f.document.activeElement));
  assert.equal(f.document.activeElement, f.qtyInline);
  f.qtyInline.value = '999';
  f.c.handleManagedSheetKeydown(keyEvent('Escape', f.qtyInline));
  f.flushTimers();
  assert.equal(inputs.qty.value, '7');
  assert.equal(f.document.activeElement, inputs.qty.parentNode.querySelector('.sheet-field-button'));
  assert.equal(f.c.isManagedSheetOpen(f.qty), false);
  assert.equal(f.c.isManagedSheetOpen(f.entry), true);
});


test('사용자 정의 하위 시트의 Escape는 취소 경로를 호출하고 부모 잠금·복귀를 보존한다', () => {
  const f = fixture();
  const parent = f.element('photo-registration-sheet', 'ui-overlay', f.document.body);
  const child = f.element('photo-manual-sheet', 'ui-overlay', f.document.body);
  const trigger = f.element('', '', parent, 'button');
  let cancelled = 0;
  f.trigger.focus();
  f.c.openManagedSheet(parent, { trigger: f.trigger }); f.flushFrames();
  trigger.focus();
  f.c.openManagedSheet(child, { trigger, onDismiss() {
    cancelled++;
    f.c.closeManagedSheet(child);
  } }); f.flushFrames();
  assert.equal(parent.inert, true);
  f.c.handleManagedSheetKeydown(keyEvent('Escape', child));
  f.flushTimers();
  assert.equal(cancelled, 1);
  assert.equal(f.c.isManagedSheetOpen(parent), true);
  assert.equal(parent.inert, false);
  assert.equal(f.main.inert, true);
  assert.equal(f.document.activeElement, trigger);
});

test('빠르게 다시 연 동적 시트는 이전 종료 콜백으로 제거되지 않는다', () => {
  const f = fixture();
  const sheet = f.element('photo-search-sheet', 'ui-overlay', f.document.body);
  let removed = 0;
  f.c.openManagedSheet(sheet); f.flushFrames();
  f.c.closeManagedSheet(sheet, { onClose() { removed++; } });
  f.c.openManagedSheet(sheet); f.flushFrames(); f.flushTimers();
  assert.equal(removed, 0);
  assert.equal(f.c.isManagedSheetOpen(sheet), true);
  f.c.closeManagedSheet(sheet, { onClose() { removed++; } }); f.flushTimers();
  assert.equal(removed, 1);
});

test('수량 시트를 다시 열면 같은 행을 재사용하고 범위가 좁아져도 선택과 탭 순서를 일치시킨다', () => {
  const f = fixture(), {inputs} = f.makeRow('general', '99');
  f.c.openEditBottomSheet(0);
  f.flushFrames();
  f.c.openQtyOverlay('97');
  f.flushFrames();
  const first = f.picker.children[0];
  f.c.closeQtyOverlay();
  f.flushTimers();
  inputs.qty.setAttribute('max', '5');
  f.c.openQtyOverlay('97');
  f.flushFrames();
  assert.equal(f.picker.children[0], first);
  assert.equal(f.picker.children.length, 5);
  assert.deepEqual(f.picker.children.filter(item => item.tabIndex === 0).map(item => Number(item.dataset.val)), [5]);
  f.picker.children[1].click();
  assert.equal(Number(f.picker.querySelector('.qty-picker-selected').dataset.val), 2);
});
