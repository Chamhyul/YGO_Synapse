'use strict';

// 암호화·키체인 처리는 기존 백업 도구가 담당한다. 이 모듈은 검증 결과만 판정한다.
const { createHash } = require('node:crypto');
const scopes = ['app', 'artwork', 'catalog', 'supabase_migrations'];
const maxAge = 26 * 3600_000;
const checks = ['authenticated', 'roles', 'rls', 'constraints', 'tables', 'counts',
  'fingerprints', 'noSessions', 'noErasedUsers', 'gateClosed'];

function verifyBackup(manifest, archive, proof, now = Date.now()) {
  if (!manifest || !Buffer.isBuffer(archive) || !archive.length || !Number.isFinite(now)) return false;
  const m = manifest;
  const time = Date.parse(m.at);
  return m.version === 1 && m.postgres === 17 && m.format === 'pg_dump-Fc'
    && m.data === true && m.roles === 'no-passwords'
    && Array.isArray(m.scopes) && m.scopes.length === scopes.length && scopes.every(s => m.scopes.includes(s))
    && Number.isFinite(time) && new Date(time).toISOString() === m.at && time <= now && now - time <= maxAge
    && m.size === archive.length && m.sha256 === createHash('sha256').update(archive).digest('hex')
    && m.encryption === 'AES-256-CBC+HMAC-SHA256' && m.keys === 'keychain'
    && m.location === 'local-private' && m.fileMode === 0o600 && m.directoryMode === 0o700
    && proof?.sha256 === m.sha256 && checks.every(k => proof[k] === true);
}

// day는 한국 날짜를 1970-01-01부터 센 일수. 월요일 시작 주마다 최신 1개 유지.
// 목록만 계산하며 데이터가 부족하거나 중복·미검증이면 삭제 후보를 내지 않는다.
function retentionCandidates(entries, today) {
  if (!Array.isArray(entries) || !Number.isInteger(today) || entries.some(e =>
    !e || !Number.isInteger(e.day) || e.day > today || typeof e.id !== 'string' || !e.id
    || e.managed !== true || e.verified !== true || e.authenticated !== true)) return [];
  const list = [...entries].sort((a,b) => b.day - a.day);
  if (new Set(list.map(e => e.id)).size !== list.length || list[0]?.day !== today) return [];
  const days = new Set(), weeks = new Set(), keep = new Set();
  for (const e of list) {
    const week = Math.floor((e.day + 3) / 7);
    if (days.size < 7 && !days.has(e.day)) { days.add(e.day); keep.add(e); }
    if (weeks.size < 4 && !weeks.has(week)) { weeks.add(week); keep.add(e); }
  }
  if (days.size < 7 || weeks.size < 4) return [];
  return list.filter(e => !keep.has(e)).map(e => e.id);
}

module.exports = { verifyBackup, retentionCandidates, maxAge };
