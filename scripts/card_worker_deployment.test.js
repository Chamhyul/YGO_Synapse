'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// Docker 이미지에 고정 설치된 CLI로 실제 별도 프로세스 분석 경로를 검사한다.
const cli = '/usr/local/lib/node_modules/firebase-tools/lib/';
const { Delegate } = require(`${cli}deploy/functions/runtimes/node`);
const { loadFirebaseEnvs } = require(`${cli}functions/env`);
const root = path.resolve(__dirname, '..');
const retiredCardWorkerAccount = 'card-worker@ygo-synapse.iam.gserviceaccount.com';
const membershipWriterAccount = 'user-storage-writer@ygo-synapse.iam.gserviceaccount.com';
const retiredCardWorkers = [
  'autoCrawlFull', 'autoCrawlQuick', 'autoCrawlTask',
  'processCardIndexTask', 'migrateCardNumbersTask', 'migrateCardIllustrationsTask',
];
const membershipWorkers = ['processMembershipClaimsTask', 'syncYoutubeMembershipCsvFromDrive'];

for (const { project, flags, production, label } of [
  { project: 'ygo-synapse', flags: {}, production: true, label: '운영 프로젝트' },
  { project: 'demo-ygo', flags: {}, production: false, label: '미등록 프로젝트' },
  { project: 'ygo-synapse', flags: { FUNCTIONS_EMULATOR: 'true' }, production: false, label: '로컬 에뮬레이터' },
]) {
  test(`실제 Firebase CLI 함수 분석: ${label}의 실행 계정`, { timeout: 30000 }, async () => {
    const config = { projectId: project, storageBucket: `${project}.firebasestorage.app` };
    const env = { ...loadFirebaseEnvs(config, project), ...flags };
    const build = await new Delegate(project, root, path.join(root, 'functions'), 'nodejs24')
      .discoverBuild({ firebase: config }, env);
    for (const name of retiredCardWorkers) {
      assert.ok(!Object.hasOwn(build.endpoints, name), `${name}은 Firebase로 다시 배포되지 않아야 합니다.`);
    }
    for (const name of membershipWorkers) {
      assert.ok(Object.hasOwn(build.endpoints, name), `${name}의 배포 정의가 필요합니다.`);
    }
    for (const [name, endpoint] of Object.entries(build.endpoints)) {
      const account = endpoint.serviceAccount || null;
      assert.notEqual(account, retiredCardWorkerAccount, `${name}에서 기존 카드 실행 계정을 사용하면 안 됩니다.`);
      const expected = production && membershipWorkers.includes(name) ? membershipWriterAccount : null;
      assert.equal(account, expected, `${name}의 실행 계정이 일치해야 합니다.`);
    }
  });
}
