// SPDX-License-Identifier: AGPL-3.0-only
'use strict';

const { createHmac, timingSafeEqual, randomBytes } = require('node:crypto');
const { isIP } = require('node:net');
const { parseRequest } = require('./illustrationDelivery');

const route = '/api/v2/artwork-urls';
const lifetime = 600;
const validPath = path => typeof path === 'string' && path.length < 128 &&
  (/^\/api\/v2\/artwork-sources\/[1-9]\d{0,17}(?:\/[a-f0-9]{64})?\.webp$/.test(path) || !!parseRequest(path));

function clientAddress(req, trustedHops, edgeToken) {
  // 전달 헤더의 첫 항목은 클라이언트가 추가할 수 있다. 로컬은 소켓만 신뢰한다.
  const chain = trustedHops && req.headers['x-forwarded-for'];
  const candidate = typeof chain === 'string' && chain.split(',').at(-trustedHops)?.trim();
  // Cloudflare가 이미지 경로에만 덮어 쓴 별도 비밀 헤더를 확인한다.
  // Firebase 기본 주소·직접 호출에서는 방문자 IP 헤더만으로 한도를 바꿀 수 없다.
  const proof = req.headers['x-ygo-artwork-edge'];
  const visitor = req.headers['cf-connecting-ip'];
  const verified = trustedHops && edgeToken && typeof proof === 'string' && /^[a-f0-9]{64}$/.test(proof)
    && timingSafeEqual(Buffer.from(proof), edgeToken);
  const ip = verified && typeof visitor === 'string' && !visitor.includes('%') && isIP(visitor)
    ? visitor : candidate && isIP(candidate) && !candidate.includes('%') ? candidate : req.socket?.remoteAddress;
  if (!ip || !isIP(ip)) return 'unknown';
  if (isIP(ip) === 4) return ip;
  const normalized = new URL('http://[' + ip + ']').hostname;
  const mapped = /^\[::ffff:([a-f0-9]+):([a-f0-9]+)\]$/.exec(normalized);
  if (!mapped) return normalized;
  return mapped.slice(1).flatMap(value => [parseInt(value,16) >> 8, parseInt(value,16) & 255]).join('.');
}

// 인스턴스별 토큰 버킷. 목록을 여는 순간의 일괄 요청은 허용하고 지속적인 수집을 제한한다.
function bucket(capacity, perMinute, now) {
  const entries = new Map();
  return (ip, cost = 1) => {
    const time = now();
    let item = entries.get(ip);
    if (!item) {
      if (entries.size >= 10000) {
        const oldest = entries.keys().next().value;
        if (time - entries.get(oldest).at < 60000 * capacity / perMinute) return 1;
        entries.delete(oldest);
      }
      item = { at: time, left: capacity };
    }
    item.left = Math.min(capacity, item.left + Math.max(0, time - item.at) * perMinute / 60000);
    item.at = time;
    entries.delete(ip);
    entries.set(ip, item);
    if (item.left < cost) return Math.ceil((cost - item.left) * 60 / perMinute);
    item.left -= cost;
    return 0;
  };
}

function createImageAccess({ secret, edgeToken, local = false, trustedHops = local ? 0 : 1, now = Date.now } = {}) {
  const key = local ? randomBytes(32) : typeof secret === 'string' && /^[a-fA-F0-9]{64}$/.test(secret)
    ? Buffer.from(secret, 'hex') : null;
  const requests = bucket(600, 300, now);
  const grants = bucket(600, 300, now);
  const attempts = bucket(180, 120, now);
  const signature = (path, end) => createHmac('sha256', key).update('artwork-v1\n' + path + '\n' + end).digest();
  const proof = !local && key && typeof edgeToken === 'string' && /^[a-f0-9]{64}$/.test(edgeToken)
    && edgeToken !== secret.toLowerCase() ? Buffer.from(edgeToken) : null;
  const address = req => clientAddress(req, trustedHops, proof);
  const limited = retry => ({ status:429, code:'ARTWORK_RATE_LIMIT', retry });
  const unavailable = { status:503, code:'ARTWORK_SIGNING_UNAVAILABLE' };
  return {
    async issue(req, body, verify) {
      if (!key) return unavailable;
      const ip = address(req);
      const retry = attempts(ip);
      if (retry) return limited(retry);
      const paths = body?.paths;
      if (!Array.isArray(paths) || !paths.length || paths.length > 64 || !paths.every(validPath) ||
          Object.keys(body).length !== 1) return { status:400, code:'INVALID_COMMAND' };
      if (!local) await verify(req.headers['x-firebase-appcheck']);
      const wait = grants(ip, paths.length);
      if (wait) return limited(wait);
      const time = Math.floor(now() / 1000);
      // 같은 분 안에 발급한 주소는 브라우저 캐시를 공유한다.
      const expires = Math.floor(time / 60) * 60 + lifetime;
      const urls = paths.map(path => path + '?expires=' + expires + '&sig=' + signature(path,expires).toString('base64url'));
      return { status:200, success:true, urls, validFor:expires - time };
    },
    check(req, path, search) {
      if (!key) return unavailable;
      const retry = requests(address(req));
      if (retry) return limited(retry);
      const match = /^\?expires=([1-9]\d{9})&sig=([A-Za-z0-9_-]{43})$/.exec(search);
      const time = Math.floor(now() / 1000);
      if (!match || !validPath(path) || +match[1] <= time || +match[1] > time + lifetime ||
          !timingSafeEqual(Buffer.from(match[2]), Buffer.from(signature(path,match[1]).toString('base64url')))) {
        return { status:403, code:'INVALID_ARTWORK_URL' };
      }
      return null;
    },
  };
}

module.exports = { createImageAccess, clientAddress, route, validPath };
