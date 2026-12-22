#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PRODUCTION_TARGETS, PRODUCTION_DATABASE_BACKEND } = require('../functions/config/userStorageTargets');

const project = 'ygo-synapse';
const region = 'asia-northeast3';
const service = 'ygo-supabase-production';
const job = 'ygo-user-storage-writer';
const supabase = 'xeipznzgzvmybnsxavin';
const apiSecrets = {
  ARTWORK_SIGNING_KEY: 'ARTWORK_SIGNING_KEY',
  ARTWORK_EDGE_TOKEN: 'ARTWORK_EDGE_TOKEN',
  DATABASE_URL: 'ygo-supabase-production-db',
  TRANSITION_MEMBERSHIP_DATABASE_URL: 'ygo-supabase-production-membership-db',
  DISCORD_CLIENT_SECRET: 'DISCORD_CLIENT_SECRET',
};
const jobSecrets = {
  USER_INVENTORY_IMPORT_SUPABASE_URL: 'USER_INVENTORY_IMPORT_SUPABASE_URL',
  MEMBERSHIP_IMPORT_SUPABASE_URL: 'MEMBERSHIP_IMPORT_SUPABASE_URL',
  IMPORT_RECEIPT_SUPABASE_URL: 'IMPORT_RECEIPT_SUPABASE_URL',
  ADMIN_SESSION_IMPORT_SUPABASE_URL: 'ADMIN_SESSION_IMPORT_SUPABASE_URL',
  CARD_API_MANAGEMENT_SUPABASE_URL: 'CARD_API_MANAGEMENT_SUPABASE_URL',
  USER_CUTOVER_RELEASE_SUPABASE_URL: 'USER_CUTOVER_RELEASE_SUPABASE_URL',
};
const ca = {
  name: 'supabase-ca',
  secret: 'ygo-supabase-production-ca',
  mount: '/var/run/secrets/synapse-supabase',
  filename: 'ca.crt',
};

function requireFields(object, fields) {
  if (!object || typeof object !== 'object' || Array.isArray(object) ||
      Object.keys(object).sort().join(',') !== [...fields].sort().join(',')) {
    throw Error('운영 설정 입력 필드를 확인해 주세요.');
  }
}

