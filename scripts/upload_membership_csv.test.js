'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs } = require('./upload_membership_csv');
test('Supabase CSV CLI는 실행 대상과 파일을 하나만 받고 성공·실패 코드를 반환한다', async () => {
  for (const args of [['--supabase'], ['--supabase','a.csv','b.csv'], ['--supabase','--rtdb-emulator','a.csv'],
    ['--supabase','--dry-run','--dry-run','a.csv']]) assert.throws(() => parseArgs(args));
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, 'upload_membership_csv.js'), 'utf8');
  for (const failing of [false, true]) {
    const calls = [], loaded = { exports: {} }; let exited;
    const finished = new Promise(resolve => { exited = resolve; });
    const dependencies = {
      fs: { readFileSync: () => Buffer.from('합성') },
      path, 'node:crypto': require('node:crypto'),
      '../functions/services/membershipCsvService': {
        membershipCsvParseMembers: () => [{ channelId: 'synthetic' }],
      },
      '../functions/config/membershipDriveSync': { resolveSupabaseRosterConfig: () => ({ databaseUrl: 'synthetic' }) },
      '../functions/node_modules/firebase-admin/app': {
        initializeApp: () => { calls.push('init'); return {}; },
        applicationDefault: () => ({}), deleteApp: async () => calls.push('close'),
      },
      '../functions/node_modules/firebase-admin/auth': { getAuth: () => ({}) },
      '../functions/services/adminMembershipCsv': { createAdminSupabaseMembershipCsv: () => ({
        async applyLatest() { calls.push('apply'); if (failing) throw Error('synthetic'); return { count: 1 }; },
      }) },
      '../functions/services/cutoverWriteGate': { async requireCutoverWrite({ allowed }) {
        assert.equal(allowed, true);
        calls.push('write gate');
      } },
    };
    const requireMock = name => { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; };
    requireMock.main = loaded;
    vm.runInNewContext(source, { module: loaded, require: requireMock, TextDecoder,
      console: { log() {}, warn() {}, error() {} }, process: {
        env: { GCLOUD_PROJECT: 'ygo-synapse' }, argv: ['node', 'cli', '--supabase', '/synthetic.csv'], exit: exited,
      } });
    assert.equal(await finished, failing ? 1 : 0);
    assert.deepEqual(calls, ['write gate','init','apply','close']);
  }
});
