'use strict';

const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { prepare } = require('../../scripts/prepare_supabase_production.cjs');
const { hosting } = require('../../firebase.json');
const example = require('../production.example.json');
const { configuration } = require('../api/config.cjs');
const { resolveProfileWriterConfig } = require('../../functions/config/userProfileWriter');
const {
  resolveUserInventoryImportConfig, resolveMembershipImportConfig, resolveImportReceiptConfig,
} = require('../../functions/config/membershipDriveSync');
const { resolveAdminSessionImportUrl } = require('../../functions/config/adminSessionStorage');
const { resolveCardApiStorage } = require('../../functions/config/cardApiStorage');
const { resolveCutoverUrl } = require('../../functions/config/cutoverWriteGate');

const filled = {
  ...example, apiImageDigest: 'sha256:' + 'a'.repeat(64), jobImageDigest: 'sha256:' + 'b'.repeat(64),
  secretVersions: Object.fromEntries(Object.keys(example.secretVersions).map((name, index) => [name, String(index + 1)])),
};
const plan = prepare(filled, hosting);
const env = container => Object.fromEntries(container.env.filter(item => 'value' in item).map(({ name, value }) => [name, value]));
const url = (role, ref) => `postgres://${role}@db.${ref}.supabase.co/postgres?sslmode=verify-full`;

test('운영 검수 사용 시 제공 매니페스트를 해시로 고정한다',()=>{
  const artwork={manifestHash:'c'.repeat(64),reviewEnabled:true};
  const config=env(prepare({...filled,artwork},hosting).api.spec.template.spec.containers[0]);
  assert.equal(config.TRANSITION_ARTWORK_MANIFEST_OBJECT,'system/illustrations/v2/'+artwork.manifestHash+'.json');
  assert.equal(config.ARTWORK_REVIEW_ENABLED,'1');
  assert.throws(()=>prepare({...filled,artwork:{...artwork,manifestHash:'latest'}},hosting));
});

test('입력이 비어 있으면 검토본만 출력하고 배포 명세 출력을 막는다', () => {
  const args = ['scripts/prepare_supabase_production.cjs', 'transition/production.example.json'];
  const result = JSON.parse(execFileSync(process.execPath, [...args, 'review'], { encoding: 'utf8' }));
  assert.equal(result.missing.length, 14);
  assert.ok(result.missing.includes('ARTWORK_SIGNING_KEY'));
  assert.throws(() => execFileSync(process.execPath, [...args, 'api'], { stdio: 'pipe' }), { status: 1 });
  assert.throws(() => prepare({ ...filled, apiImageDigest: 'latest' }, hosting));
  assert.throws(() => prepare({ ...filled, secretVersions: { ...filled.secretVersions, DATABASE_URL: 'latest' } }, hosting));
});

test('Hosting은 기존 경로를 유지하고 운영 API 리비전으로만 연결한다', () => {
  const rewrite = plan.hosting.hosting.rewrites.at(-2);
  assert.deepEqual(rewrite, { source: '/api/v2/**', run: {
    serviceId: plan.api.metadata.name, region: plan.region, pinTag: true,
  } });
  assert.deepEqual(plan.hosting.hosting, hosting);
  assert.deepEqual(prepare(filled, plan.hosting.hosting).hosting, plan.hosting);
  const container = plan.api.spec.template.spec.containers[0];
  assert.deepEqual(container.env.find(item => item.name === 'ARTWORK_SIGNING_KEY').valueFrom.secretKeyRef,
    {name:'ARTWORK_SIGNING_KEY', key:filled.secretVersions.ARTWORK_SIGNING_KEY});
  assert.ok(container.image.endsWith(filled.apiImageDigest));
  const apiEnv = env(container);
  assert.ok(container.env.some(item=>item.valueFrom?.secretKeyRef.name==='ARTWORK_EDGE_TOKEN'));
  assert.deepEqual(apiEnv.TRANSITION_ALLOWED_ORIGINS.split(','),['https://ygosynapse.com','https://ygo-synapse.web.app','https://ygo-synapse.firebaseapp.com']);
  assert.equal(apiEnv.TRANSITION_DISCORD_REDIRECT_URI,'https://ygo-synapse.web.app/');
  const primary=prepare(filled,hosting,{primaryDomain:true});
  assert.equal(env(primary.api.spec.template.spec.containers[0]).TRANSITION_DISCORD_REDIRECT_URI,'https://ygosynapse.com/');
  const settings = {
    ...apiEnv,
    DATABASE_URL: url('synapse_transition_prod', apiEnv.SUPABASE_PROJECT_REF),
    TRANSITION_MEMBERSHIP_DATABASE_URL: url('synapse_membership_api', apiEnv.SUPABASE_PROJECT_REF),
  };
  assert.equal(configuration(settings).databaseRole, 'synapse_transition_prod');
  assert.throws(() => configuration({ ...settings, DATABASE_URL: url('synapse_transition_api', apiEnv.SUPABASE_PROJECT_REF) }));
  assert.throws(() => configuration({ ...settings, DATABASE_URL: settings.DATABASE_URL.replace('verify-full', 'require') }));
  assert.throws(() => configuration({ ...settings, DATABASE_URL: settings.DATABASE_URL + '&sslmode=disable' }));
  assert.throws(() => configuration({ ...settings, TRANSITION_ENV: 'prod' }));
});

