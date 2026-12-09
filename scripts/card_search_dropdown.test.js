const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/script.js'), 'utf8');
const backend = fs.readFileSync(path.join(__dirname, '../public/backend/supabase.js'), 'utf8');
const registrationSearch = backend.slice(backend.indexOf(' const cardSuggestionCache='),
  backend.indexOf(' async function registrationNumber('));
const sameCatalogNumber = backend.slice(backend.indexOf(' const sameCatalogNumber='),
  backend.indexOf(' function registrationPrintings('));
const autoLocationOverlay = source.match(/^const mobileAutoLocationOverlay = .+;$/m)[0];
const cardSuggestionDebounce = source.match(/^const CARD_SUGGESTION_DEBOUNCE_MS = .+;$/m)[0];

function extract(name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.notEqual(start, -1, name);
  const header = source.slice(start, source.indexOf('\n', start));
  if (header.endsWith('}')) return header;
  const end = source.indexOf('\n}', start);
  assert.notEqual(end, -1, name);
  return source.slice(start, end + 2);
}

const controllerSource = [
  'debounce', 'updateHighlight', 'normalizeStr', 'usesRegistrationCatalog', 'getImmediateRegistrationSuggestions',
  'loadRegistrationCatalogSuggestions', 'registrationNameChoices',
  'rankCardFieldSuggestions', 'filterRegistrationCatalogSuggestions', 'holdOpenSuggestionDropdown', 'createSuggestionStatus',
  'scheduleSuggestionStatus', 'confirmRegistrationNumber', 'setupCardSearchDropdown', 'availableCardSuggestions',
  'getOwnedCardNameSuggestions', 'setupCardNameAutocomplete', 'readCardNumberOptions', 'getLocalCardNumberSuggestions',
  'setupCustomDropdown', 'setupCardNoAutocomplete', 'openSheetOverlay', 'openSheetInputOverlay', 'closeSheetOverlay',
  'renderCardOverlaySuggestions', 'renderImmediateRegistrationOverlaySuggestions', 'showRegistrationCatalogSuggestions', 'showOverlaySuggestions',
  'selectOverlayItem', 'initOverlaySearchListeners',
].map(extract).join('\n');

