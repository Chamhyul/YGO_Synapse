'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const migration = {pendingCount:0,unresolvedCount:0,nextRetryAt:0,retryAt:0,retryableError:false};

test('저장된 CID 요약은 태그·타입·기한을 엄격히 읽고 결측·손상은 전체 조회 대상으로 둔다',()=>{
 const {readSyncMigration}=require('../services/user-storage/inventoryApiSummary');const {encodeValue}=require('../services/user-storage/codec');
 const future={...migration,unresolvedCount:1,nextRetryAt:Date.now()+10000};assert.deepEqual(readSyncMigration(encodeValue(future).value),future);
 for(const value of [undefined,null,{}, {t:'object'},encodeValue({...future,nextRetryAt:'later'}).value,encodeValue({...future,pendingCount:1}).value,encodeValue({...future,nextRetryAt:Date.now()-1}).value,encodeValue({...future,extra:true}).value])assert.equal(readSyncMigration(value),undefined);
});
