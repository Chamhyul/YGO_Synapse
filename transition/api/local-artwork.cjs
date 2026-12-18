'use strict';

const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const { dirname } = require('node:path');
const { createArtworkDelivery, createArtworkObjectReader, loadArtworkAssets, parseArtworkRequest,
  artworkObjectPath, sha256 } = require('./artwork-delivery.cjs');

const identity = /^[1-9]\d{0,9}:(ko|ja|ae|cn|en|de|fr|it|es|pt):[1-9]\d*$/;
const validId = id => /^[1-9]\d{0,17}$/.test(id);
const invalidLink = () => Object.assign(Error('검수 판본과 서비스 소스가 일치하지 않습니다. 작업 목록을 확인해 주세요.'),
  { status:409, code:'OVERFRAME_REVIEW_ERROR' });

// 검수 이미지 파일은 배포본과 분리한다. decisions.json이 교체된 시점에만 새 해시가 유효해진다.
async function createPublisher(state, assets, byId) {
  const root = state + '/published';
  const readObject = createArtworkObjectReader({artworkLocalDirectory:root});
  const original = new Map();
  function validate(key, id) {
    if (!identity.test(key)) throw invalidLink();
    const base = original.has(key) ? original.get(key) : assets[key];
    if (id == null) {
      if (!base || base.sourceId != null) throw invalidLink();
    } else if (!validId(id) || (byId.has(String(id)) && byId.get(String(id)) !== key) ||
        (assets[key]?.sourceId != null && String(assets[key].sourceId) !== String(id)) ||
        (base?.sourceId != null && String(base.sourceId) !== String(id))) throw invalidLink();
    return base;
  }
  function apply({id:key,decision}) {
    const next = decision.publication;
    if (next) {
      if (!original.has(key)) original.set(key,assets[key]);
      assets[key] = next;
      if (next.sourceId != null) byId.set(String(next.sourceId),key);
    } else if (original.has(key)) {
      const base = original.get(key);
      if (base) assets[key] = base;
      else {
        byId.delete(String(assets[key].sourceId));
        delete assets[key];
      }
      original.delete(key);
    }
  }

  async function prepare(item, bytes, preserveWebp) {
    const key = item.id;
    const sourceId = item.sourceId ?? assets[key]?.sourceId ?? null;
    const base = validate(key,sourceId);
    const overframe = Boolean(base?.overframe || item.of || !item.intake);
    let webp;
    try {
      const image = require('sharp')(bytes, { limitInputPixels:25000000, failOn:'warning' });
      const info = await image.metadata();
      if (!['jpeg','png','webp'].includes(info.format) || info.pages > 1) throw Error();
      if (preserveWebp && info.format === 'webp' && Math.max(info.width,info.height) === 512) {
        await image.raw().toBuffer();
        webp = bytes;
      } else {
        webp = await image.rotate().resize(512,512,{fit:'inside'}).webp({quality:92}).toBuffer();
      }
    } catch {
      throw Object.assign(Error('서비스용 WebP를 만들 수 없습니다. 표시 후보를 확인해 주세요.'),
        {status:400,code:'OVERFRAME_REVIEW_ERROR'});
    }
    const hash = sha256(webp);
    const object = artworkObjectPath(key.split(':')[0],hash);
    const filename = root + '/' + object;
    await mkdir(dirname(filename),{recursive:true,mode:0o700});
    await writeFile(filename+'.pending',webp,{mode:0o600});
    await rename(filename+'.pending',filename);
    if (sha256(await readObject(object)) !== hash) throw Error('INVALID_REVIEW_WEBP');
    return { sha256:hash, sourceId, overframe };
  }

  // 기존 검수 전용 기록과 자동 추천은 서비스에 노출하지 않는다.
  let decisions = {};
  try { ({decisions} = JSON.parse(await readFile(state+'/decisions.json','utf8'))); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const [key,decision] of Object.entries(decisions)) {
    const entry = decision.publication;
    if (decision.status !== 'confirmed' || !entry || !decision.target) continue;
    try {
      const base = validate(key,entry.sourceId);
      if (typeof entry.overframe !== 'boolean' || (base?.overframe && !entry.overframe)) throw invalidLink();
      const bytes = await readObject(artworkObjectPath(key.split(':')[0],entry.sha256));
      if (sha256(bytes) !== entry.sha256) throw Error();
      apply({id:key,decision});
    } catch {
      console.warn('검수 이미지 연결 또는 해시 오류로 기존 배포본을 유지합니다.');
    }
  }
  return { prepare, apply, readObject, has:key=>original.has(key) };
}

async function loadLocalArtwork(hash, directory = '/artwork', reviewState) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('INVALID_ARTWORK_MANIFEST_HASH');
  const config = { artworkLocalDirectory: directory, artworkManifestObject: 'system/illustrations/v2/' + hash + '.json' };
  const readObject = createArtworkObjectReader(config);
  const assets = await loadArtworkAssets(config, readObject);
  const byId = new Map();
  for (const [key, asset] of Object.entries(assets)) {
    if (asset.sourceId != null) byId.set(String(asset.sourceId), key);
  }
  const publisher = reviewState ? await createPublisher(reviewState, assets, byId) : undefined;
  function decorateCard(card) {
    for (const art of card.artworks || []) {
      for (const source of art.sources || []) {
        const key = [source.cid ?? card.cid, source.locale, source.ciid].join(':');
        const asset = assets[key];
        const id = String(source.id);
        if (!asset || !validId(id) || (asset.sourceId != null && String(asset.sourceId) !== id)) continue;
        // 매니페스트 작성 이후 발급된 ID는 시험 API가 같은 판본을 반환할 때만 연결한다.
        if (byId.has(id) && byId.get(id) !== key) continue;
        byId.set(id, key);
        source.imageAssetHash = asset.sha256;
        if (asset.overframe) source.overframe = true;
      }
    }
  }
  return {
    assets, publisher,
    decorate(result) {
      if (result.card) decorateCard(result.card);
      for (const card of result.cards || []) decorateCard(card);
      for (const group of result.groups || []) for (const card of group.cards || []) decorateCard(card);
    },
    parseArtworkRequest,
    hasSource: path => byId.has(parseArtworkRequest(path)?.sourceId),
    deliver(request, etag) {
      const key = byId.get(request.sourceId);
      if (!key) return null;
      // 요청 도중 재확정되더라도 같은 시점의 해시와 파일을 읽는다.
      const asset = assets[key];
      if (asset.sourceId != null && String(asset.sourceId) !== request.sourceId) return null;
      return createArtworkDelivery({
        findSource:()=>({cid:key.split(':')[0]}),
        lookupAsset:()=>asset,
        readObject:publisher?.has(key) ? publisher.readObject : readObject,
      })(request,etag);
    },
  };
}

module.exports = { loadLocalArtwork };
