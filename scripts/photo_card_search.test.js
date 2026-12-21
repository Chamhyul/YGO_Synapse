const test = require('node:test');
const assert = require('node:assert/strict');
const photo = require('../public/photo-card-search');

test('겹치는 검출 영역은 점수가 높은 영역 하나로 병합한다', () => {
  const result = photo.normalizeRegions([
    { x: .1, y: .1, width: .4, height: .6, score: 2 },
    { x: .11, y: .11, width: .39, height: .59, score: 1 },
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].score, 2);
});

test('카드 외곽선 안에 포함된 내부 테두리는 별도 카드로 세지 않는다', () => {
  const result = photo.normalizeRegions([
    { x: .2, y: .1, width: .3, height: .55, score: 2 },
    { x: .24, y: .2, width: .2, height: .32, score: 1 },
  ]);
  assert.equal(result.length, 1);
});

test('사진 대부분을 차지하는 보호판이나 배경 사각형은 제외한다', () => {
  const result = photo.normalizeRegions([
    { x: .02, y: .02, width: .9, height: .9, score: 3 },
    { x: .18, y: .1, width: .58, height: .82, score: 2 },
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].width, .58);
});

test('사진의 두 가장자리에 붙은 프레임 윤곽은 카드로 선택하지 않는다', () => {
  const result = photo.normalizeRegions([
    { x: 0, y: 0, width: .72, height: .9, score: 3 },
    { x: .16, y: .14, width: .55, height: .78, score: 2 },
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].x, .16);
});

test('복수 카드 사진에서 중앙 면적보다 지나치게 큰 묶음 후보를 제외한다', () => {
  const cards = [
    { x: .05, y: .05, width: .2, height: .32, score: 2 },
    { x: .3, y: .05, width: .2, height: .32, score: 2 },
    { x: .05, y: .5, width: .2, height: .32, score: 2 },
    { x: .3, y: .5, width: .2, height: .32, score: 2 },
  ];
  const result = photo.normalizeRegions([
    { x: .02, y: .03, width: .46, height: .38, score: 4 },
    ...cards,
  ]);
  assert.equal(result.length, 4);
  assert.ok(result.every(region => region.width === .2));
});

test('분석 영역은 최대 100개로 제한한다', () => {
  const regions = Array.from({ length: 110 }, (_, index) => ({
    x: (index % 11) * .09, y: Math.floor(index / 11) * .095,
    width: .07, height: .07, score: index,
  }));
  assert.equal(photo.MAX_REGIONS, 100);
  assert.equal(photo.ANALYSIS_BATCH_SIZE, 10);
  assert.equal(photo.normalizeRegions(regions).length, 100);
});

test('검출 영역을 위에서 아래로, 같은 행에서는 왼쪽에서 오른쪽으로 정렬한다', () => {
  const regions = [
    { id: 'bottom', x: .45, y: .75, width: .1, height: .15 },
    { id: 'top-right', x: .7, y: .05, width: .1, height: .15 },
    { id: 'middle-left', x: .25, y: .4, width: .1, height: .15 },
    { id: 'top-left', x: .1, y: .04, width: .1, height: .15 },
    { id: 'middle-right', x: .6, y: .41, width: .1, height: .15 },
  ];
  assert.deepEqual(photo.sortRegionsReadingOrder(regions).map(region => region.id), [
    'top-left', 'top-right', 'middle-left', 'middle-right', 'bottom',
  ]);
});

test('Draw2 분류에는 검출한 카드 전체를 정사각형으로 원근 보정해 사용한다', () => {
  assert.equal(photo.CARD_ART_CROPS.length, 1);
  photo.CARD_ART_CROPS.forEach(crop => {
    assert.deepEqual(crop, { x: 0, y: 0, width: 1, height: 1 });
  });
});

test('한 장의 사진에서 떨어진 복수 카드 외곽선을 각각 검출한다', () => {
  const width = 180, height = 120, data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) data[index * 4 + 3] = 255;
  const rectangle = (left, top, right, bottom) => {
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      if (x !== left && x !== right && y !== top && y !== bottom) continue;
      const offset = (y * width + x) * 4;
      data[offset] = data[offset + 1] = data[offset + 2] = 255;
    }
  };
  rectangle(12, 12, 48, 72);
  rectangle(105, 24, 141, 84);
  const regions = photo.detectRegionsFromImageData({ data, width, height });
  assert.equal(regions.length, 2);
});

test('회전된 네 꼭짓점을 좌상단부터 시계 방향으로 정렬한다', () => {
  assert.deepEqual(photo.orderQuad([
    { x: 90, y: 90 }, { x: 10, y: 10 }, { x: 90, y: 10 }, { x: 10, y: 90 },
  ]), [
    { x: 10, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 90 }, { x: 10, y: 90 },
  ]);
});

test('카드 비율의 사각형만 정규화 영역으로 변환한다', () => {
  const worker = { self: {} };
  const source = require('node:fs').readFileSync(require.resolve('../public/photo-card-worker.js'), 'utf8');
  require('node:vm').runInNewContext(source, worker);
  const card = worker.regionFromQuad([
    { x: 10, y: 10 }, { x: 69, y: 10 }, { x: 69, y: 96 }, { x: 10, y: 96 },
  ], 100, 120, .4);
  assert.ok(card);
  assert.equal(card.polygon.length, 4);
  assert.equal(worker.regionFromQuad([
    { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 20 }, { x: 0, y: 20 },
  ], 100, 100, .2), null);
});


