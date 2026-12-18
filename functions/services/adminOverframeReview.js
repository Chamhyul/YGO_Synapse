'use strict';

const { randomUUID } = require('node:crypto');
const { readFile, rename, writeFile } = require('node:fs/promises');

const isOverframe = label => /over[\s-]*frame|extended[\s-]+art|오버\s*프레임|オーバー\s*フレーム|超框|超框化/i.test(String(label).normalize('NFKC'));
const sourceKey = row => `${row.cid}:${row.locale}:${row.ciid}`;
const byNumber = (a, b) => a.ciid - b.ciid || a.locale.localeCompare(b.locale);
const error = (status, message) => Object.assign(Error(message), { status, code: 'OVERFRAME_REVIEW_ERROR' });

// 같은 구도라는 신호만 사용한다. 지역별 수정 여부와 최종 연결은 검수자가 결정한다.
function strong(score) {
  return score?.inliers >= 20 && score.inliers <= score.total && score.inliers / score.total >= .3 &&
    score.tiles >= 4 && score.median >= .85;
}

function compareCase(item, candidates, scores) {
  const local = candidates.filter(p => p.locale === item.locale);
  const current = scores?.[item.currentImage];
  if (!local.length) return { reason: candidates.length ? 'otherRegion' : 'noCandidate' };
  if (local.some(p => !p.image || !scores?.[p.image])) return { reason: 'unscored' };
  const matched = local.filter(p => strong(scores[p.image]));
  if (!matched.length) return { reason: strong(current) ? 'dedicated' : 'weak' };
  if (new Set(matched.map(p => p.image)).size > 1) return { reason: 'ambiguous' };
  const preferred = matched.find(p => p.samePack) || matched[0];
  if (item.currentImage && preferred.image !== item.currentImage) return { reason: 'differentFile', preferred };
  return { reason: 'match', preferred };
}

function collectCases(rows, scores = {}) {
  const cases = new Map(), cards = new Map();
  for (const row of rows) {
    let card = cards.get(row.cid);
    if (!card) cards.set(row.cid, card = { pictures: new Map(), ordinaryByPack: new Map() });
    const key = sourceKey(row), packKey = `${row.locale}:${row.pid}`;
    if (row.verifiedOverframe || isOverframe(row.rarity)) {
      if (!cases.has(key)) cases.set(key, { id: key, cid: row.cid, ciid: row.ciid, locale: row.locale,
        name: row.name, image: row.image || null, packs: new Map(), evidence: row.evidence || null });
      const item = cases.get(key);
      if (row.image && !item.image) item.image = row.image;
      if (row.currentImage) item.currentImage = row.currentImage;
      if (!item.packs.has(packKey)) item.packs.set(packKey, { id: packKey, name: row.pack, numbers: new Set(), rarities: new Set() });
      const pack = item.packs.get(packKey);
      if (row.number) pack.numbers.add(row.number);
      pack.rarities.add(row.rarity);
    } else if (row.rarity) {
      card.pictures.set(key, { id: key, ciid: row.ciid, locale: row.locale, image: row.image || null });
      if (!card.ordinaryByPack.has(packKey)) card.ordinaryByPack.set(packKey, new Set());
      card.ordinaryByPack.get(packKey).add(key);
    }
  }

  return [...cases.values()].map(item => {
    const card = cards.get(item.cid);
    const candidates = [...card.pictures.values()].filter(picture => !cases.has(picture.id)).map(p => ({ ...p }));
    const comparison = scores[item.image];
    for (const p of candidates) {
      p.samePack = [...item.packs.keys()].some(key => card.ordinaryByPack.get(key)?.has(p.id));
      p.score = comparison?.[p.image] || null;
    }
    candidates.sort((a, b) => Number(b.locale === item.locale) - Number(a.locale === item.locale) ||
      Number(b.samePack) - Number(a.samePack) || (b.score?.inliers || 0) - (a.score?.inliers || 0) || byNumber(a, b));
    const { reason, preferred } = compareCase(item, candidates, comparison);
    const packs = [...item.packs.values()].map(pack => {
      const inPack = candidates.find(p => preferred && p.image === preferred.image && card.ordinaryByPack.get(pack.id)?.has(p.id));
      return { ...pack, numbers: [...pack.numbers], rarities: [...pack.rarities], recommendation: inPack?.id ?? null };
    });
    if (item.currentImage) candidates.unshift({ id: item.id, locale: item.locale, ciid: item.ciid, image: item.currentImage,
      current: true, score: comparison?.[item.currentImage] || null });
    return { ...item, packs, candidates, reason, recommended: reason === 'match' ? preferred.id : null,
      recommendationConflict: reason === 'ambiguous' };
  }).sort((a, b) => Number(a.cid) - Number(b.cid) || byNumber(a, b));
}

