'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const transportModule = require('../services/adminTransport');
const { createAdminRouteHandlers } = require('../services/adminPageRuntime');

function load(relative, mocks, env = {}) {
  const filename = path.join(__dirname, '..', relative), loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = name => {
    assert.ok(Object.hasOwn(mocks, name), `격리되지 않은 의존성: ${relative}: ${name}`);
    return mocks[name];
  };
  // 공유 env 객체는 실행 중 설정 변경과 캐시된 객체의 다음 호출을 검사한다.
  loaded.taskEnvironment = env;
  loaded._compile(`const process = { env: module.taskEnvironment };\n${fs.readFileSync(filename, 'utf8')}`, filename);
  return loaded.exports;
}

function response() {
  return { code: 200, headers: {}, set(key, value) { this.headers[key.toLowerCase()] = value; return this; },
    status(code) { this.code = code; return this; }, type(value) { this.set('Content-Type', value); return this; },
    send(body) { this.body = body; return this; }, json(body) { this.body = body; return this; } };
}
function request(url, options = {}) {
  return { url, originalUrl: url, method: options.method || 'GET', protocol: 'http', body: options.body || {},
    headers: { host: 'localhost:5005', origin: 'http://localhost:5005', 'content-type': 'application/json',
      ...options.headers } };
}

function loadRoutes(env, runtimeFactory = createAdminRouteHandlers) {
  const calls = [];
  const dependencies = [];
  const exports = load('routes/admin/pages.js', {
    'firebase-functions/v2/https': { onRequest: (_options, handler) => handler },
    'node:fs/promises': { readFile: async () => '<html></html>' },
    'node:path': path,
    '../../config/firebase': { admin: {
      auth() { calls.push('auth'); return {}; },
      storage() { calls.push('storage'); return { bucket: () => ({}) }; },
    }, db: {} },
    '../../services/adminPageRuntime': { createAdminRouteHandlers: options => runtimeFactory({ ...options, env,
      createPageHandler(options) {
        dependencies.push(options);
        calls.push('create-production'); return (_req, res) => { calls.push('production'); return res.json({ source: 'production' }); };
      },
    }) },
    '../../services/adminErrorSummary': { createErrorSummaryService: () => async () => ({}) },
    '../../services/adminTrafficSummary': { createTrafficSummaryService: () => async () => ({}) },
    '../../services/adminActionHistory': { createAdminActionHistory: () => async () => ({entries:[]}) },
    '../../services/serverTaskHistory': { createServerTaskHistory: () => async () => ({entries:[]}) },
    '../../services/noticeService': { createNoticeService: () => ({}), createStorageNoticeStore: () => ({}) },
    get '../../services/membershipCsvService'() {
      calls.push('membership-module');
      return { createMembershipCsvService: () => { calls.push('membership'); return {}; }, createFirestoreMembershipCsvStore: () => ({}) };
    },
    '../../services/membershipCsvRepository': { getMembershipCsvStore: () => { calls.push('membership-store'); return {}; } },
    '../../services/adminTransport': {
      ...transportModule,
      createAdminBackendHandler: ({ handler }) => transportModule.createAdminBackendHandler({ handler, env }),
      createAdminProxy: () => (_req, res) => { calls.push('proxy'); return res.json({ source: 'proxy' }); },
      createLocalAdminRenderer: () => async () => '',
    },
    googleapis: { google: {} },
  }, env);
  return { calls, dependencies, async call(name, url) { const res = response(); await exports[name](request(url), res); return res; } };
}

module.exports = { load, loadRoutes, request, response };
