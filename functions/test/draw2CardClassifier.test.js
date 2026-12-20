const test = require('node:test');
const assert = require('node:assert/strict');

const classifier = require('../services/draw2CardClassifierService');
const { createMatcher, fingerprint, frameColor } = require('../services/specialPhotoMatch');
const specialIndex = require('../services/specialPhotoIndex');

test('사진 검색은 음수 카드·도안 ID를 보존하되 공유 패스코드만으로 일반판을 특수판으로 바꾸지 않는다', () => {
  const entries = [
    { sourceImageId:'17',cid:'-2147483648',ciid:1 },
    { sourceImageId:'18',cid:'12539',ciid:-1 },
    { sourceImageId:'19',cid:'12539',ciid:-1 },
    { sourceImageId:'19',cid:'12539',ciid:1 },
    { sourceImageId:'20',cid:'-1',ciid:1 },
    { sourceImageId:'20',cid:'10327',ciid:1 },
    { sourceImageId:'21',cid:'0',ciid:1 },
    { sourceImageId:'22',cid:'-2147483649',ciid:1 },
    { sourceImageId:'23',cid:'-8',ciid:0 },
    { sourceImageId:'24',cid:'-8',ciid:2147483648 },
    { sourceImageId:'25',cid:'-01',ciid:1 },
    { sourceImageId:'26',cid:'-8',ciid:'1e2' },
  ];
  for (const files of [entries, [...entries].reverse()]) {
    const index = classifier.buildPasscodeIndex({files});
    assert.equal(index.size,4);
    assert.deepEqual(index.get('17'),{cid:'-2147483648',ciid:1});
    assert.deepEqual(index.get('18'),{cid:'12539',ciid:-1});
    assert.deepEqual(index.get('19'),{cid:'12539',ciid:1});
    assert.deepEqual(index.get('20'),{cid:'10327',ciid:1});
  }
});

test('특수판 특징은 분명한 일치만 허용하고 평면·동점은 기존 Draw2 경로에 맡긴다', () => {
  const rgb = Float32Array.from({length:3*224*224},(_,i) =>
    Math.sin((i%224)*.2) + Math.cos(Math.floor((i%(224*224))/224)*.28));
  const pattern = fingerprint(rgb);
  const row = {cid:'-2',ciid:1,artworkKey:'-2:en:1',pattern};
  const match = createMatcher([row]);
  assert.deepEqual(match(rgb),{cid:'-2',ciid:1,artworkKey:'-2:en:1',similarity:1});
  assert.equal(match(new Float32Array(rgb.length)),null);
  assert.equal(createMatcher([row,{...row,cid:'-3',artworkKey:'-3:en:1'}])(rgb),null);
  assert.throws(()=>createMatcher([{pattern:'broken'}]),/손상/);
  assert.equal(new Set(specialIndex.map(row=>row.pattern)).size,9);
  assert.ok(specialIndex.every(row => row.frame?.length === 3));
  assert.deepEqual(specialIndex.map(row=>row.artworkKey).sort(),
    ['-1:en:1','-2:en:1','-3:en:1','-4:ja:1','-5:ja:1','-6:ja:1','-7:ja:1','-8:ja:1','12539:ja:-1']);
});

test('사진 검색은 원근 보정 후의 그림 이동을 허용하고 같은 그림의 다른 프레임은 거른다', () => {
  function sample(scale, dx, dy, color) {
    const area = 224 * 224;
    return Float32Array.from({length:3*area}, (_,i) => {
      const x = i % 224, y = Math.floor((i % area) / 224);
      if (y < 33) return color[Math.floor(i / area)];
      const u = (x-112-dx) / scale, v = (y-98-dy) / scale;
      return .5 * Math.sin(.37*u + .12*v) + .5 * Math.cos(.24*v - .002*u*u);
    });
  }
  const brown = [.5,0,-.5];
  const rgb = sample(1,0,0,brown);
  const match = createMatcher([{cid:'-5',frame:frameColor(rgb),pattern:fingerprint(rgb)}]);
  assert.equal(match(sample(1.07,3,-6,brown))?.cid,'-5');
  assert.equal(match(sample(1,0,0,[0,0,0])),null);
});

test('일러스트 동기화 매니페스트의 패스코드를 CID와 ciid로 변환한다', () => {
  const index = classifier.buildPasscodeIndex({ files: {
    13243124: { cid: '22694', ciid: 2 },
    13243125: { cid: '22694', ciid: 1 },
    invalid: { cid: '1', ciid: 1 },
  } }, true);
  assert.deepEqual(index.get('13243124'), { cid: '22694', ciid: 2 });
  assert.deepEqual(index.get('13243125'), { cid: '22694', ciid: 1 });
  assert.equal(index.has('invalid'), false);
});

test('배포용 일러스트 인덱스의 sourceImageId를 CID로 변환한다', () => {
  const index = classifier.buildPasscodeIndex({ files: {
    '22694_2': { sourceImageId: '13243124', cid: '22694', ciid: 2 },
    '22694_1': { sourceImageId: '13243124', cid: '22694', ciid: 1 },
  } });
  assert.deepEqual(index.get('13243124'), { cid: '22694', ciid: 1 });
});

test('Draw2 로짓에서 점수순 후보와 공식 카드명을 만든다', () => {
  const result = classifier.topCandidates(new Float32Array([1, 3, 2]), {
    0: 'First-100', 1: 'Second-200', 2: 'Third-300',
  }, { 200: { EN: 'Second Card' } }, 2);
  assert.deepEqual(result.map(item => item.passcode), ['200', '300']);
  assert.equal(result[0].cardName, 'Second Card');
  assert.ok(result[0].score > result[1].score);
});

test('잘못된 이미지 입력을 거부한다', () => {
  assert.throws(() => classifier.decodeImage('not base64!'), /base64/);
});
