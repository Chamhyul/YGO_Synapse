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

test('실제 Firebase CLI 함수 분석: 운영 프로젝트의 배포 대상과 실행 계정', { timeout: 30000 }, async () => {
  const project = 'ygo-synapse';
  const config = { projectId: project, storageBucket: `${project}.firebasestorage.app` };
  const build = await new Delegate(project, root, path.join(root, 'functions'), 'nodejs24')
    .discoverBuild({ firebase: config }, loadFirebaseEnvs(config, project));
  for (const name of retiredCardWorkers) {
    assert.ok(!Object.hasOwn(build.endpoints, name), `${name}은 Firebase로 다시 배포되지 않아야 합니다.`);
  }
  for (const name of membershipWorkers) {
    assert.ok(Object.hasOwn(build.endpoints, name), `${name}의 배포 정의가 필요합니다.`);
  }
  const accounts = new Map();
  for (const name of [
    'checkMembershipCsv', 'checkMembershipDiscord', 'checkSheet', 'searchDeck', 'getDeckCards',
    'updateUserSettings', 'updateNickname', 'clearUserData', 'migrateFromSheet', 'migrateFromData',
    'moveCards', 'addCards', 'discardCards', 'getRegistrationStatus', 'completeRegistration',
  ]) {
    accounts.set(name, 'synapse-public-http@ygo-synapse.iam.gserviceaccount.com');
  }
  for (const name of ['getPublicCardData', 'resolveCardNames', 'getCardsMetaBatch', 'getRamMemoryStats']) {
    accounts.set(name, 'synapse-catalog-read@ygo-synapse.iam.gserviceaccount.com');
  }
  for (const name of ['adminPages', 'adminBackend']) {
    accounts.set(name, '271248187848-compute@developer.gserviceaccount.com');
  }
  for (const name of 'adminHandleOperationRequest manageAdminRole manageNotice checkAdminAccess uploadMembershipCsv migrateCardIllustrations migrateCardNumbersField triggerAutoCrawl rebuildCardNames'.split(' ')) {
    accounts.set(name, 'synapse-admin-actions@ygo-synapse.iam.gserviceaccount.com');
  }
  for (const name of 'verifyDiscordMembership verifyYoutubeMembership startDiscordMembershipVerification startYoutubeMembershipVerification'.split(' ')) {
    accounts.set(name, 'synapse-member-runtime@ygo-synapse.iam.gserviceaccount.com');
  }
  for (const name of 'getPackCids searchPack searchPackNew searchCardByName getCardInfo getCardMetadata crawlPackCardsBatch crawlPackBatchNew searchCardByNo searchCard getCardFullMetaByCid crawlCardMetaByName'.split(' ')) {
    accounts.set(name, 'synapse-card-runtime@ygo-synapse.iam.gserviceaccount.com');
  }
  for (const name of 'getIllustration searchCardByImage getInitialData suggestCardNames'.split(' ')) {
    accounts.set(name, 'synapse-media-runtime@ygo-synapse.iam.gserviceaccount.com');
  }
  for (const name of 'verifyUserIdentity getUserData membershipCsvPrepareLookup'.split(' ')) {
    accounts.set(name, 'synapse-identity-runtime@ygo-synapse.iam.gserviceaccount.com');
  }
  assert.equal(accounts.size, 53);
  for (const name of accounts.keys()) assert.ok(Object.hasOwn(build.endpoints, name), name);
  for (const [name, endpoint] of Object.entries(build.endpoints)) {
    const account = endpoint.serviceAccount || null;
    assert.notEqual(account, retiredCardWorkerAccount, `${name}에서 기존 카드 실행 계정을 사용하면 안 됩니다.`);
    const expected = membershipWorkers.includes(name) ? membershipWriterAccount : accounts.get(name);
    assert.ok(expected, name);
    assert.equal(account, expected, `${name}의 실행 계정이 일치해야 합니다.`);
  }
});
