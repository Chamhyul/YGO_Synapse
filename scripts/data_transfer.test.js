const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../public/data-transfer');
const headers = ['카드 이름', '카드 번호', '레어도', '수량', '보관 위치', '일러스트'];
const row = ['쉼표, "따옴표"\n이름', 'AB-KR001', '레어', 7, '서랍, A', '2'];
test('참조를 지정하지 않은 CSV는 내부 식별자를 제외한 기존 6열을 유지한다', () => {
  const native = [...row, '4007', 'item-id', 'printing-id', 'variant-id', 'location-id'];
  const rows = api.parseCsv(api.toCsv([native]));
  assert.deepEqual(rows, [headers, row.map(String)]);
});
test('7열 CSV는 v1 카탈로그 참조·미매칭 표시·빈 참조를 구분한다', () => {
  const references = ['v1:30:4007:10:8:3', 'v1:unmatched', ''];
  const csv = api.toCsv([row, row, row], references);
  const parsed = api.parseRows(api.parseCsv(csv));
  assert.deepEqual(parsed.data.map(item => item.catalogRef), [references[0], references[1], undefined]);
  assert.throws(() => api.parseRows(api.parseCsv(api.toCsv([row], ['v2:30']))), /카탈로그 참조 형식/);
});
test('카탈로그 참조에서 음수 CID와 별도 일러스트 열의 음수 CIID가 왕복하며 다른 ID는 양수만 받는다', () => {
  const refs = ['v1:30:-8:10:12:1', 'v1:31:12539:10:13:1', 'v1:1:-2147483648:2:3:4', 'v1:1:2147483647:2:3:4'];
  const cards = refs.map((_, i) => [...row.slice(0, 5), i === 1 ? -1 : 1]);
  for (const locations of [undefined, [{name:row[4], isDeck:true}]]) {
    const {data} = api.parseRows(api.parseCsv(api.toCsv(cards, refs, locations)));
    assert.deepEqual(data.map(item => item.catalogRef), refs);
    assert.deepEqual(data.map(item => item.illust), ['1', '-1', '1', '1']);
  }
  for (const ref of ['v1:-1:2:3:4:5', 'v1:1:2:-3:4:5', 'v1:1:2:3:-4:5', 'v1:1:2:3:4:-5',
    ...['0', '-0', '-01', '01', '-2147483649', '2147483648'].map(cid => 'v1:1:' + cid + ':3:4:5')]) {
    assert.throws(() => api.parseRows(api.parseCsv(api.toCsv([row], [ref]))), {code:'INVALID_CATALOG_REFERENCE'});
  }
});
test('일러스트 공란은 참조가 있는 파일에서만 그대로 보내고 기존 파일에는 1을 적용한다', () => {
  const blank = [...row.slice(0, 5), ''];
  const refs = ['v1:30:-8:10:12:1', 'v1:unmatched', ''];
  const parsed = api.parseRows([[...headers, '카탈로그 참조'], ...refs.map(ref => [...blank, ref])]);
  assert.deepEqual(parsed.data.map(item => item.illust), ['', '', '1']);
  assert.equal(api.parseRows([headers, blank]).data[0].illust, '1');
});
test('UTF-8 BOM CSV 내보내기를 재입력해 수량·쉼표·인용·개행·일러스트를 보존한다', () => {
  const csv = api.toCsv([row]);
  for (const text of [csv, csv.replace(/^\uFEFF/, '')]) {
    const parsed = api.parseRows(api.parseCsv(text));
    assert.deepEqual(parsed.data, [{ name: row[0], no: row[1], rare: row[2], qty: 7, loc: row[4], illust: '2' }]);
    assert.equal(parsed.totalQty, 7);
  }
});
test('열 순서 변경, 수량 없는 예전 파일, 0장 제외를 구분한다', () => {
  const order = [5, 4, 3, 2, 1, 0];
  const parsed = api.parseRows([order.map(i => headers[i]), order.map(i => row[i]), order.map(i => i === 3 ? 0 : row[i])]);
  assert.equal(parsed.skippedZeroCount, 1);
  assert.equal(parsed.totalQty, 7);
  const noQuantity = api.parseRows([headers.filter((_, i) => i !== 3), row.filter((_, i) => i !== 3)]);
  assert.equal(noQuantity.legacyQuantity, true);
  assert.equal(noQuantity.data[0].qty, 1);
});
test('빈값·음수·소수·텍스트·과도한 수량과 헤더 오류는 전체 가져오기를 거부한다', () => {
  for (const qty of ['', undefined, -1, 1.2, '2장', '1.2', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => api.parseRows([headers, [...row.slice(0, 3), qty, ...row.slice(4)]]));
  }
  assert.throws(() => api.parseRows([headers.filter(h => h !== '일러스트'), row]));
  assert.throws(() => api.parseRows([[...headers, '수량'], row]));
  assert.throws(() => api.parseRows([headers, [...row.slice(0, 3), 0, ...row.slice(4)]]), /0인 1개/);
});
test('닫히지 않은 인용 및 인용 후 잘못된 CSV 텍스트를 거부한다', () => {
  for (const csv of ['"unterminated', '"a"x,b', 'a"b,c']) assert.throws(() => api.parseCsv(csv));
});
test('위치 유형과 빈 위치를 카탈로그 참조 유무와 관계없이 복원한다', () => {
  const places = [{name:row[4], isDeck:true}, {name:'빈 보관함'}, {name:'빈 덱', isDeck:true}];
  for (const refs of [undefined, ['v1:unmatched']]) {
    const csv = api.parseCsv(api.toCsv([row], refs, places));
    assert.equal(csv[0].at(-1), '위치 유형');
    const parsed = api.parseRows(csv);
    assert.equal(parsed.totalQty, 7);
    assert.equal(parsed.emptyLocationCount, 2);
    assert.equal(parsed.data[0].isDeck, true);
    assert.deepEqual(parsed.data.slice(1), [
      {loc:'빈 보관함', isDeck:false, locationOnly:true}, {loc:'빈 덱', isDeck:true, locationOnly:true}
    ]);
  }
  assert.equal(api.parseRows(api.parseCsv(api.toCsv([], [], places))).emptyLocationCount, 3);
});
test('빈 유형은 보관함이며 잘못된 유형과 한 위치의 상충하는 유형을 거부한다', () => {
  const columns = [...headers, '위치 유형'];
  assert.equal(api.parseRows([columns,[...row,'']]).data[0].isDeck, false);
  assert.throws(() => api.parseRows([columns,[...row,'기타']]), /위치 유형/);
  assert.throws(() => api.parseRows([columns,[...row,'덱'],[...row,'보관함']]), /위치 유형/);
});
