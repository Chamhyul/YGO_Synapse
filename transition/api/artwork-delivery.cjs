'use strict';

const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const artworkManifestHash = object => /^system\/illustrations\/v2\/([a-f0-9]{64})\.json$/.exec(object)?.[1];
const artworkKey = /^(-?[1-9]\d{0,9}):(ko|ja|ae|cn|en|de|fr|it|es|pt):(-?[1-9]\d{0,9})$/;
const inInt32 = value => Number(value) >= -2147483648 && Number(value) <= 2147483647;
const validSourceId = id => (typeof id === 'string' || Number.isSafeInteger(id)) && /^[1-9]\d{0,17}$/.test(id);

function artworkObjectPath(cid, hash) {
  if (!/^-?[1-9]\d{0,9}$/.test(String(cid)) || !inInt32(cid) || !validHash(hash)) throw Error('INVALID_ARTWORK_OBJECT');
  return `private/illustrations/v2/${cid}/${hash}.webp`;
}

function specialObjectPath(locale, printKey, hash) {
  if (typeof printKey !== 'string' || !/^special-[a-z]{2}-[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(printKey) ||
      !printKey.startsWith(`special-${locale}-`) || !validHash(hash)) throw Error('INVALID_ARTWORK_MANIFEST_ENTRY');
  return `private/illustrations/special/${printKey}/${hash}.webp`;
}

function createArtworkObjectReader({ artworkBucket, artworkLocalDirectory }) {
  if (artworkLocalDirectory) return object => readFile(path.join(artworkLocalDirectory, object));
  if (!artworkBucket) return undefined;
  let bucket;
  return async object => {
    bucket ||= new (require('@google-cloud/storage').Storage)().bucket(artworkBucket);
    const [bytes] = await bucket.file(object).download();
    return bytes;
  };
}

async function loadArtworkAssets({ artworkManifestObject, artworkLocalDirectory }, readObject) {
  const object = artworkManifestObject || (artworkLocalDirectory ? 'manifest.json' : null);
  if (!object) return undefined;
  const bytes = await readObject(object);
  if (artworkManifestObject && sha256(bytes) !== artworkManifestHash(object)) throw Error('INVALID_ARTWORK_MANIFEST_HASH');
  const { schemaVersion, imageSpec, index, specialIndex = {} } = JSON.parse(bytes);
  if (schemaVersion !== 1 || imageSpec?.mimeType !== 'image/webp' || imageSpec?.longestSide !== 512 ||
      !index || Array.isArray(index) || typeof index !== 'object' || !Object.keys(index).length ||
      !specialIndex || Array.isArray(specialIndex) || typeof specialIndex !== 'object') throw Error('INVALID_ARTWORK_MANIFEST');
  const assets = Object.create(null);
  const prints = new Set();
  function add(key, entry, special) {
    const match = artworkKey.exec(key);
    if (!match || !inInt32(match[1]) || !inInt32(match[3]) || assets[key] || !entry ||
        !validHash(entry.sha256) || typeof entry.overframe !== 'boolean' ||
        (entry.sourceId != null && !validSourceId(entry.sourceId))) {
      throw Error('INVALID_ARTWORK_MANIFEST_ENTRY');
    }
    const asset = { sha256: entry.sha256, overframe: entry.overframe, sourceId: entry.sourceId };
    // 배포용 매니페스트 생성기는 두 색인을 하나로 합쳐 저장한다.
    if (special || entry.printKey !== undefined) {
      const { printKey } = entry;
      if ((Number(match[1]) > 0 && Number(match[3]) > 0) || prints.has(printKey) ||
          (entry.key !== undefined && entry.key !== key) ||
          entry.object !== specialObjectPath(match[2], printKey, entry.sha256)) {
        throw Error('INVALID_ARTWORK_MANIFEST_ENTRY');
      }
      prints.add(printKey);
      Object.assign(asset, { key, printKey, object:entry.object });
    } else if (entry.object !== undefined && entry.object !== artworkObjectPath(match[1], entry.sha256)) {
      throw Error('INVALID_ARTWORK_MANIFEST_ENTRY');
    }
    assets[key] = asset;
  }
  for (const [key, entry] of Object.entries(index)) add(key, entry, false);
  for (const [key, entry] of Object.entries(specialIndex)) add(key, entry, true);
  return assets;
}

function parseArtworkRequest(path) {
  const match = /^\/api\/v2\/artwork-sources\/([1-9]\d{0,17})(?:\/([a-f0-9]{64}))?\.webp$/.exec(path);
  return match ? { sourceId: match[1], version: match[2] } : null;
}

function createArtworkDelivery({ findSource, lookupAsset, readObject }) {
  return async ({ sourceId, version }, ifNoneMatch) => {
    const source = await findSource(sourceId);
    const asset = source && await lookupAsset?.(source);
    if (version && asset?.sha256 !== version) return { status: 404, code: 'IMAGE_VERSION_NOT_FOUND' };

    let object;
    if (asset?.printKey !== undefined) {
      if (asset.key !== [source.cid, source.locale, source.ciid].join(':') ||
          (asset.sourceId != null && String(asset.sourceId) !== String(sourceId))) {
        return { status: 404, code: 'IMAGE_LINK_UNCONFIRMED' };
      }
      object = specialObjectPath(source.locale, asset.printKey, asset.sha256);
    } else if (asset) {
      object = artworkObjectPath(source.cid, asset.sha256);
    } else {
      if (!/^[1-9]\d*$/.test(source?.cid) || Number(source?.ciid) < 0 ||
          !/^[1-9]\d*$/.test(source?.image_ciid) || !['base', 'jp'].includes(source.image_variant)) {
        return { status: 404, code: 'IMAGE_LINK_UNCONFIRMED' };
      }
      const suffix = source.image_variant === 'jp' ? '_jp' : '';
      object = `private/illustrations/${source.cid}_${source.image_ciid}${suffix}.webp`;
    }
    if (!readObject) return { status: 503, code: 'ARTWORK_UNAVAILABLE' };

    const headers = { 'Content-Type': 'image/webp', 'Cache-Control': 'private,no-store' };
    if (version) {
      headers.ETag = `"${version}"`;
      headers['Cache-Control'] = 'private, max-age=31536000, immutable';
    }

    try {
      const bytes = await readObject(object);
      if (asset && sha256(bytes) !== asset.sha256) return { status: 503, code: 'ARTWORK_UNAVAILABLE' };
      if (version && ifNoneMatch?.split(',').some(tag => tag.trim() === headers.ETag || tag.trim() === '*')) {
        return { status: 304, headers };
      }
      return { status: 200, headers, bytes };
    } catch (error) {
      if (error.code === 404 || error.code === 'ENOENT') return { status: 404, code: 'IMAGE_NOT_FOUND' };
      throw error;
    }
  };
}

module.exports = { artworkManifestHash, artworkObjectPath, createArtworkDelivery, createArtworkObjectReader, loadArtworkAssets, parseArtworkRequest, sha256 };
