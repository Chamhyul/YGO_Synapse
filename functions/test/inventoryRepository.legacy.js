'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const error = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });

function loadFacade(backend, getRepository) {
  let storageAccess = 0;
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../utils/inventoryStorage.js'), 'utf8'), {
    module, exports: module.exports, process: { env: { USER_STORAGE_BACKEND: backend } },
    require(name) {
      if (name === '../config/firebase') return { admin: { storage() { storageAccess++; throw Error('Storage 접근 금지'); } } };
      if (name === '../services/inventoryRepository') return { getRtdbInventoryRepository: getRepository };
      throw Error(name);
    },
  });
  return { facade: module.exports, storageAccess: () => storageAccess };
}

test('RTDB 설정 오류·연결 실패에서 기존 Storage로 대체하지 않는다', async () => {
  for (const backend of ['invalid', 'rtdb']) {
    const { facade, storageAccess } = loadFacade(backend, () => { throw error('USER_STORAGE_CONFIG_INVALID'); });
    for (const call of [() => facade.downloadInventory('synthetic'),
      () => facade.updateInventoryWithRetry('synthetic', () => {}), () => facade.deleteInventory('synthetic')]) {
      await assert.rejects(call(), { code: 'USER_STORAGE_CONFIG_INVALID' });
    }
    assert.equal(storageAccess(), 0);
  }
});

test('실제 런타임 진입점은 운영 프로젝트 설정을 SDK 생성 전에 거부한다', () => {
  const { getRtdbInventoryRepository } = require('../services/inventoryRepository');
  const keys = ['NODE_ENV', 'USER_STORAGE_BACKEND', 'GCLOUD_PROJECT'];
  const before = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, { NODE_ENV: 'test', USER_STORAGE_BACKEND: 'rtdb', GCLOUD_PROJECT: 'production-example' });
    assert.throws(getRtdbInventoryRepository, { code: 'USER_STORAGE_CONFIG_INVALID' });
  } finally {
    for (const key of keys) {
      if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key];
    }
  }
});
