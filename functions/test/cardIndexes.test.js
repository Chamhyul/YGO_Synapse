const { readSourceFile } = require('./sourceFile');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

function loadModule(file, mocks) {
  const filename = path.join(__dirname, '..', file);
  const module = { exports: {} };
  const sandbox = { module, exports: module.exports, console, Date, Buffer, process,
    require: name => Object.hasOwn(mocks, name) ? mocks[name] : require(name) };
  vm.runInNewContext(readSourceFile(filename, 'utf8'), sandbox, { filename });
  return module.exports;
}

test('목록 저장은 generation 조건을 전달하고 충돌을 전파한다', async () => {
  let condition;
  const storage = loadModule('utils/indexStorage.js', { '../config/firebase': {
    getBucket: () => ({ file: () => ({ save: async (body, options) => {
      condition = options.preconditionOpts.ifGenerationMatch;
      throw Object.assign(Error('충돌'), { code: 412 });
    } }) })
  } });
  await assert.rejects(storage.writeCardManifest([], [], '456'), /충돌/);
  assert.equal(condition, '456');
});

test('운영·로컬 주소 목록이 서버 등록과 일치하고 레거시 호출이 없다',async()=>{
  const source=readSourceFile(path.join(__dirname,'../../public/script.js'),'utf8');
  const registrationLookup=readSourceFile(path.join(__dirname,'../../public/registration-lookup.js'),'utf8');
  const photoLookup=readSourceFile(path.join(__dirname,'../../public/photo-card-search.js'),'utf8');
  const requestedFunctions=[source,registrationLookup,photoLookup].flatMap(moduleSource=>
    Array.from(moduleSource.matchAll(/callApi\(['"]([^'"]+)['"]/g),match=>match[1]));
  const configEnd=source.indexOf('const FIREBASE_CONFIG =');
  assert.ok(configEnd>0,'API 설정과 토큰 준비 코드의 경계를 확인해야 합니다.');
  const configBlockEnd=source.indexOf('\n};',configEnd)+3;
  assert.ok(configBlockEnd>configEnd);
  const config=source.slice(0,configBlockEnd);
  const functions=require('../index');
  assert.equal(typeof functions.rebuildCardNames,'function');
  assert.equal(require.cache[require.resolve('../services/draw2CardClassifierService')],undefined,
    '공통 함수 진입점은 이미지 분석 서비스를 미리 로드하지 않아야 합니다.');
  for(const name of ['rebuildAllCardIndexes','buildIndex','syncCardManifestToStorage'])assert.equal(functions[name],undefined);
  assert.match(registrationLookup,/callApi\('crawlPackCardsBatch',[\s\S]*?\{ cids \}\)/);
  for(const hostname of ['localhost','127.0.0.1','192.168.0.22','ch97-macbookair.local','ygo-synapse.web.app']){
    for(const port of ['', '5005', '5105']){
      const sandbox={location:{hostname,port}};vm.createContext(sandbox);
      vm.runInContext(config+'\nthis.endpoints=FIREBASE_CONFIG.ENDPOINTS;',sandbox);
      for(const [name,url] of Object.entries(sandbox.endpoints)){
        assert.equal(typeof functions[name],'function',name);assert.ok(url.endsWith('/'+name));
      }
      assert.ok(sandbox.endpoints.updateNickname);
      if(['localhost','127.0.0.1','192.168.0.22'].includes(hostname) || hostname.endsWith('.local')){
        assert.ok(sandbox.endpoints.searchCard.startsWith('https://asia-northeast3-ygo-synapse.cloudfunctions.net/'));
        assert.ok(sandbox.endpoints.getPackCids.startsWith('https://asia-northeast3-ygo-synapse.cloudfunctions.net/'));
        const localHost = hostname === 'localhost' ? '127.0.0.1' : hostname;
        const functionsPort = port === '5105' ? '5101' : '5001';
        assert.equal(sandbox.endpoints.getRegistrationStatus, `http://${localHost}:${functionsPort}/ygo-synapse/asia-northeast3/getRegistrationStatus`);
        assert.ok(sandbox.endpoints.addCards.startsWith(`http://${localHost}:${functionsPort}/`));
        // 사진 검색은 모델·인덱스 운영 키 없이 고정 운영 API를 사용한다.
        assert.equal(sandbox.endpoints.searchCardByImage, 'https://asia-northeast3-ygo-synapse.cloudfunctions.net/searchCardByImage');
        assert.ok(sandbox.endpoints.crawlPackCardsBatch.startsWith(`http://${localHost}:${functionsPort}/`));
      }
      if(hostname==='ygo-synapse.web.app') {
        assert.ok(Object.values(sandbox.endpoints).every(url => url.startsWith('https://asia-northeast3-ygo-synapse.cloudfunctions.net/')));
      }
      for(const name of requestedFunctions)assert.ok(sandbox.endpoints[name],name);
      for(const name of ['keepAlivePing','checkMembership','cleanNumbersCollection','buildIndex'])assert.equal(sandbox.endpoints[name],undefined);
    }
  }
  const helper=source.slice(source.indexOf('const cardResponseCache ='),source.indexOf('// 검색 시 최신 공통 목록'));
  const sandbox={location:{hostname:'localhost'}};vm.createContext(sandbox);vm.runInContext(config+helper,sandbox);
  await assert.rejects(sandbox.requestApi('missing'),/등록되지 않은/);
});

test('초기 데이터는 본문 중복 없이 Storage 링크와 generation만 반환한다',async()=>{
  const metadata={
    'public/cardNames.json':{updated:'2026-09-05T00:00:00.000Z',generation:'101'},
    'public/packs.json':{updated:'2026-09-05T00:00:01.000Z',generation:'102'},
    'public/rarityMapping.json':{updated:'2026-09-05T00:00:02.000Z',generation:'103'},
  };
  const routes=loadModule('routes/initialData.js',{
    'firebase-functions/v2/https':{onRequest:(_,fn)=>fn},
    '../config/firebase':{
      db:{collection:()=>({doc:()=>({})})},admin:{},FieldValue:{},
      getBucket:()=>({name:'test.appspot.com',file:name=>({getMetadata:async()=>[metadata[name]]})}),
    },
    '../services/cardResources':require('../services/cardResources'),
    '../utils/inventoryStorage':{},'../services/inventoryMigrationService':{},
    '../utils/auth':{setCors(){},verifyAppCheck:async()=>true,verifyRegisteredUser:async()=>null},
  });
  let body;
  const res={status(){return this;},json(value){body=value;return this;}};
  await routes.getInitialData({method:'GET'},res);
  assert.equal(body.schemaVersion,2);
  assert.equal(body.syncType,'storage-links');
  assert.deepEqual(Object.keys(body.resources),['cardManifest','packs','rarity']);
  assert.equal(body.resources.cardManifest.generation,'101');
  assert.match(body.resources.cardManifest.url,/public%2FcardNames\.json\?alt=media$/);
  for(const removed of ['cardNames','packData','rarity','masterCache'])assert.equal(body[removed],undefined);
});

test('닉네임 라우트는 인증된 사용자만 저장하고 잘못된 입력을 거절한다',async()=>{
  const writes=[];let uid='user-1';
  const repository=require('../services/userProfileRepository').createFirestoreUserProfileRepository({
    db:{collection:name=>({doc:id=>({set:async value=>writes.push({name,id,value})})})},FieldValue:{serverTimestamp:()=> 'time'}
  });
  const routes=loadModule('routes/user.js',{
    'firebase-functions/v2/https':{onRequest:(_,fn)=>fn},
    '../services/userStorageRequestGuard':{withUserStorageRequestGuard:fn=>fn},
    '../services/userProfileRepository':{getUserProfileRepository:()=>repository},
    '../utils/common':{},'../utils/packsStorage':{},'../utils/inventoryStorage':{},
    '../services/cardQueryService':{},'../services/inventoryMigrationService':{},
    '../utils/auth':{setCors(){},verifyRegisteredUser:async()=>uid},
  });
  let status=200,body;
  const res={status(code){status=code;return this;},json(value){body=value;return this;}};
  await routes.updateNickname({method:'POST',body:{nickname:'  새이름  '}},res);
  assert.equal(body.success,true);assert.equal(writes[0].value.Nickname,'새이름');
  await routes.updateNickname({method:'POST',body:{nickname:'12345678901'}},res);assert.equal(status,400);
  await routes.updateNickname({method:'GET'},res);assert.equal(status,405);
  uid=null;await routes.updateNickname({method:'POST',body:{nickname:'저장불가'}},res);
  assert.equal(writes.length,1);
});