function fixture(field = 'name', { custom = false, registration = false, mobile = false, owned, mode = 'move', suggestionIndex } = {}) {
  let time = 0, timerId = 0, document;
  const timers = new Map();
  const elements = new Map();
  function element(tag = 'div', id = '') {
    const listeners = new Map();
    const attributes = new Map();
    const node = {
      tag, id, value: '', dataset: {}, style: {}, children: [], readOnly: false, isConnected: true, className: '', hidden: false,
      classList: {
        contains(name) { return node.className.split(/\s+/).includes(name); },
        add(...names) { node.className = [...new Set([...node.className.split(/\s+/), ...names])].filter(Boolean).join(' '); },
        remove(...names) { node.className = node.className.split(/\s+/).filter(name => !names.includes(name)).join(' '); },
      },
      removeAttribute(name) { if (name === 'readonly') node.readOnly = false; },
      hasAttribute(name) { return name === 'readonly' && node.readOnly; },
      setAttribute(name, value) { attributes.set(name, String(value)); },
      getAttribute(name) { return attributes.get(name) ?? null; },
      setSelectionRange() {}, scrollIntoView() {},
      closest(selector) {
        for (let parent = node; parent; parent = parent.parentNode) {
          if (selector.startsWith('#') && selector.slice(1) === parent.id) return parent;
          if (selector.startsWith('.') && parent.classList.contains(selector.slice(1))) return parent;
        }
        return null;
      },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      emit(type, extra = {}) {
        const event = { target: node, preventDefault() { this.defaultPrevented = true; }, ...extra };
        for (const fn of listeners.get(type) || []) fn(event);
        return event;
      },
      focus() {
        if (document.activeElement === node) return;
        const previous = document.activeElement;
        document.activeElement = node;
        previous?.emit('blur');
        node.emit('focus');
      },
      appendChild(child) {
        child.parentNode?.replaceChildren(...child.parentNode.children.filter(other => other !== child));
        child.parentNode = node;
        node.children.push(child);
      },
      replaceChildren(...children) {
        for (const child of node.children) child.parentNode = null;
        node.children = [];
        children.forEach(child => node.appendChild(child));
      },
      set innerHTML(_) { node.replaceChildren(); },
      get textContent() { return node.innerText ?? ''; },
      set textContent(value) { node.innerText = value; },
      querySelector(selector) {
        return node.children.find(child => selector === child.tag || selector === `[data-field="${child.dataset.field}"]`
          || selector.startsWith('.') && child.classList.contains(selector.slice(1))) || null;
      },
      querySelectorAll(selector) {
        assert.equal(selector, 'li:not(.item-no-match)');
        return node.children.filter(child => child.tag === 'li' && !child.classList.contains('item-no-match'));
      },
    };
    if (id) elements.set(id, node);
    return node;
  }

  const row = element();
  row.className = 'desktop-info-card';
  const fields = {};
  for (const key of new Set([field, 'name', 'no'])) {
    const wrapper = element();
    wrapper.className = mobile ? 'sheet-input-box' : 'custom-select-wrapper';
    const input = element('input', mobile ? `sheet-card-${key}` : '');
    input.className = 'custom-input';
    input.dataset.field = key;
    wrapper.appendChild(input);
    row.appendChild(wrapper);
    fields[key] = { input, wrapper };
  }
  row.querySelector = selector => {
    if (selector === '.page-card-name' || selector.includes('[data-field="name"]')) return fields.name.input;
    if (selector === '.page-card-no' || selector === '[data-field="no"]') return fields.no.input;
    return null;
  };

  const sheet = element('div', 'mobile-entry-bottom-sheet');
  const overlay = element('div', 'mobile-sheet-input-overlay');
  const overlayInput = element('input', 'overlay-search-input');
  element('button', 'overlay-clear-btn');
  const overlayList = element('ul', 'overlay-suggestions-list');
  overlayList.classList.add('active');
  const { input: rowInput, wrapper } = fields[field];
  const input = mobile ? overlayInput : rowInput;
  document = { activeElement: input, createElement: tag => element(tag), body: element(),
    getElementById: id => elements.get(id) };
  document.body.appendChild(row);
  document.body.appendChild(sheet);

  const calls = [], requests = [];
  const positive = (owned?.records ?? []).filter(record => record.qty > 0);
  const availableNumbers = name => [...new Set(positive.filter(record => !name || record.name === name)
    .map(record => record.number))].sort();
  const cardCacheInstance = {
    getOwnedNamesSet: () => new Set(positive.map(record => record.name)),
    getManagementNumbers: () => availableNumbers(),
    getManagementNosByName: availableNumbers,
    getManagementNumberBases: () => new Map(positive.map(record => [record.number, record.base ?? record.number])),
  };
  const recordLookup = (target, ...args) => calls.push({ value: target.value, field: target.dataset.field, args });
  const stub = () => {};
  const context = vm.createContext({
    AbortController, document, UIStore: { mode: registration ? 'add' : mode }, currentEditingRow: row,
    YgoCardNameAutocomplete: require('../public/card-name-autocomplete.js'),
    YgoCardSuggestionIndex: suggestionIndex,
    positionDropdown: stub, updateDropdownArrowState: stub, updateInputAutoWidth: stub, handleAutoLocInput: stub,
    MutationObserver: class { observe() {} },
    getActiveContainer: () => row, getRowFromInput: () => row,
    getComputedStyle: dropdown => ({ height: `${dropdown.children.length * 32}px` }),
    CardDataStore: { allCardNumbers: ['DUNE-KR999'] }, cardCacheInstance,
    isMoveCardDepleted(number, currentRow) {
      assert.equal(mode, 'move');
      assert.equal(currentRow, row);
      return owned?.depleted.includes(number);
    },
    isCardDepleted(number, currentRow) {
      assert.equal(mode, 'discard');
      assert.equal(currentRow, row);
      return owned?.depleted.includes(number);
    },
    clearPageNameAndNo() { fields.name.input.value = ''; fields.no.input.value = ''; },
    updateSubCellsFromCache: stub, updateBottomSheetClearButtons: stub, updateSheetDropdownState: stub,
    fetchCardByNumber: recordLookup, fetchCardByName: recordLookup,
    openManagedSheet(target, { initialFocus }) { target.open = true; initialFocus.focus(); },
    closeManagedSheet(target) { target.open = false; },
    isManagedSheetOpen: target => target.open,
    search(query, { field: searchField, signal }) {
      return new Promise((resolve, reject) => requests.push({ query, field: searchField, signal, resolve, reject }));
    },
    setTimeout(fn, delay) { timers.set(++timerId, { fn, due: time + delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  });
  vm.runInContext(`
    ${autoLocationOverlay}
    ${cardSuggestionDebounce}
    const registrationNumberSelections = new WeakMap();
    let activeOverlayType = '', packOverlaySelect, packOverlayLastSuggestions, packOverlaySuggestionRequest;
    let registrationOverlaySuggestions, registrationOverlayLastSuggestions = [], registrationOverlayLastRegion;
    const root = globalThis, state = {};
    const searchAutocomplete = search;
    ${sameCatalogNumber}
    ${registrationSearch}
    ${controllerSource}
  `, context);

  if (registration) context.AppBackend = {
    getCachedCardSuggestions: context.getCachedCardSuggestions,
    registrationSuggestions: context.registrationSuggestions, registrationNumberCards: context.registrationNumberCards,
  };
  const local = () => rowInput.value.toLowerCase().startsWith('missing') ? [] : [rowInput.value + '-first', rowInput.value + '-second'];
  function bind() {
    if (mobile) {
      context.initOverlaySearchListeners();
      context.openSheetOverlay(field);
    } else if (custom) {
      context.setupCustomDropdown(wrapper, recordLookup);
    } else if (registration) {
      context.setupCardSearchDropdown(fields.name.wrapper, () => assert.fail('이름 후보 로컬 조회'), recordLookup, 'name');
      context.setupCardNoAutocomplete(fields.no.wrapper);
    } else if (owned) {
      if (field === 'name') context.setupCardNameAutocomplete(wrapper);
      else context.setupCardNoAutocomplete(wrapper);
    } else {
      context.setupCardSearchDropdown(wrapper, local, recordLookup);
    }
  }
  bind();

  function advance(ms) {
    const end = time + ms;
    while (true) {
      const next = [...timers].filter(([, timer]) => timer.due <= end).sort(([, a], [, b]) => a.due - b.due)[0];
      if (!next) break;
      const [id, timer] = next;
      timers.delete(id);
      time = timer.due;
      timer.fn();
    }
    time = end;
  }
  const options = (key = field) => {
    if (mobile) return overlay.open && !overlayList.hidden ? overlayList.querySelectorAll('li:not(.item-no-match)') : [];
    const list = fields[key].wrapper._dropdown;
    return list?.classList.contains('active') && !list.hidden ? list.querySelectorAll('li:not(.item-no-match)') : [];
  };
  return {
    input, wrapper, fields, row, overlay, calls, requests, document, bind, advance,
    dropdown: mobile ? overlayList : wrapper._dropdown,
    moveToSheet() { sheet.appendChild(wrapper); },
    moveToPage() { document.body.appendChild(wrapper); },
    type(value, key = field) {
      const target = mobile ? overlayInput : fields[key].input;
      target.value = value;
      target.emit('input');
    },
    changeRegion(region) { context.UIStore.currentRegion = region; },
    open(key) { if (mobile) context.openSheetOverlay(key); else fields[key].input.focus(); },
    options,
    values(key) { return options(key).map(option => option.innerText); },
    status() {
      const list = mobile ? overlayList : wrapper._dropdown;
      return list.children.find(option => option.getAttribute('role') === 'status')?.textContent;
    },
    selected() { return options().filter(option => option.classList.contains('selected')).map(option => option.innerText); },
    async reply(index, cards) {
      requests[index].resolve({ cards, next: null });
      // 실제 API 어댑터와 컨트롤러의 Promise 후속 처리를 기다린다.
      await new Promise(resolve => setImmediate(resolve));
    },
    async fail(index) {
      requests[index].reject(new Error('합성 등록 추천 API 오류'));
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

const values = f => f.calls.map(call => call.value);
test('typing and outside blur never look up or reopen', () => {
  const f = fixture();
  f.type('ABC');
  assert.deepEqual(f.calls, []);
  f.document.activeElement = null;
  f.input.emit('blur');
  f.advance(100);
  assert.deepEqual(f.calls, []);
  assert.equal(f.input.value, 'ABC');
  assert.equal(f.wrapper._dropdown.classList.contains('active'), false);
});

for (const selected of [false, true]) {
  test(`Enter confirms ${selected ? 'the highlighted option' : 'the typed value without a selection'}`, () => {
    const f = fixture();
    f.type('ABC');
    f.advance(100);
    if (selected) f.input.emit('keydown', { key: 'ArrowDown' });
    f.input.emit('keydown', { key: 'Enter' });
    f.advance(100);
    f.input.emit('keydown', { key: 'Tab' });
    f.input.emit('blur');
    assert.deepEqual(values(f), [selected ? 'ABC-first' : 'ABC']);
    assert.equal(f.wrapper._dropdown.classList.contains('active'), false);
  });
}

for (const { field, shiftKey, oldValue, newValue, committed } of [
  { field: 'name', shiftKey: true, oldValue: 'OLD', newValue: 'NEW', committed: 'NEW-first' },
  { field: 'no', shiftKey: false, oldValue: 'dune-kr00', newValue: 'pp05-kr', committed: 'PP05-KR-first' },
]) {
  test(`${field}: ${shiftKey ? 'Shift+Tab' : 'Tab'} commits the current local suggestion before debounce`, () => {
    const f = fixture(field);
    f.type(oldValue);
    f.advance(100);
    f.input.emit('keydown', { key: 'ArrowDown' });
    f.type(newValue);
    const event = f.input.emit('keydown', { key: 'Tab', shiftKey });
    f.input.emit('blur');
    f.advance(100);
    assert.deepEqual(f.calls, [{ value: committed, field, args: [] }]);
    assert.equal(event.defaultPrevented, undefined);
  });
}

test('clicking a visible suggestion commits it once', () => {
  const f = fixture();
  f.bind();
  f.type('ABC');
  f.advance(100);
  f.options()[1].onclick();
  f.input.emit('keydown', { key: 'Tab' });
  f.input.emit('blur');
  f.advance(100);
  assert.deepEqual(values(f), ['ABC-second']);
  assert.equal(f.wrapper._dropdown.classList.contains('active'), false);
});

test('no suggestion and composing keys do not commit', () => {
  const f = fixture();
  f.type('missing');
  f.input.emit('keydown', { key: 'Tab' });
  f.input.emit('keydown', { key: 'Enter', isComposing: true });
  assert.deepEqual(f.calls, []);
  assert.equal(f.input.value, 'missing');
});

test('moving into the management sheet closes desktop suggestions and delegates key handling', () => {
  const f = fixture();
  f.type('ABC');
  f.advance(100);
  assert.equal(f.wrapper._dropdown.classList.contains('active'), true);
  f.type('ABC');
  f.moveToSheet();
  f.input.emit('focus');
  f.input.emit('click');
  f.advance(100);
  for (const [key, shiftKey] of [['Tab', false], ['Tab', true], ['Enter', false], ['ArrowDown', false]]) {
    assert.equal(f.input.emit('keydown', { key, shiftKey }).defaultPrevented, undefined, key);
  }
  f.input.emit('blur');
  f.advance(100);
  assert.deepEqual(f.calls, []);
  assert.equal(f.input.value, 'ABC');
  assert.equal(f.wrapper._dropdown.classList.contains('active'), false);
  assert.equal(f.wrapper.classList.contains('active'), false);
  f.moveToPage();
  f.input.emit('focus');
  assert.equal(f.wrapper._dropdown.classList.contains('active'), true);
});

for (const field of ['rare', 'loc']) test(`${field}: management sheet focus, Tab and blur cannot select a desktop custom option`, () => {
  const f = fixture(field, { custom: true });
  f.wrapper.dataset.options = JSON.stringify([{ val: 'first', text: 'First' }, { val: 'second', text: 'Second' }]);
  f.input.value = 'Unconfirmed';
  f.input.readOnly = true;
  f.moveToSheet();
  f.input.emit('focus');
  f.input.emit('click');
  for (const shiftKey of [false, true]) f.input.emit('keydown', { key: 'Tab', shiftKey });
  f.input.emit('blur');
  f.advance(100);
  assert.deepEqual(f.calls, []);
  assert.equal(f.input.value, 'Unconfirmed');
  assert.equal(f.input.dataset.invalidInput, undefined);
  assert.equal(f.wrapper._dropdown.classList.contains('active'), false);
});

test('number custom dropdown routes to the same controller', () => {
  let bound = 0;
  const context = vm.createContext({ setupCardNoAutocomplete() { bound++; } });
  vm.runInContext(extract('setupCustomDropdown'), context);
  context.setupCustomDropdown({ querySelector: () => ({}) });
  assert.equal(bound, 1);
});

const numberCard = (name, cid, ...matchedNumbers) => ({ name, cid, matchedNumbers });
const nameCards = (...names) => names.map((name, i) => ({ cid: String(i + 1), matchedNames: [name] }));
const loadingMessage = '카드 추천을 불러오는 중…';
for (const mobile of [false, true]) {
  const device = mobile ? 'mobile' : 'desktop';
  for (const mode of ['move', 'discard']) {
    test(`${device} ${mode}: 보유 이름의 초성과 입력 중 음절을 공통 순위로 표시한다`, () => {
      const whiteDragon = '푸른 눈의 백룡';
      const lightDragon = '푸른 눈의 빛룡';
      const middle = Array.from({ length: 12 }, (_, i) => ({ name: `A${String(i).padStart(2, '0')} 푸른 눈의 카드`,
        number: `MID-KR${i}`, qty: 1 }));
      const f = fixture('name', { mobile, mode, owned: { depleted: ['FULL-KR000'], records: [
        ...middle,
        { name: lightDragon, number: 'LIGHT-KR001', qty: 1 },
        { name: whiteDragon, number: 'WHITE-KR001', qty: 1 },
        { name: '푸른 눈', number: 'FULL-KR000', qty: 1 },
        { name: '푸른 눈의 별칭', number: 'ZERO-KR000', qty: 0 },
      ] } });
      const limit = mobile ? 10 : 8;
      const expected = [whiteDragon, lightDragon, ...middle.slice(0, limit - 2).map(record => record.name)];
      for (const value of ['ㅍㄹㄴ', '푸른 눈으']) {
        f.type(value);
        f.advance(100);
        assert.deepEqual(f.values(), expected);
      }
      assert.deepEqual(f.requests, []);
    });

    test(`${device} ${mode}: 번호 후보는 이름·보유·가용 조건을 적용하고 수록 표기를 보존한다`, () => {
      const name = '보유 카드';
      const exact = 'KR001 (첫 팩 · KO)';
      const prefix = 'KR0011';
      const middle = 'A-KR001';
      const depleted = 'KR001 (소진된 팩 · KO)';
      const unowned = 'KR001 (미보유 팩 · KO)';
      const other = 'KR0012';
      const f = fixture('no', { mobile, mode, owned: { depleted: [depleted], records: [
        { name, number: middle, qty: 1 }, { name, number: prefix, qty: 1 },
        { name, number: exact, base: 'KR001', qty: 1 }, { name, number: depleted, base: 'KR001', qty: 1 },
        { name, number: unowned, base: 'KR001', qty: 0 }, { name: '다른 카드', number: other, qty: 1 },
      ] } });
      f.fields.name.input.value = name;
      f.wrapper.dataset.options = JSON.stringify([middle, other, prefix, unowned, depleted, exact].map(val => ({ val })));
      const previous = f.values();
      f.type('kr 001');
      f.advance(99);
      assert.deepEqual(f.values(), previous);
      f.advance(1);
      assert.deepEqual(f.values(), [exact, prefix, middle]);
      assert.deepEqual(f.requests, []);
    });

    test(`${device} ${mode}: 검색 가점은 가용 보유 번호에만 적용한다`, () => {
      const name = '보유 카드';
      const f = fixture('no', { mobile, mode, suggestionIndex: {
        searchBoostLookup: type => type === 'number' ? term => ({ 'a-kr001': 18, 'b-kr001': 18, 'c-kr001': 18 })[term] : undefined,
      }, owned: { depleted: ['B-KR001'], records: [
        { name, number: 'KR001', qty: 1 }, { name, number: 'KR0011', qty: 1 },
        { name, number: 'A-KR001', qty: 1 }, { name, number: 'B-KR001', qty: 1 },
        { name, number: 'C-KR001', qty: 0 },
      ] } });
      f.type('KR001');
      f.advance(100);
      assert.deepEqual(f.values(), ['KR001', 'A-KR001', 'KR0011']);
      assert.deepEqual(f.requests, []);
    });
  }

  for (const field of ['name', 'no']) {
    const isName = field === 'name';
    const first = isName ? 'ㅍㄹㄴ' : 'dune-kr';
    const narrow = isName ? 'ㅍ른 눈의 배' : 'dune-kr00';
    const original = isName ? ['푸른 눈의 백룡', '푸른 눈의 빛룡', '파란 눈의 소녀'] : ['DUNE-KRS01', 'DUNE-KR002', 'DUNE-KR001'];
    const shown = isName ? [original[2], original[0], original[1]] : [original[2], original[1], original[0]];
    const kept = isName ? [original[0]] : [original[2], original[1]];
    const fresh = isName ? ['궁극의 푸른 눈의 백룡', original[0]] : ['DUNE-KR001', 'DUNE-KR002', 'DUNE-KR005'];
    const cards = items => isName ? nameCards(...items) : [numberCard('시험 카드', '1', ...items)];
    test(`${device} registration ${field}: 50ms debounce retains matching options in common rank order`, async () => {
      const f = fixture(field, { registration: true, mobile });
      f.type(first.slice(0, -1));
      f.advance(40);
      f.type(first);
      f.advance(49);
      assert.equal(f.requests.length, 0);
      f.advance(1);
      assert.equal(f.requests[0].query, isName ? first : first.toUpperCase());
      assert.equal(f.requests[0].field, isName ? 'name' : 'number');
      await f.reply(0, cards(original));
      assert.deepEqual(f.values(), shown);
      if (!mobile) {
        f.input.emit('keydown', { key: 'ArrowUp' });
        assert.deepEqual(f.selected(), [shown.at(-1)]);
      }

      f.type(narrow);
      assert.deepEqual(f.values(), kept);
      assert.deepEqual(f.selected(), []);
      f.advance(49);
      assert.equal(f.requests.length, 1);
      f.advance(1);
      assert.equal(f.requests.length, 2);
      assert.deepEqual(f.values(), kept);
      f.advance(300);
      assert.equal(f.status(), undefined);
      if (!mobile) {
        f.input.emit('keydown', { key: 'ArrowDown' });
        assert.deepEqual(f.selected(), [kept[0]]);
      }
      await f.reply(1, cards(fresh));
      assert.deepEqual(f.values(), isName ? [original[0], fresh[0]] : fresh);
      assert.deepEqual(f.selected(), []);
      assert.deepEqual(f.calls, []);
    });

    // 필드별 필터·API 요청은 위에서 확인하고, 응답 생명주기는 기기별로 한 번 확인한다.
    if (field !== (mobile ? 'no' : 'name')) continue;
    const unrelated = isName ? '블랙' : 'pp05-kr';
    const other = isName ? ['블랙 매지션'] : ['PP05-KR001'];
    test(`${device} registration ${field}: 대기 중 빈 목록을 접고 느린 현재 요청만 안내한다`, async () => {
      const f = fixture(field, { registration: true, mobile });
      f.type(first);
      f.advance(50);
      await f.reply(0, cards(original));
      f.type(narrow);
      f.advance(50);
      f.type(unrelated.slice(0, -1));
      f.advance(40);
      f.type(unrelated);
      assert.equal(f.dropdown.style.height, '');
      assert.equal(f.dropdown.hidden, true);
      if (mobile) {
        assert.equal(f.overlay.open, true);
      } else assert.equal(f.dropdown.classList.contains('active'), false);
      assert.equal(f.document.activeElement, f.input);
      assert.deepEqual(f.values(), []);
      assert.equal(f.requests[1].signal.aborted, true);
      f.advance(49);
      assert.equal(f.requests.length, 2);
      f.advance(1);
      assert.equal(f.requests[2].query, isName ? unrelated : unrelated.toUpperCase());
      f.advance(299);
      assert.equal(f.status(), undefined);
      f.advance(1);
      assert.equal(f.status(), loadingMessage);
      assert.deepEqual(f.values(), []);
      assert.equal(f.dropdown.hidden, false);
      if (!mobile) assert.equal(f.dropdown.classList.contains('active'), true);
      await f.reply(2, cards(other));
      assert.equal(f.status(), undefined);
      assert.equal(f.dropdown.style.height, '');
      await f.reply(1, cards(fresh));
      assert.deepEqual(f.values(), other);
      f.type(narrow);
      f.advance(350);
      assert.equal(f.status(), loadingMessage);
      f.type('');
      assert.equal(f.requests[3].signal.aborted, true);
      assert.equal(f.dropdown.style.height, '');
      assert.equal(f.status(), undefined);
      await f.reply(3, cards(original));
      assert.deepEqual(f.values(), []);
      assert.deepEqual(f.calls, []);
    });

    test(`${device} registration ${field}: 반복 입력에서 최신 캐시를 즉시 표시하고 대기 요청을 취소한다`, async () => {
      const f = fixture(field, { registration: true, mobile });
      f.type(first);
      f.advance(50);
      await f.reply(0, cards(original));
      f.type(narrow);
      f.advance(50);
      assert.equal(f.requests.length, 2);
      f.type(first);
      assert.equal(f.requests[1].signal.aborted, true);
      assert.deepEqual(f.values(), shown);
      await f.reply(1, cards(fresh));
      assert.deepEqual(f.values(), shown);
      f.type(unrelated);
      f.advance(40);
      f.type(first);
      assert.deepEqual(f.values(), shown);
      f.advance(400);
      assert.equal(f.requests.length, 2);
      assert.equal(f.status(), undefined);
      assert.deepEqual(f.values(), shown);
    });

    test(`${device} registration ${field}: 최신 요청의 0건과 실패를 구별한다`, async () => {
      const f = fixture(field, { registration: true, mobile });
      f.type(unrelated);
      f.advance(50);
      await f.reply(0, []);
      assert.deepEqual(f.values(), []);
      assert.equal(f.status(), '일치하는 카드가 없습니다.');
      f.type(first);
      f.advance(50);
      await f.reply(1, cards(original));
      if (!mobile) f.input.emit('keydown', { key: 'ArrowDown' });
      f.type(unrelated);
      assert.deepEqual(f.values(), []);
      assert.equal(f.status(), '일치하는 카드가 없습니다.');
      f.advance(100);
      assert.equal(f.requests.length, 2);
      assert.deepEqual(f.values(), []);
      assert.deepEqual(f.selected(), []);
      assert.equal(f.dropdown.style.height, '');
      f.type(narrow);
      assert.deepEqual(f.values(), []);
      f.advance(350);
      assert.equal(f.status(), loadingMessage);
      await f.fail(2);
      assert.equal(f.status(), '카드 추천을 불러오지 못했습니다.');
      assert.deepEqual(f.values(), []);
      if (!mobile) f.input.emit('keydown', { key: 'Tab' });
      assert.deepEqual(f.calls, []);
      f.type('');
      f.type(unrelated);
      assert.equal(f.status(), '일치하는 카드가 없습니다.');
      assert.deepEqual(f.values(), []);
      f.type(narrow);
      f.advance(50);
      assert.equal(f.requests.length, 4);
      await f.reply(3, cards(fresh));
    });
  }

  test(`${device}: 등록 색인에 있는 이름과 0건을 즉시 표시하고 응답 캐시보다 우선한다`, async () => {
    let ready = false;
    const suggestionIndex = {
      get(query, field) {
        assert.equal(field, 'name');
        if (ready) return query === 'ABC' ? [{ type: 'name', value: 'ABC 색인 카드', cid: '52' }] : [];
      },
      canSearch: () => false,
    };
    const f = fixture('name', { registration: true, mobile, suggestionIndex });
    f.type('ABC');
    f.advance(50);
    await f.reply(0, nameCards('ABC 응답 카드'));
    assert.deepEqual(f.values(), ['ABC 응답 카드']);

    ready = true;
    f.type('ABC');
    assert.deepEqual(f.values(), ['ABC 색인 카드']);
    f.type('없음');
    assert.deepEqual(f.values(), []);
    assert.equal(f.status(), '일치하는 카드가 없습니다.');
    f.advance(100);
    assert.equal(f.requests.length, 1);

    f.type('ABC');
    f.options()[0].onclick();
    assert.equal(f.calls[0].value, 'ABC 색인 카드');
    assert.equal(f.calls[0].args[1], '52');
  });

  test(`${device}: 등록 색인은 즉시 조회하고 현재 입력에서 사용 불가일 때 API를 호출한다`, async () => {
    const lookups = [];
    const cacheReads = [];
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const suggestionIndex = {
      get(query) { cacheReads.push(query); },
      canSearch: query => query !== '원격 대기',
      lookup(query, field, limit, signal) {
        return new Promise(resolve => lookups.push({ query, field, limit, signal, resolve }));
      },
    };
    const f = fixture('name', { registration: true, mobile, suggestionIndex });
    f.type('원격 대기');
    f.advance(50);
    assert.equal(f.requests.length, 1);
    if (!mobile) assert.equal(cacheReads.filter(query => query === '원격 대기').length, 2);
    f.type('변경');
    assert.equal(f.requests[0].signal.aborted, true);
    assert.equal(lookups[0].query, '변경');
    assert.equal(lookups[0].field, 'name');
    assert.equal(lookups[0].limit, mobile ? 10 : 8);
    if (!mobile) assert.equal(cacheReads.filter(query => query === '변경').length, 1);
    f.type('최신');
    assert.equal(lookups[0].signal.aborted, true);
    assert.equal(lookups[1].query, '최신');
    lookups[0].resolve(undefined);
    lookups[1].resolve([{ type: 'name', value: '최신 카드', cid: '53' }]);
    await f.reply(0, nameCards('원격 대기 카드'));
    f.advance(100);
    assert.deepEqual(f.values(), ['최신 카드']);
    assert.equal(f.requests.length, 1);

    f.type('비어 있음');
    lookups[2].resolve([]);
    await settle();
    assert.equal(f.status(), '일치하는 카드가 없습니다.');
    assert.equal(f.requests.length, 1);

    f.type('색인 사용 불가');
    lookups[3].resolve(undefined);
    await settle();
    assert.equal(f.requests[1].query, '색인 사용 불가');
    await f.reply(1, nameCards('색인 사용 불가 카드'));
    assert.deepEqual(f.values(), ['색인 사용 불가 카드']);
  });

  test(`${device}: 색인 조회 중 이전 행을 유지하되 선택할 수 없다`, async () => {
    const lookups = [];
    const f = fixture('name', { registration: true, mobile, suggestionIndex: {
      get: query => query === 'ABC' ? [{ type: 'name', value: 'ABC 이전 카드', cid: '52' }] : undefined,
      canSearch: () => true,
      lookup(_query, _field, _limit, signal) {
        return new Promise(resolve => lookups.push({ signal, resolve }));
      },
    } });
    f.type('ABC');
    const [previous] = f.options();
    if (!mobile) f.input.emit('keydown', { key: 'ArrowDown' });
    f.type('DEF');
    assert.equal(f.options()[0], previous);
    assert.deepEqual(f.values(), ['ABC 이전 카드']);
    previous.onclick();
    assert.deepEqual(f.calls, []);
    if (mobile) {
      assert.equal(previous.tabIndex, -1);
      assert.equal(previous.getAttribute('aria-disabled'), 'true');
    } else {
      f.input.emit('keydown', { key: 'ArrowDown' });
      assert.deepEqual(f.selected(), []);
    }
    lookups[0].resolve([{ type: 'name', value: 'DEF 새 카드', cid: '53' }]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.values(), ['DEF 새 카드']);
    assert.notEqual(f.options()[0], previous);
    assert.equal(f.options()[0].getAttribute('aria-disabled'), null);

    f.type('GHI');
    f.input.emit('keydown', { key: 'Enter' });
    assert.equal(lookups[1].signal.aborted, true);
    assert.deepEqual(values(f), ['GHI']);
  });

  test(`${device}: 등록 이름과 번호는 같은 입력에도 서로 다른 후보를 표시한다`, async () => {
    const f = fixture('name', { registration: true, mobile });
    f.type('ABC');
    f.advance(100);
    await f.reply(0, nameCards('ABC 카드'));
    f.open('no');
    f.type('abc', 'no');
    assert.deepEqual(f.values('no'), []);
    f.advance(100);
    assert.equal(f.requests[1].field, 'number');
    await f.reply(1, [numberCard('시험 카드', '1', 'ABC-KR001')]);
    assert.deepEqual(f.values('no'), ['ABC-KR001']);
    f.open('name');
    f.type('ABC');
    assert.deepEqual(f.values(), ['ABC 카드']);
    f.advance(100);
    assert.equal(f.requests.length, 2);
  });

  test(`${device}: 지역 변경 전 등록 응답과 캐시를 현재 지역에 표시하지 않는다`, async () => {
    const f = fixture('name', { registration: true, mobile });
    f.changeRegion('ko');
    f.type('ABC');
    f.advance(100);
    await f.reply(0, nameCards('ABC 카드'));
    f.type('XYZ');
    f.advance(100);
    f.changeRegion('en');
    await f.reply(1, nameCards('XYZ 카드'));
    assert.deepEqual(f.values(), []);
    f.type('ABC');
    assert.deepEqual(f.values(), []);
    f.advance(100);
    assert.equal(f.requests.length, 3);
    await f.reply(2, nameCards('ABC Card'));
    assert.deepEqual(f.values(), ['ABC Card']);
  });

  test(`${device}: confirmed names keep only their matching printing numbers without a catalog request`, async () => {
    const f = fixture('no', { registration: true, mobile });
    f.type('DUNE-KR');
    f.advance(100);
    await f.reply(0, [numberCard('시험 카드', '1', 'DUNE-KR999')]);
    f.row.dataset.searchMode = 'name';
    f.fields.name.input.value = '푸른 눈의 백룡';
    const numbers = ['DUNE-KR002', 'DUNE-KRS01'];
    f.wrapper.dataset.options = JSON.stringify(numbers.map(val => ({ val })));
    f.open('no');
    f.type('DUNE-KR');
    f.advance(100);
    assert.deepEqual(f.values(), numbers);
    f.type('DUNE-KR00');
    assert.deepEqual(f.values(), [numbers[0]]);
    f.advance(100);
    assert.deepEqual(f.values(), [numbers[0]]);
    assert.equal(f.requests.length, 1);
  });

  test(`${device}: 수록번호 후보에서 내부 ID 없이 표시하고 선택한 ID만 보관한다`, () => {
    const f = fixture('no', { registration: true, mobile });
    f.row.dataset.searchMode = 'name';
    f.fields.name.input.value = '푸른 눈의 백룡';
    const labels = ['DL2-001 (다른 팩 · ja)', 'DL2-001 (첫 팩 · ja)'];
    f.wrapper.dataset.options = JSON.stringify(labels.map((text, i) => ({ val: `printing:98${i}`, text, matchValue: 'DL2-001' })));
    f.open('no');
    f.type('DL2-001');
    f.advance(100);
    assert.deepEqual(f.values(), labels);
    if (mobile) f.options()[1].onclick();
    else {
      f.input.emit('keydown', { key: 'ArrowUp' });
      f.input.emit('keydown', { key: 'Enter' });
    }
    assert.equal(f.fields.no.input.value, labels[1]);
    assert.equal(f.fields.no.input.dataset.raw, 'printing:981');
    assert.deepEqual(f.requests, []);
  });

  test(`${device}: a shared number has one option and choosing it opens its card names`, async () => {
    const f = fixture('no', { registration: true, mobile });
    const number = 'DL2-001';
    const names = ['첫 번째 카드', '두 번째 카드'];
    f.type(number);
    f.advance(100);
    await f.reply(0, [numberCard(names[0], '1', number), numberCard(names[1], '2', number)]);
    assert.deepEqual(f.values(), [number]);
    f.options()[0].onclick();
    assert.equal(f.fields.no.input.value, number);
    assert.deepEqual(f.values('name'), names);
    assert.equal(f.requests.length, 1);
    f.options('name')[1].onclick();
    assert.deepEqual(f.calls, [{ field: 'name', value: names[1], args: [true, '2', false, number] }]);
  });

  test(`${device}: 색인에서 고른 수록번호는 정확한 번호의 카드만 확인한다`, async () => {
    const number = 'DL2-001';
    const names = ['첫 번째 카드', '두 번째 카드'];
    const suggestionIndex = {
      get(query, field) {
        assert.equal(field, 'no');
        if (query === 'DL2') return [{ type: 'number', value: number }];
      },
      canSearch: () => false,
    };
    const f = fixture('no', { registration: true, mobile, suggestionIndex });
    f.type('DL2');
    assert.deepEqual(f.values(), [number]);
    assert.deepEqual(f.requests, []);
    f.options()[0].onclick();
    assert.equal(f.requests[0].query, number);
    assert.equal(f.requests[0].field, 'number');
    await f.reply(0, [numberCard(names[0], '1', number), numberCard(names[1], '2', number)]);
    assert.equal(f.fields.no.input.value, number);
    assert.deepEqual(f.values('name'), names);
    f.type('첫', 'name');
    assert.deepEqual(f.values('name'), [names[0]]);
    assert.equal(f.requests.length, 1);
  });
}

test('desktop: Enter after an edit uses the typed name and Tab cannot implicitly confirm a retained suggestion', async () => {
  for (const key of ['Enter', 'Tab']) {
    const f = fixture('name', { registration: true });
    f.type('푸른');
    f.advance(100);
    await f.reply(0, nameCards('푸른 눈의 백룡'));
    f.input.emit('keydown', { key: 'ArrowDown' });
    f.type('푸른 눈');
    assert.deepEqual(f.values(), ['푸른 눈의 백룡']);
    assert.deepEqual(f.selected(), []);
    f.input.emit('keydown', { key });
    f.advance(100);
    assert.deepEqual(values(f), key === 'Enter' ? ['푸른 눈'] : []);
    assert.equal(f.requests.length, 1);
  }
});

test('mobile: Enter uses the edited input with a retained option visible', async () => {
  const f = fixture('name', { registration: true, mobile: true });
  f.type('푸른');
  f.advance(100);
  await f.reply(0, nameCards('푸른 눈의 백룡'));
  f.type('푸른 눈');
  assert.deepEqual(f.values(), ['푸른 눈의 백룡']);
  f.input.emit('keydown', { key: 'Enter' });
  f.advance(100);
  assert.deepEqual(values(f), ['푸른 눈']);
  assert.equal(f.requests.length, 1);
});
