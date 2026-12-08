// 공개 시트 사전 조회는 합성 응답을 사용한다.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function load(file, mocks) {
  const filename = path.join(__dirname, '..', file), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports,
    process: { env: {} }, console: { error() {} }, require(name) {
      if (!(name in mocks)) throw Error(`격리되지 않은 의존성: ${name}`);
      return mocks[name];
    } }, { filename });
  return module.exports;
}
const publicSheets = require('../integrations/googleSheets');
const headers = ['카드 이름', '카드 번호', '레어도', '수량', '보관 위치', '일러스트'];
function migrationService(values) {
  return load('services/migrationService.js', { '../integrations/googleSheets': {
    sheetsReadPublicMyCardRows: async () => values
  }, 'node:crypto': require('node:crypto') });
}

test('MyCard 열 순서와 시트·파일의 수량 호환 및 검증을 보존한다', () => {
  const { parseMyCardRows, validateImportData } = migrationService();
  const parsed = parseMyCardRows([headers, ['카드', 'A', 'SE', 3, '장소', '1'], ['카드', 'A', 'SE', 0, '장소', '1']]);
  assert.equal(parsed.totalQty, 3); assert.equal(parsed.skippedZeroCount, 1);
  const reversed = parseMyCardRows([headers.slice().reverse(), ['2', '장소', 4, 'SE', 'A', '카드']]);
  assert.equal(reversed.data[0].qty, 4);
  const legacy = parseMyCardRows([headers.filter((_, i) => i !== 3), ['카드', 'A', 'SE', '장소', '1']]);
  assert.equal(legacy.totalQty, 1); assert.equal(legacy.legacyQuantity, true);
  assert.throws(() => parseMyCardRows([headers, ['카드', 'A', 'SE', '', '장소', '1']]), { code: 'INVALID_IMPORT' });

  const card = { name: '카드', no: 'A' };
  const parsedFile = validateImportData([card, { ...card, qty: 0 }], { catalogReferences: true });
  assert.equal(parsedFile.totalQty, 1);
  assert.equal(parsedFile.legacyQuantity, true);
  assert.equal(parsedFile.skippedZeroCount, 1);
  for (const qty of ['', -1, 1.5, '2장']) {
    assert.throws(() => validateImportData([{ ...card, qty: 2 }, { ...card, qty }], { catalogReferences: true }),
      { code: 'INVALID_IMPORT' });
  }
});

test('시트 사전 조회는 수량·0장 제외·구형 수량 안내와 내용 식별자를 반환한다', async () => {
  const service = migrationService([headers, ['가상 카드','TEST-KR001','SE',4,'서랍','2'],['가상 카드','TEST-KR001','SE',0,'서랍','2']]);
  const routes = load('routes/integration.js', {
    'firebase-functions/v2/https': {onRequest:(_o, handler)=>handler},
    '../services/adminActionTransport': { forwardAdminRequest: async () => false },
    '../config/firebase': {}, '../utils/auth': {setCors(){}, verifyAppCheck:async()=>true},
    '../utils/safeError': {safeErrorSummary:()=>({type:'internal_error'})},
    '../integrations/googleSheets': publicSheets,
    '../services/migrationService':service, '../integrations/discord':{}
  });
  const res = {set(){},status(){return this;},json(body){this.body=body;}};
  await routes.checkSheet({method:'GET',query:{targetId:'a'.repeat(30)}},res);
  assert.equal(res.body.status,'OK'); assert.equal(res.body.totalQty,4);
  assert.equal(res.body.skippedZeroCount,1); assert.equal(res.body.rowCount,1);
  assert.match(res.body.fingerprint,/^[0-9a-f]{64}$/);
});

test('사전 조회는 App Check·GET·ID를 확인하고 접근 거부와 일시 장애를 구분한다', async () => {
  for (const scenario of [
    {method:'POST',id:'a'.repeat(30),expected:405,reads:0},
    {method:'GET',id:['a'.repeat(30)],expected:400,reads:0},
    {method:'GET',id:'a'.repeat(30),app:false,expected:403,reads:0},
    {method:'GET',id:'a'.repeat(30),code:'PUBLIC_SHEET_NO_ACCESS',expected:200,status:'NO_ACCESS',reads:1},
    {method:'GET',id:'a'.repeat(30),code:'PUBLIC_SHEET_UNAVAILABLE',expected:503,reads:1},
    {method:'GET',id:'a'.repeat(30),code:'INVALID_IMPORT',expected:200,status:'INVALID_DATA',reads:1}
  ]) {
    let reads=0;
    const routes=load('routes/integration.js', {
      'firebase-functions/v2/https': {onRequest:(_o,handler)=>handler},
      '../services/adminActionTransport': {forwardAdminRequest:async()=>false},
      '../config/firebase':{},
      '../utils/auth': {setCors(){},verifyAppCheck:async(_req,res)=>{if(scenario.app===false){res.status(403).json({success:false});return false;}return true;}},
      '../utils/safeError':{safeErrorSummary:()=>({type:'internal_error'})},
      '../integrations/googleSheets':publicSheets,
      '../services/migrationService':{migrationFetchPublicMyCardData:async()=>{reads++;throw Object.assign(new Error('합성 오류'),{code:scenario.code});}}
    });
    const res={statusCode:200,set(name,value){this[name]=value;},status(code){this.statusCode=code;return this;},json(body){this.body=body;}};
    await routes.checkSheet({method:scenario.method,query:{targetId:scenario.id}},res);
    assert.equal(res.statusCode,scenario.expected); assert.equal(reads,scenario.reads);
    assert.equal(res['Cache-Control'],'no-store');
    if(scenario.status) assert.equal(res.body.status,scenario.status);
  }
});
