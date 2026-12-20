const test = require('node:test');
const assert = require('node:assert/strict');

const images = require('../public/illustration-images');

test('특별판 CIID는 부호를 유지하고 공식 키와 구분한다', () => {
  assert.equal(images.ciidValue(-1), '-1');
  assert.equal(images.label('-1'), '특별판 1');
  for (const id of ['-0', '-01', '-2147483649', '-1st']) assert.equal(images.ciidValue(id), '');
  assert.equal(images.officialArtworkKey({ cid: '12539', locale: 'ja', ciid: -1 }), null);
});

test('CID와 ciid로 표시용 인덱스 키를 만든다', () => {
  assert.equal(images.normalizeKey('4007', 2), '4007_2');
  assert.equal(images.normalizeKey('', 1), null);
  assert.equal(images.normalizeKey('4007', 0), null);
});

test('HD Arts는 공식 CID·CIID·locale이 모두 일치할 때만 연결한다', () => {
  const bindings = {
    '4842:ja:1': { id: '83764718', kind: 'art' },
    '4842:en:1': { id: '83764719', kind: 'art' },
    '7445:ja:2': { id: '48130398', kind: 'overframe' },
  };
  const source = { cid: '4842', ciid: 1, locale: 'ja', imageCiid: 2 };
  assert.equal(images.resolveHdArts(source, bindings)?.id, '83764718');
  assert.equal(images.resolveHdArts({ ...source, locale: 'en' }, bindings)?.id, '83764719');
  assert.equal(images.resolveHdArts({ ...source, locale: 'ko' }, bindings), null);
  assert.equal(images.resolveHdArts({ ...source, ciid: 2 }, bindings), null);
  assert.equal(images.resolveHdArts({ ...source, cid: '7445' }, bindings), null);
  assert.deepEqual(images.resolveHdArts({ cid: '7445', ciid: 2, locale: 'ja' }, bindings), {
    id: '48130398', kind: 'overframe', url: '/_review/hd-arts/48130398.jpg',
  });
});

test('불연속 CIID와 표시 라벨을 구분한다', () => {
  assert.deepEqual([1, 9, 15, 21, 112].map(images.label), ['기본', '9th', '15th', '21st', '112th']);
  assert.deepEqual(['기본', '2nd', '15th'].map(images.ciidValue), ['1', '2', '15']);
  assert.equal(images.ciidValue('unknown'), '');
});
test('판본명은 이미지 번호 대신 원본 언어와 공식 CIID를 쓴다', () => {
  assert.equal(images.editionLabel({locale:'ko',ciid:2,imageCiid:1}), '한글판 2nd');
  assert.equal(images.editionLabel({locale:'ja',ciid:1}, 3), '일본판 기본');
  assert.equal(images.editionLabel({locale:'pt',ciid:11}), '포르투갈판 11th');
  assert.equal(images.editionLabel({}, 2), '판본 미확인 2nd');
});

test('이미지 200개를 64개씩 나누고 중복 발급을 합쳐 만료 직전에 갱신한다', async () => {
  const create = require('../public/artwork-access.js');
  const requests=[];
  let now=100000;
  const access=create(async paths => {
    requests.push(paths.length);
    return {urls:paths.map(path=>path+'?expires='+requests.length),validFor:600};
  },()=>now);
  const paths=Array.from({length:200},(_,i)=>'/api/v2/artwork-sources/'+(i+1)+'.webp');
  const first=await Promise.all([...paths,...paths].map(path=>access.resolveUrl(path)));
  assert.deepEqual(requests,[64,64,64,8]);
  assert.equal(first[0],first[200]);
  now+=569000;
  assert.equal(await access.resolveUrl(paths[0]),first[0]);
  now+=2000;
  assert.notEqual(await access.resolveUrl(paths[0]),first[0]);
  assert.equal(requests.length,5);
  assert.equal(await access.resolveUrl('/other.webp'),'/other.webp');
});

test('발급 장애 때 서명 없는 주소로 요청하지 않고 다음 시도에서 복구한다',async()=>{
  let calls=0;
  const access=require('../public/artwork-access.js')(async paths=>{
    if(!calls++)throw Error('network');
    return {urls:paths.map(path=>path+'?expires=2'),validFor:600};
  });
  const path='/api/illustrations/4007_1.webp';
  await assert.rejects(access.resolveUrl(path));
  assert.equal(await access.resolveUrl(path),path+'?expires=2');
});

test('목록 미리보기 취소는 같은 일러스트를 기다리는 다른 화면의 발급을 유지한다', async () => {
  const jobs = [];
  const access = require('../public/artwork-access.js')((paths, signal) =>
    new Promise(resolve => jobs.push({signal, finish: () => resolve({
      urls: paths.map(path => path + '?expires=1'), validFor: 600
    })})));
  for (const sharedFirst of [true, false]) {
    const path = '/api/v2/artwork-sources/' + (sharedFirst ? 1 : 2) + '.webp';
    const preview = new EventTarget();
    const controller = new AbortController();
    let errors = 0;
    preview.addEventListener('error', () => errors++);
    let shared;
    if (sharedFirst) shared = access.resolveUrl(path);
    access.assign(preview, path, controller.signal);
    if (!sharedFirst) shared = access.resolveUrl(path);
    await Promise.resolve();
    assert.equal(jobs.length, sharedFirst ? 1 : 2);
    controller.abort();
    assert.equal(jobs.filter(job => !job.signal?.aborted).length, 1);
    for (const job of jobs.splice(0)) job.finish();
    assert.equal(await shared, path + '?expires=1');
    assert.equal(preview.src, undefined);
    assert.equal(errors, 0);
  }
});

test('5005에서는 로컬 HD Arts 연결과 제삼자 CDN 대신 운영 이미지 중계만 사용한다', () => {
  const context = { location:{port:'5005'} };
  const code = require('node:fs').readFileSync(require.resolve('../public/illustration-images'), 'utf8');
  require('node:vm').runInNewContext(code, context);
  const api = context.IllustrationImages;
  assert.equal(api.resolveHdArts({cid:'4842',ciid:1,locale:'ja'}, {'4842:ja:1':{id:'1',kind:'art'}}), null);
  const index = {files:{'4842_1':{sourceImageId:'123',cdnAvailable:true}}};
  const result = api.resolveFromIndex(index,'4842',1);
  assert.equal(result.primaryUrl, null);
  assert.equal(result.fallbackUrl, '/api/illustrations/4842_1.webp');
  assert.ok(images.resolveFromIndex(index,'4842',1).primaryUrl);
});