test('사진 등록은 조회 후 재사용 행과 새 행에 각각 1장을 채우고 기존 수량을 유지한다', async () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const source = fs.readFileSync(require.resolve('../public/photo-card-search'), 'utf8');
  const finish = source.slice(source.indexOf('    async function finishRegistration('), source.indexOf('    function render()'));
  for (const mobile of [false, true]) {
    const rows = [];
    function addRow() {
      const name = { value: '', dataset: {} }, qty = { value: '', dataset: {} };
      const row = { name, qty, isConnected: true, querySelectorAll: () => [name, qty],
        querySelector: key => ({ '[data-field="name"]': name, '[data-field="qty"]': qty })[key] };
      rows.push(row);
      return row;
    }
    addRow().qty.value = '5';
    addRow();
    await vm.runInNewContext(finish + '\nfinishRegistration()', {
      state: { regions: [{ selected: { cardName: 'A' } }, { manualName: 'B' }, { selected: { cardName: 'C' } }] },
      document: { documentElement: { classList: { contains: () => mobile } }, getElementById: () => ({ querySelectorAll: () => rows }) },
      root: {}, closeRegistrationSheet() {}, desktopAddEntry: addRow, mobileAddEntry: addRow, getActiveContainer: input => rows.find(row => row.name === input),
      async fetchCardByName(input) {
        rows.find(row => row.name === input).qty.value = input.value === 'C' ? '3' : '';
      },
    });
    assert.deepEqual(rows.map(row => [row.name.value, row.qty.value]), [['', '5'], ['A', '1'], ['B', '1'], ['C', '3']]);
  }
});

test('사진 등록의 모바일 공통 입력창은 취소 때 입력을 버리고 확인한 이름만 반영한다', () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const photoSource = fs.readFileSync(require.resolve('../public/photo-card-search'), 'utf8');
  const appSource = fs.readFileSync(require.resolve('../public/script'), 'utf8');
  const route = photoSource.slice(photoSource.indexOf("        host.querySelector('[data-mobile-manual-option]')"),
    photoSource.indexOf("        host.querySelector('[data-photo-reset-manual]')?.addEventListener"));
  const confirm = photoSource.slice(photoSource.indexOf('    async function confirmManualSelection('),
    photoSource.indexOf('    function resetManualSelection('));
  const overlay = appSource.slice(appSource.indexOf('function openSheetInputOverlay('), appSource.indexOf('function closePackLookupInput('));
  const select = appSource.slice(appSource.indexOf('function selectOverlayItem('), appSource.indexOf('\nfunction ', appSource.indexOf('function selectOverlayItem(')));
  let onClick, onDismiss, onClosed, rendered = 0;
  const trigger = { addEventListener(kind, listener) { assert.equal(kind, 'click'); onClick = listener; } };
  const input = { value: '', setAttribute() {} };
  const sheet = { dataset: {}, hidden: true, setAttribute() {} };
  const elements = new Map([['mobile-sheet-input-overlay', sheet], ['overlay-search-input', input],
    ['overlay-clear-btn', {}], ['overlay-suggestions-list', { style: {}, dataset: {} }]]);
  const selected = { id: 'photo-1', manualName: '원래 카드', selected: { name: '기존 선택' }, status: 'selected' };
  const host = { contains: () => false, querySelector: selector => selector === '[data-mobile-manual-option]' ? trigger : null };
  const context = vm.createContext({
    document: { getElementById: id => elements.get(id) }, host, selected, ui: {}, msg: String.raw, appMsg: String.raw,
    state: { selectedId: selected.id, revision: 1, regions: [selected], root: host },
    activeOverlayType: '', packOverlaySelect: null, packOverlayLastSuggestions: [], registrationOverlayLastSuggestions: [],
    mobileAutoLocationOverlay: 'auto-location',
    focusModalReturnTarget() {}, showOverlaySuggestions() {},
    isManagedSheetOpen: element => !element.hidden,
    openManagedSheet(element, options) {
      assert.equal(options.trigger, trigger);
      assert.equal(options.initialFocus, input);
      element.hidden = false;
      onDismiss = options.onDismiss;
    },
    closeManagedSheet(element, options) { element.hidden = true; onClosed = options.onClose; },
    openManualNameSheet() { assert.fail('사진 등록에서 전용 구형 입력창을 열었다'); },
    render() { rendered++; },
  });
  vm.runInContext([overlay, select, confirm, route].join('\n'), context);
  onClick({ currentTarget: trigger });
  assert.equal(sheet.dataset.sheetInputType, 'photo-name');
  input.value = '취소할 카드'; onDismiss();
  assert.equal(selected.manualName, '원래 카드');
  assert.equal(selected.selected.name, '기존 선택');
  assert.equal(rendered, 0);

  onClick({ currentTarget: trigger });
  assert.equal(input.value, '원래 카드');
  context.selectOverlayItem('   수정한 카드   ');
  assert.equal(selected.manualName, '원래 카드');
  onClosed();
  assert.equal(selected.manualName, '수정한 카드');
  assert.equal(selected.selected, null);
  assert.equal(selected.status, 'manual');
  assert.equal(selected.reviewed, true);
  assert.equal(rendered, 1);
});