function createOverframeReview({ rows, scores, cases = collectCases(rows, scores), store, storeArtwork, preparePublication, now = () => new Date() }) {
  const byId = new Map(cases.map(item => [item.id, item]));
  function withDecision(item, decision) {
    const candidates = decision?.upload && storeArtwork
      ? [decision.upload, ...item.candidates] : item.candidates;
    return { ...item, candidates, decision: decision || { status: item.currentImage ? 'confirmed' : 'pending',
      revision: 0, target: item.currentImage ? item.id : null } };
  }
  return {
    async list() {
      const { decisions } = await store.read();
      return { cases: cases.map(item => withDecision(item, decisions[item.id])) };
    },
    async save(input, actor, authorize) {
      const item = byId.get(input?.id);
      if (item?.snapshot !== input?.snapshot)
        throw error(409, '비교 자료가 변경됐습니다. 다시 조회해 주세요.');
      if (!item) throw error(404, '검수 항목을 찾을 수 없습니다.');
      if (!['confirmed', 'held', 'needsArtwork'].includes(input.status) || !Number.isSafeInteger(input.revision) || input.revision < 0)
        throw error(400, '저장할 검수 상태를 확인해 주세요.');
      const uploading = input.artwork !== undefined;
      if (uploading && (!storeArtwork || input.status !== 'confirmed' || input.target != null))
        throw error(400, '전용 이미지는 확정할 때만 올릴 수 있습니다.');
      return store.update(async state => {
        const { decision: previous, candidates } = withDecision(item, state.decisions[item.id]);
        if (previous.revision !== input.revision) throw error(409, '다른 곳에서 이 항목이 변경됐습니다. 다시 조회해 주세요.');
        let target = input.status === 'confirmed' ? candidates.find(picture => picture.id === input.target && picture.image) : null;
        if (!uploading && input.status === 'confirmed' && !target) throw error(400, '표시할 이미지를 선택해 주세요.');
        await authorize(item, target);
        if (uploading) target = await storeArtwork(input.artwork);
        const decision = { status: input.status, target: target?.id ?? null, revision: previous.revision + 1, updatedAt: now().toISOString() };
        if (item.snapshot) decision.snapshot = item.snapshot;
        if (target?.asset) decision.asset = target.asset;
        if (target && preparePublication) {
          decision.publication = await preparePublication(item, target);
          if (item.intake) decision.cardName = item.name;
        }
        if (uploading || previous.upload) decision.upload = uploading ? target : previous.upload;
        state.decisions[item.id] = decision;
        state.history.push({ id: randomUUID().replaceAll('-', ''), caseId: item.id, actor: actor.uid, role: actor.role, previous, decision });
        return { item: withDecision(item, decision) };
      });
    },
  };
}

// 미리보기 실행기만 이 저장소를 사용한다. 한 파일에 확정과 감사 기록을 함께 남긴다.
function createLocalReviewStore(filename, committed) {
  let last = Promise.resolve();
  async function read() {
    try { return JSON.parse(await readFile(filename, 'utf8')); }
    catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return { decisions: {}, history: [] };
    }
  }
  return { read, update(change) {
    const work = last.then(async () => {
      const state = await read();
      const result = await change(state);
      const pendingFile = `${filename}.pending`;
      await writeFile(pendingFile, JSON.stringify(state), { mode: 0o600 });
      await rename(pendingFile, filename);
      // 이미지와 결정·이력이 모두 저장된 다음에만 5005의 연결을 동기적으로 교체한다.
      if (committed) committed(result.item);
      return result;
    });
    last = work.catch(() => {});
    return work;
  } };
}

module.exports = { collectCases, createOverframeReview, createLocalReviewStore, isOverframe };
