'use strict';

// 로컬 검수 전처리. 로그인·요청 처리 경로에는 OpenCV를 로드하지 않는다.
const cv = require('../../public/vendor/opencv.js');
const sharp = require('sharp');
const { readFile, writeFile, rename } = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(process.argv[2] || 'previews/admin-overframes');
const media = '/admin/overframe-media/';

function gradients(data, width, cols, rows) {
  const out = new Float32Array(rows * cols * 8);
  for (let y = 2; y < rows * 32 - 2; y += 2) {
    for (let x = 2; x < cols * 32 - 2; x += 2) {
      const i = y * width + x, dx = data[i + 2] - data[i - 2], dy = data[i + 2 * width] - data[i - 2 * width];
      const bin = Math.floor(Math.atan2(dy, dx) * 8 / Math.PI + 8.5) % 8;
      out[(Math.floor(y / 32) * cols + Math.floor(x / 32)) * 8 + bin] += Math.hypot(dx, dy);
    }
  }
  return out;
}

// 일반판 좌표로 정렬하고 테두리 한 칸을 제외한 32px 블록별 윤곽 방향을 비교한다.
function localShape(a, b, transform) {
  const warped = new cv.Mat(), inverse = transform.inv(0);
  try {
    cv.warpPerspective(b.gray, warped, inverse, a.gray.size(), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(0));
    const width = a.gray.cols, cols = Math.floor(width / 32), rows = Math.floor(a.gray.rows / 32);
    const left = gradients(a.gray.data, width, cols, rows), right = gradients(warped.data, width, cols, rows);
    const values = [];
    for (let y = 1; y < rows - 1; y++) {
      for (let x = 1; x < cols - 1; x++) {
        const start = (y * cols + x) * 8;
        let aa = 0, bb = 0, ab = 0;
        for (let i = start; i < start + 8; i++) {
          aa += left[i] ** 2;
          bb += right[i] ** 2;
          ab += left[i] * right[i];
        }
        if (aa && bb) values.push(ab / Math.sqrt(aa * bb));
      }
    }
    values.sort((x, y) => x - y);
    const percentile = q => Math.round((values[Math.floor(values.length * q)] || 0) * 1000) / 1000;
    return { lower: percentile(.1), median: percentile(.5) };
  } finally { warped.delete(); inverse.delete(); }
}

async function describe(url, orb) {
  if (!/^\/admin\/overframe-media\/(?:[a-f0-9]{40}\.jpg|[a-f0-9]{64}\.webp)$/.test(url)) throw Error('이미지 경로 오류');
  return describeImage(path.join(root, path.basename(url)), orb);
}

async function describeImage(input, orb) {
  const { data, info } = await sharp(input, {limitInputPixels:25000000}).resize({ width: 480 })
    .removeAlpha().greyscale().raw().toBuffer({ resolveWithObject: true });
  const gray = cv.matFromArray(info.height, info.width, cv.CV_8UC1, data);
  const mask = new cv.Mat(), points = new cv.KeyPointVector(), descriptors = new cv.Mat();
  function release() { gray.delete(); points.delete(); descriptors.delete(); }
  try {
    orb.detectAndCompute(gray, mask, points, descriptors);
    return { gray, points, descriptors, release };
  } catch (e) { release(); throw e; }
  finally { mask.delete(); }
}

function compare(a, b, matcher) {
  const score = { inliers: 0, total: 0, tiles: 0 };
  if (a.descriptors.rows < 8 || b.descriptors.rows < 8) return score;
  const pairs = new cv.DMatchVectorVector(), src = [], dst = [], seen = new Set();
  try {
    matcher.knnMatch(a.descriptors, b.descriptors, pairs, 2);
    for (let i = 0; i < pairs.size(); i++) {
      const pair = pairs.get(i);
      try {
        if (pair.size() < 2) continue;
        const best = pair.get(0), second = pair.get(1);
        if (best.distance >= second.distance * .75 || seen.has(best.trainIdx)) continue;
        seen.add(best.trainIdx);
        const p = a.points.get(best.queryIdx).pt, q = b.points.get(best.trainIdx).pt;
        src.push(p.x, p.y);
        dst.push(q.x, q.y);
      } finally { pair.delete(); }
    }
  } finally { pairs.delete(); }
  score.total = src.length / 2;
  if (score.total < 8) return score;
  const s = cv.matFromArray(score.total, 1, cv.CV_32FC2, src);
  const d = cv.matFromArray(score.total, 1, cv.CV_32FC2, dst), mask = new cv.Mat();
  let h;
  try {
    h = cv.findHomography(s, d, cv.RANSAC, 4, mask);
    if (h.empty()) return score;
    const tiles = new Set();
    for (let i = 0; i < score.total; i++) {
      if (mask.data[i]) tiles.add(Math.floor(src[2 * i] / 120) + 4 * Math.floor(src[2 * i + 1] * 4 / a.gray.rows));
    }
    score.inliers = cv.countNonZero(mask);
    score.tiles = tiles.size;
    if (score.inliers >= 20) Object.assign(score, localShape(a, b, h));
    return score;
  } finally { s.delete(); d.delete(); mask.delete(); h?.delete(); }
}

async function withMatcher(work) {
  for (let t = 0; !cv.Mat; t++) {
    if (t > 250) throw Error('OpenCV 초기화 시간 초과');
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  const orb = new cv.ORB(1400, 1.2, 8, 15, 0, 2, 0, 31, 10);
  const matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
  try { return await work(orb, matcher); }
  finally { orb.delete(); matcher.delete(); }
}

async function compareOverframe(original, candidates) {
  return withMatcher(async (orb,matcher) => {
    const of = await describeImage(original,orb), results = [];
    try {
      for (const bytes of candidates) {
        const normal = await describeImage(bytes,orb);
        try { results.push(compare(normal,of,matcher)); }
        finally { normal.release(); }
      }
      return results;
    } finally { of.release(); }
  });
}

async function main() {
  const { collectCases } = require('../../functions/services/adminOverframeReview');
  const { rows, current } = JSON.parse(await readFile(path.join(root, 'catalog.json'), 'utf8'));
  for (const row of rows) {
    const filename = current?.[[row.cid, row.locale, row.ciid].join(':')];
    if (row.verifiedOverframe && filename) row.currentImage = media + filename;
  }
  const list = collectCases(rows), scores = {};
  await withMatcher(async (orb,matcher) => {
    for (const ref of new Set(list.map(c => c.image).filter(Boolean))) {
      const group = list.filter(c => c.image === ref), of = await describe(ref, orb);
      const metrics = scores[ref] = {};
      try {
        for (const url of new Set(group.flatMap(g => g.candidates.map(p => p.image)).filter(Boolean))) {
          const normal = await describe(url, orb);
          try { metrics[url] = compare(normal, of, matcher); }
          finally { normal.release(); }
        }
      } finally { of.release(); }
    }
  });
  const counts = {};
  for (const item of collectCases(rows, scores)) counts[item.reason] = (counts[item.reason] || 0) + 1;
  console.log({ originals: Object.keys(scores).length, cases: list.length, counts });
  if (process.argv.includes('--write')) {
    const output = path.join(root, 'matches.json');
    await writeFile(output + '.pending', JSON.stringify({ version: 1, scores }), { mode: 0o600 });
    await rename(output + '.pending', output);
  }
}
module.exports = { compareOverframe };
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