test('Cloud Run은 DB 준비 후 열리는 API 포트를 1초마다 최대 60초간 확인한다', () => {
  const [container] = plan.api.spec.template.spec.containers;
  assert.deepEqual(container.startupProbe, {
    tcpSocket: { port: container.ports[0].containerPort }, periodSeconds: 1, timeoutSeconds: 1, failureThreshold: 60,
  });
});

test('운영 API는 기본 자원과 인스턴스 상한을 유지하고 기동 시 CPU를 부스트한다', () => {
  const { metadata, spec } = plan.api.spec.template;
  assert.equal(metadata.annotations['run.googleapis.com/startup-cpu-boost'], 'true');
  assert.equal(metadata.annotations['autoscaling.knative.dev/maxScale'], '1');
  assert.deepEqual(spec.containers[0].resources.limits, { cpu: '1', memory: '256Mi' });
});

test('Job은 폐기한 DB 연결을 만들지 않고 여섯 SQL 전용 연결의 검사를 통과한다', () => {
  const execution = plan.job.spec.template.spec;
  const task = execution.template.spec;
  assert.equal(execution.taskCount, 1);
  assert.equal(execution.parallelism, 1);
  assert.equal(task.maxRetries, 0);
  const [container] = task.containers;
  assert.deepEqual(container.args, ['writer', '--help']);
  assert.ok(container.image.endsWith(filled.jobImageDigest));
  const jobEnv = { ...env(container), CLOUD_RUN_JOB: plan.job.metadata.name, CLOUD_RUN_EXECUTION: 'offline-verification' };
  const [mount] = container.volumeMounts;
  const [volume] = task.volumes;
  assert.equal(mount.name, volume.name);
  assert.equal(volume.secret.secretName, 'ygo-supabase-production-ca');
  assert.deepEqual(volume.secret.items, [{ key: filled.secretVersions.SUPABASE_CA_CERTIFICATE, path: 'ca.crt' }]);
  assert.equal(jobEnv.NODE_EXTRA_CA_CERTS, `${mount.mountPath}/ca.crt`);
  const bindings = [
    ['USER_INVENTORY_IMPORT_SUPABASE_URL', 'synapse_user_inventory_import_api', resolveUserInventoryImportConfig],
    ['MEMBERSHIP_IMPORT_SUPABASE_URL', 'synapse_membership_import_api', resolveMembershipImportConfig],
    ['IMPORT_RECEIPT_SUPABASE_URL', 'synapse_import_receipt_api', resolveImportReceiptConfig],
    ['ADMIN_SESSION_IMPORT_SUPABASE_URL', 'synapse_admin_session_import_api', resolveAdminSessionImportUrl],
    ['CARD_API_MANAGEMENT_SUPABASE_URL', 'synapse_card_api_manage', env => resolveCardApiStorage(env, { management: true })],
    ['USER_CUTOVER_RELEASE_SUPABASE_URL', 'synapse_cutover_release_api', env => resolveCutoverUrl(env, true)],
  ];
  assert.ok(!container.env.some(item=>item.name.startsWith('USER_PROFILE_WRITER_') || item.name==='USER_DATABASE_URL'));
  assert.throws(()=>resolveProfileWriterConfig(jobEnv));
  assert.equal(container.env.filter(item => item.valueFrom).length, bindings.length);
  for (const [name, role, resolve] of bindings) {
    const binding = container.env.find(item => item.name === name);
    assert.deepEqual(binding.valueFrom.secretKeyRef, { name, key: filled.secretVersions[name] });
    const result = resolve({ ...jobEnv, [name]: url(role, jobEnv.SUPABASE_PROJECT_REF) });
    assert.equal(result.databaseUrl ?? result, url(role, jobEnv.SUPABASE_PROJECT_REF));
  }
});
