'use strict';

const { createHash } = require('node:crypto');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function artworkObjectPath(cid, hash) {
  if (!/^[1-9]\d{0,9}$/.test(String(cid)) || !validHash(hash)) throw Error('INVALID_ARTWORK_OBJECT');
  return `private/illustrations/v2/${cid}/${hash}.webp`;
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

module.exports = { artworkObjectPath, createArtworkDelivery, parseArtworkRequest, sha256 };
