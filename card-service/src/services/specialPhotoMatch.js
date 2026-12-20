'use strict';

// Draw2에 개별 분류가 없는 특수판용이다. 입력은 기존 224×224 RGB 텐서 그대로다.
// 인쇄 글자·테두리를 피하고 그림 안쪽 16×16칸의 밝기 변화 방향만 비교한다.
const SIZE = 224, AREA = SIZE * SIZE, STRIDE = SIZE + 1, CELLS = 16;
const EDGES = 2 * CELLS * (CELLS - 1);

function integralImage(rgb) {
  if (rgb.length !== 3 * AREA) throw Error('사진 검색 텐서 크기를 확인하세요.');
  const sum = new Float64Array(STRIDE * STRIDE);
  for (let y = 0; y < SIZE; y++) {
    let row = 0;
    for (let x = 0; x < SIZE; x++) {
      const p = y * SIZE + x;
      row += .299 * rgb[p] + .587 * rgb[AREA+p] + .114 * rgb[2*AREA+p];
      const index = y * STRIDE + x + 1;
      sum[index + STRIDE] = sum[index] + row;
    }
  }
  return sum;
}

function gradients(sum, scale, dx, dy) {
  const cells = new Float32Array(CELLS * CELLS);
  const changes = new Float32Array(EDGES);
  let count = 0;
  for (let y = 0; y < CELLS; y++) {
    const top = Math.round(98 + dy + (y - 8) * 6 * scale);
    const bottom = Math.round(98 + dy + (y - 7) * 6 * scale);
    for (let x = 0; x < CELLS; x++) {
      const left = Math.round(112 + dx + (x - 8) * 9 * scale);
      const right = Math.round(112 + dx + (x - 7) * 9 * scale);
      const p = y * CELLS + x;
      cells[p] = (sum[bottom*STRIDE+right] - sum[bottom*STRIDE+left]
        - sum[top*STRIDE+right] + sum[top*STRIDE+left]) / ((right-left)*(bottom-top));
      if (x) changes[count++] = cells[p] - cells[p-1];
      if (y) changes[count++] = cells[p] - cells[p-CELLS];
    }
  }
  // 변화가 약한 칸은 반사와 압축에 민감하므로 비교에서 제외한다.
  let energy = 0;
  for (const v of changes) energy += v * v;
  const threshold = Math.max(.035, .65 * Math.sqrt(energy / EDGES));
  const bits = Buffer.alloc(EDGES / 4);
  for (let i = 0; i < EDGES; i++) {
    if (Math.abs(changes[i]) >= threshold) bits[i >> 2] |= (changes[i] > 0 ? 1 : 2) << (2 * (i % 4));
  }
  return bits;
}

function fingerprint(rgb) {
  return gradients(integralImage(rgb), 1, 0, 0).toString('base64');
}

// 같은 원화가 일반 몬스터와 토큰에 함께 쓰인 경우를 구별한다.
// 이름·레벨 주변 띠의 RGB 비율만 취해 사진의 전체 노출 차이를 완화한다.
function frameColor(rgb) {
  const channels = [0, 0, 0];
  for (let y = 14; y < 31; y++) {
    for (let x = 49; x < 170; x++) {
      const offset = y * SIZE + x;
      for (let i = 0; i < 3; i++) channels[i] += 1 + rgb[i * AREA + offset];
    }
  }
  const total = channels.reduce((a, b) => a + b);
  return channels.map(v => Math.round(v * 1000 / (total || 1)));
}

const ones = Uint8Array.from({length:256}, (_,n) => n.toString(2).replaceAll('0','').length);
function createMatcher(rows) {
  const references = rows.map(({ pattern, frame, ...card }) => {
    const bits = Buffer.from(pattern,'base64');
    if (bits.length !== EDGES / 4) throw Error('특수판 사진 색인이 손상되었습니다.');
    return {card, frame, bits, count:bits.reduce((n,v) => n + ones[v],0)};
  });
  return rgb => {
    const sum = integralImage(rgb);
    const best = references.map(() => ({score:0}));
    function compare(scale,dx,dy) {
      const query = gradients(sum, scale, dx, dy);
      const count = query.reduce((n,v) => n + ones[v],0);
      if (count < 64) return;
      for (let i = 0; i < references.length; i++) {
        const reference = references[i];
        let same = 0;
        for (let j = 0; j < query.length; j++) same += ones[query[j] & reference.bits[j]];
        const score = 2 * same / (count + reference.count);
        if (score > best[i].score) best[i] = {score,scale,dx,dy};
      }
    }
    // 브라우저가 카드 테두리를 빼고 원근을 보정하면 그림의 중심도 움직인다.
    // 먼저 넓은 간격으로 탐색한 다음 근거가 있는 위치 주변만 정밀 비교한다.
    for (const scale of [1,.9,1.1]) for (const dx of [0,-6,6]) for (const dy of [0,-4,4,-8,8]) {
      compare(scale,dx,dy);
    }
    for (const {score,scale,dx,dy} of best.slice()) {
      if (score < .46 || score >= .9) continue;
      for (const zoom of [-.06,-.03,0,.03,.06]) {
        for (let x = dx-3; x <= dx+3; x++) for (let y = dy-2; y <= dy+2; y++) {
          compare(scale+zoom,x,y);
        }
      }
    }
    const scores = best.map(candidate => candidate.score);
    const first = Math.max(...scores);
    if (first < .68 || scores.filter(score => first - score < .1).length !== 1) return null;
    const { card, frame } = references[scores.indexOf(first)];
    const color = frameColor(rgb);
    if (frame && frame.some((channel,i) => Math.abs(channel - color[i]) > 80)) return null;
    return { ...card, similarity:Number(first.toFixed(5)) };
  };
}

module.exports = { fingerprint, frameColor, createMatcher };
