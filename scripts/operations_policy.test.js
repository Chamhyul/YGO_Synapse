'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { verifyBackup, retentionCandidates, maxAge } = require('./backup_policy.cjs');
const { refreshStatus, health } = require('./monitoring_policy.cjs');

test('백업 명세와 독립 복원 증빙은 같은 파일에 대해 모두 충족해야 한다', () => {
  // 합성 바이트와 가상 증빙만 사용하며 키체인과 운영 백업을 열지 않는다.
  const archive = Buffer.from('synthetic fixture');
  const now = Date.UTC(2027,0,1);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  const m = {
    version: 1, postgres: 17, format: 'pg_dump-Fc', data: true, roles: 'no-passwords',
    scopes: ['catalog','app','artwork','supabase_migrations'], at: new Date(now).toISOString(),
    size: archive.length, sha256, encryption: 'AES-256-CBC+HMAC-SHA256', keys: 'keychain',
    location: 'local-private', fileMode: 0o600, directoryMode: 0o700
  };
  const proof = { sha256, authenticated: true, roles: true, rls: true, constraints: true, tables: true,
    counts: true, fingerprints: true, noSessions: true, noErasedUsers: true, gateClosed: true };
  assert.ok(verifyBackup(m, archive, proof, now));
  for (const key of Object.keys(m)) assert.equal(verifyBackup({...m,[key]:null},archive,proof,now), false, key);
  for (const key of Object.keys(proof)) assert.equal(verifyBackup(m,archive,{...proof,[key]:false},now), false, key);
  assert.ok(!verifyBackup(m, archive, proof, now + maxAge + 1));
  assert.ok(!verifyBackup(m, archive, proof, now - 1));
  assert.ok(!verifyBackup(m, Buffer.alloc(archive.length), proof, now));
  assert.ok(!verifyBackup({...m,scopes:m.scopes.slice(0,3)},archive,proof,now));
});

test('일별 7개와 주별 4개를 함께 보존하고 실패·미확인 시에는 정리하지 않는다', () => {
  const entries = Array.from({ length: 42 }, (_,i) => ({
    day: i + 4, id: String(i), verified: true, authenticated: true, managed: true
  }));
  const candidates = retentionCandidates(entries,45);
  assert.deepEqual(entries.filter(e => !candidates.includes(e.id)).map(e => Number(e.id)),
    [20,27,34,35,36,37,38,39,40,41]);
  for (const bad of [{managed:false},{verified:false},{authenticated:false},{day:46},{id:'0'}]) {
    assert.deepEqual(retentionCandidates([...entries,{...entries[41],id:'x',...bad}],45), []);
  }
  assert.deepEqual(retentionCandidates(entries,46), []);
  assert.deepEqual(retentionCandidates(entries.slice(-7),45), []);
});

test('전체 작업 성공과 내부 갱신 결과를 같은 실행 단위에서 판정한다', () => {
  const good = { execution:'job', done:true, dirty:0, pending:0,
    result:{ execution:'job', stage:'automatic-result', status:'complete', pending:0, review:0 },
    login:{ execution:'job', stage:'login-catalog', refreshed:0 } };
  const status = change => refreshStatus({...good,...change});
  assert.equal(status({}),'ok');
  assert.equal(status({failed:true}),'alert');
  assert.equal(status({login:{...good.login,status:'retry-next-run'}}),'alert');
  for (const state of ['paused','deferred']) assert.equal(status({result:{...good.result,status:state}}),'alert');
  for (const result of [{status:'yielded'},{review:1},{pending:1}]) {
    assert.equal(status({result:{...good.result,...result}}),'review');
  }
  for (const change of [{done:false},{login:null},{result:null},{dirty:1},{pending:1},
    {login:{...good.login,refreshed:-1}},{login:{...good.login,execution:'previous'}},{execution:''}]) {
    assert.equal(status(change),'wait');
    assert.equal(status({...change,overdue:true}),'alert');
  }
});

test('장애·비용·용량·백업 지표의 경계와 자료 누락을 구별한다', () => {
  const ok = { requests:100, errors:0, p95ms:100, baselineMs:100, dbRatio:0.6, budgetRatio:0.5,
    backupVerified:true, backupAgeMs:maxAge };
  assert.ok(Object.values(health(ok)).every(x => x === 'ok'));
  assert.ok(Object.values(health({})).every(x => x === 'unknown'));
  assert.ok(Object.values(health({...ok,errors:5,p95ms:200,dbRatio:0.9,budgetRatio:1,backupAgeMs:maxAge+1}))
    .every(x => x === 'alert'));
  assert.equal(health({...ok,backupVerified:false}).backup,'alert');
  assert.equal(health({...ok,budgetRatio:0.8}).budget,'review');
  assert.equal(health({...ok,dbRatio:0.8}).database,'review');
  assert.equal(health({...ok,requests:0}).server,'unknown');
});
