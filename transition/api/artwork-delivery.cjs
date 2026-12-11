'use strict';

const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const artworkManifestHash = object => /^system\/illustrations\/v2\/([a-f0-9]{64})\.json$/.exec(object)?.[1];

function artworkObjectPath(cid, hash) {
  if (!/^[1-9]\d{0,9}$/.test(String(cid)) || !validHash(hash)) throw Error('INVALID_ARTWORK_OBJECT');
  return `private/illustrations/v2/${cid}/${hash}.webp`;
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
  const { schemaVersion, imageSpec, index } = JSON.parse(bytes);
  if (schemaVersion !== 1 || imageSpec?.mimeType !== 'image/webp' || imageSpec?.longestSide !== 512 ||
      !index || Array.isArray(index) || typeof index !== 'object' || !Object.keys(index).length) throw Error('INVALID_ARTWORK_MANIFEST');
  const assets = Object.create(null);
  for (const [key, entry] of Object.entries(index)) {
    const match = /^([1-9]\d{0,9}):(?:ko|ja|ae|cn|en|de|fr|it|es|pt):[1-9]\d*$/.exec(key);
    if (!match || !entry || !validHash(entry.sha256) ||
        (entry.object !== undefined && entry.object !== artworkObjectPath(match[1], entry.sha256)) ||
        typeof entry.overframe !== 'boolean' || (entry.sourceId != null && !/^[1-9]\d{0,17}$/.test(entry.sourceId))) {
      throw Error('INVALID_ARTWORK_MANIFEST_ENTRY');
    }
    assets[key] = { sha256: entry.sha256, overframe: entry.overframe, sourceId: entry.sourceId };
  }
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
    if (asset) {
      object = artworkObjectPath(source.cid, asset.sha256);
    } else {
      if (!source?.image_ciid || !['base', 'jp'].includes(source.image_variant)) {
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
