'use strict';

const { randomUUID } = require('node:crypto');
const { readFile, rename, writeFile } = require('node:fs/promises');

const isOverframe = label => /over[\s-]*frame|extended[\s-]+art|오버\s*프레임|オーバー\s*フレーム|超框|超框化/i.test(String(label).normalize('NFKC'));
const sourceKey = row => `${row.cid}:${row.locale}:${row.ciid}`;
const byNumber = (a, b) => a.ciid - b.ciid || a.locale.localeCompare(b.locale);
const error = (status, message) => Object.assign(Error(message), { status, code: 'OVERFRAME_REVIEW_ERROR' });

function collectCases(rows) {
  const cases = new Map(), cards = new Map();
  for (const row of rows) {
    let card = cards.get(row.cid);
    if (!card) cards.set(row.cid, card = { pictures: new Map(), ordinaryByPack: new Map() });
    const key = sourceKey(row), packKey = `${row.locale}:${row.pid}`;
    if (row.verifiedOverframe || isOverframe(row.rarity)) {
      if (!cases.has(key)) cases.set(key, { id: key, cid: row.cid, ciid: row.ciid, locale: row.locale,
        name: row.name, image: row.image || null, packs: new Map(), evidence: row.evidence || null });
      const item = cases.get(key);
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
    const candidates = [...card.pictures.values()].filter(picture => !cases.has(picture.id));
    candidates.sort((a, b) => Number(b.locale === item.locale) - Number(a.locale === item.locale) || byNumber(a, b));
    const byId = new Map(candidates.map(picture => [picture.id, picture]));
    const packs = [...item.packs.values()].map(pack => {
      const inPack = [...(card.ordinaryByPack.get(pack.id) || [])].map(id => byId.get(id)).filter(Boolean).sort(byNumber);
      return { ...pack, numbers: [...pack.numbers], rarities: [...pack.rarities], recommendation: inPack[0]?.id ?? null };
    });
    const recommendations = new Set(packs.map(pack => pack.recommendation).filter(Boolean));
    const recommended = recommendations.size === 1 ? recommendations.values().next().value : null;
    return { ...item, packs, candidates, recommended,
      recommendationConflict: recommendations.size > 1 };
  }).sort((a, b) => Number(a.cid) - Number(b.cid) || byNumber(a, b));
}

function createOverframeReview({ rows, store, now = () => new Date() }) {
  const cases = collectCases(rows);
  const byId = new Map(cases.map(item => [item.id, item]));
  function withDecision(item, decision) {
    return { ...item, decision: decision || { status: 'pending', revision: 0, target: null } };
  }
  return {
    async list() {
      const { decisions } = await store.read();
      return { cases: cases.map(item => withDecision(item, decisions[item.id])) };
    },
    async save(input, actor, authorize) {
      const item = byId.get(input?.id);
      if (!item) throw error(404, '검수 항목을 찾을 수 없습니다.');
      if (!['confirmed', 'held'].includes(input.status) || !Number.isSafeInteger(input.revision) || input.revision < 0)
        throw error(400, '저장할 검수 상태를 확인해 주세요.');
      const target = input.status === 'confirmed' ? item.candidates.find(picture => picture.id === input.target && picture.image) : null;
      if (input.status === 'confirmed' && !target) throw error(400, '표시할 이미지를 선택해 주세요.');
      return store.update(async state => {
        const previous = state.decisions[item.id] || { status: 'pending', revision: 0, target: null };
        if (previous.revision !== input.revision) throw error(409, '다른 곳에서 이 항목이 변경됐습니다. 다시 조회해 주세요.');
        await authorize();
        const decision = { status: input.status, target: target?.id ?? null, revision: previous.revision + 1, updatedAt: now().toISOString() };
        state.decisions[item.id] = decision;
        state.history.push({ id: randomUUID().replaceAll('-', ''), caseId: item.id, actor: actor.uid, role: actor.role, previous, decision });
        return { item: withDecision(item, decision) };
      });
    },
  };
}

// 미리보기 실행기만 이 저장소를 사용한다. 한 파일에 확정과 감사 기록을 함께 남긴다.
function createLocalReviewStore(filename) {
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
      return result;
    });
    last = work.catch(() => {});
    return work;
  } };
}

module.exports = { collectCases, createOverframeReview, createLocalReviewStore, isOverframe };
