'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../../public/script.js'), 'utf8');
const copy = value => structuredClone(value);

function fixture(initial = {}) {
  let disk = copy(initial);
  let fail = false;
  const context = vm.createContext({
    CardDataStore: {}, updateNormalizedNames() {},
    cardCacheInstance: { setAllKnownNames() {} }, console: { warn() {} },
  });
  vm.runInContext(source.slice(source.indexOf('const MasterDB = {'), source.indexOf('class ClientCache {')),
    context);
  const cache = vm.runInContext('CardListCache', context);
  const db = vm.runInContext('MasterDB', context);
  // 외부 DB에 연결하지 않고 트랜잭션 완료·실패와 저장 전 최신 읽기를 재현합니다.
  db.open = async () => ({ transaction() {
    const working = copy(disk);
    const tx = { objectStore() { return {
      get(key) {
        const request = {};
        queueMicrotask(() => { request.result = working[key]; request.onsuccess(); });
        return request;
      },
      put(value, key) { working[key] = copy(value); },
      delete(key) { delete working[key]; },
    }; } };
    setImmediate(() => {
      if (fail) { tx.error = new Error('저장 실패'); tx.onabort(); }
      else { disk = working; tx.oncomplete(); }
    });
    return tx;
  } });
  cache.init(disk);
  return { cache, db, context, get disk() { return disk; },
    failWrites() { fail = true; }, externalSupplement(value) { disk.cardListSupplement = value; } };
}

module.exports = { fixture };