function prepare(input, hosting, { primaryDomain = false } = {}) {
  requireFields(input, ['apiImageDigest', 'jobImageDigest', 'discordClientId', 'discordGuildId', 'secretVersions',
    ...(Object.hasOwn(input,'artwork') ? ['artwork'] : [])]);
  if (Object.hasOwn(input,'artwork')) {
    requireFields(input.artwork,['manifestHash','reviewEnabled']);
    if (typeof input.artwork.reviewEnabled!=='boolean' || !/^[0-9a-f]{64}$/.test(input.artwork.manifestHash))
      throw Error('검증된 일러스트 매니페스트 해시가 필요합니다.');
  }
  requireFields(input.secretVersions, [...Object.keys(apiSecrets), ...Object.keys(jobSecrets), 'SUPABASE_CA_CERTIFICATE']);
  if ([input.discordClientId, input.discordGuildId].some(id => typeof id !== 'string' || !/^\d{17,20}$/.test(id))) {
    throw Error('운영 Discord 앱과 서버 ID를 확인해 주세요.');
  }
  for (const digest of [input.apiImageDigest, input.jobImageDigest]) {
    if (digest !== null && (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(digest))) {
      throw Error('게시된 이미지 digest가 필요합니다.');
    }
  }
  for (const version of Object.values(input.secretVersions)) {
    if (version !== null && (typeof version !== 'string' || !/^[1-9]\d*$/.test(version))) {
      throw Error('시크릿 버전은 숫자로 고정해야 합니다.');
    }
  }
  const productionRewrite = { source: '/api/v2/**', run: { serviceId: service, region, pinTag: true } };
  const configuredRewrites = hosting?.rewrites?.filter(rule => rule.source === '/api/v2/**') || [];
  if (hosting?.site !== project || hosting.public !== 'public' ||
      hosting.rewrites?.at(-1)?.source !== '/{search,inventory,manage,settings}{,/}'
      || hosting.rewrites.at(-1).destination !== '/index.html' || configuredRewrites.length > 1
      || configuredRewrites.some(rule => JSON.stringify(rule) !== JSON.stringify(productionRewrite))) {
    throw Error('기존 운영 Hosting 설정을 확인해 주세요.');
  }
  const source = PRODUCTION_TARGETS.find(target => target.id === 'user-data' && target.projectId === project);
  if (PRODUCTION_DATABASE_BACKEND !== 'supabase' && !source?.writerRunId) throw Error('등록된 운영 writer가 필요합니다.');
  const env = values => Object.entries(values).map(([name, value]) => ({ name, value }));
  const refs = secrets => Object.entries(secrets).map(([name, secret]) => ({
    name, valueFrom: { secretKeyRef: { name: secret, key: input.secretVersions[name] } },
  }));
  const registry = `${region}-docker.pkg.dev/${project}`;
  const image = (name, digest) => digest === null ? null : `${registry}/${name}@${digest}`;
  const storageBucket = `${project}.firebasestorage.app`;
  const origin = `https://${project}.web.app`;
  const api = {
    apiVersion: 'serving.knative.dev/v1',
    kind: 'Service',
    metadata: { name: service, annotations: {
      'run.googleapis.com/ingress': 'all',
      'run.googleapis.com/invoker-iam-disabled': 'true',
    } },
    spec: { template: {
      metadata: { annotations: {
        'autoscaling.knative.dev/maxScale': '1',
        'run.googleapis.com/startup-cpu-boost': 'true',
      } },
      spec: {
        serviceAccountName: `synapse-transition-prod@${project}.iam.gserviceaccount.com`,
        containerConcurrency: 8, timeoutSeconds: 60,
        containers: [{
          image: image('supabase-transition/api', input.apiImageDigest),
          ports: [{ containerPort: 8080 }],
          resources: { limits: { cpu: '1', memory: '256Mi' } },
          startupProbe: { tcpSocket: { port: 8080 }, periodSeconds: 1, timeoutSeconds: 1, failureThreshold: 60 },
          env: [...env({
            TRANSITION_ENV: 'production',
            TRANSITION_AUTH_MODE: 'firebase',
            FIREBASE_PROJECT_ID: project,
            SUPABASE_PROJECT_REF: supabase,
            TRANSITION_ALLOWED_ORIGINS: `https://ygosynapse.com,${origin},https://${project}.firebaseapp.com`,
            TRANSITION_ARTWORK_BUCKET: 'ygo-synapse-transition-artworks',
            ...(input.artwork ? {
              TRANSITION_ARTWORK_MANIFEST_OBJECT:'system/illustrations/v2/'+input.artwork.manifestHash+'.json',
              ARTWORK_REVIEW_ENABLED:input.artwork.reviewEnabled?'1':'0',
            } : {}),
            TRANSITION_DISCORD_REDIRECT_URI: primaryDomain ? 'https://ygosynapse.com/' : origin + '/',
            DISCORD_CLIENT_ID: input.discordClientId,
            DISCORD_GUILD_ID: input.discordGuildId,
          }), ...refs(apiSecrets)],
        }],
      },
    } },
  };
  const writerJob = {
    apiVersion: 'run.googleapis.com/v1',
    kind: 'Job',
    metadata: { name: job },
    spec: { template: { spec: {
      taskCount: 1,
      parallelism: 1,
      template: { spec: {
        serviceAccountName: `user-storage-writer@${project}.iam.gserviceaccount.com`,
        timeoutSeconds: '3600',
        maxRetries: 0,
        containers: [{
          image: image('user-storage-jobs/user-storage-writer', input.jobImageDigest),
          args: ['writer', '--help'],
          resources: { limits: { cpu: '2', memory: '1Gi' } },
          volumeMounts: [{ name: ca.name, mountPath: ca.mount }],
          env: [...env({
            NODE_ENV: 'production',
            NODE_EXTRA_CA_CERTS: `${ca.mount}/${ca.filename}`,
            GCLOUD_PROJECT: project,
            ...(source ? {
              USER_STORAGE_BACKEND: 'rtdb', USER_STORAGE_MODE: 'production', USER_STORAGE_TARGET: source.id,
              USER_DATABASE_URL: source.databaseURL, USER_PROFILE_WRITER_MODE: 'production',
              USER_PROFILE_WRITER_RUN_ID: source.writerRunId,
            } : {}),
            STORAGE_BUCKET: storageBucket,
            SUPABASE_PROJECT_REF: supabase,
            CARD_API_ACCESS_BACKEND: 'supabase',
          }), ...refs(jobSecrets)],
        }],
        volumes: [{
          name: ca.name,
          secret: {
            secretName: ca.secret,
            items: [{ key: input.secretVersions.SUPABASE_CA_CERTIFICATE, path: ca.filename }],
          },
        }],
      } },
    } } },
  };
  const hostingConfig = structuredClone(hosting);
  if (!configuredRewrites.length) hostingConfig.rewrites.splice(-1, 0, productionRewrite);
  const missing = ['apiImageDigest', 'jobImageDigest'].filter(key => input[key] === null)
    .concat(Object.keys(input.secretVersions).filter(key => input.secretVersions[key] === null));
  return { project, region, missing, api, job: writerJob, hosting: { hosting: hostingConfig } };
}

function main([filename, artifact, ...extra]) {
  const primaryDomain = extra.length === 1 && extra[0] === '--primary-domain';
  if (!filename || (extra.length && !primaryDomain) || !['review', 'api', 'job', 'hosting'].includes(artifact)) {
    throw Error('사용법: node scripts/prepare_supabase_production.cjs INPUT review|api|job|hosting [--primary-domain]');
  }
  const input = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const firebase = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../firebase.json'), 'utf8'));
  const plan = prepare(input, firebase.hosting, { primaryDomain });
  if (artifact !== 'review' && plan.missing.length) throw Error('이미지 digest와 시크릿 버전을 채워 주세요.');
  process.stdout.write(JSON.stringify(artifact === 'review' ? plan : plan[artifact], null, 2) + '\n');
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
module.exports = { prepare };
