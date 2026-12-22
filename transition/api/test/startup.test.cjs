'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {prepareStartup} = require('../server.cjs');
const {createDeckSource} = require('../registration-sources.cjs');

test('서로 독립적인 준비를 함께 시작하고 모두 성공해야 일러스트 목록을 전달한다', async () => {
  const phases = {};
  const artwork = {synthetic:true};
  const gates = new Map();
  const hold = name => new Promise(resolve => gates.set(name,resolve));
  const check = name => ({ready:()=>hold(name)});
  const pending = prepareStartup({
    database:check('catalog'), packPreviewDatabase:check('packs'),
    previewInventoryDatabase:check('inventory'), loadArtwork:()=>hold('artwork'),
  },phases);
  assert.deepEqual([...gates.keys()].sort(),['artwork','catalog','inventory','packs']);
  for(const release of gates.values()) release(artwork);
  assert.equal(await pending,artwork);
  for(const name of gates.keys()) {
    assert.ok(phases[name].startMs>=0 && phases[name].durationMs>=0);
  }
});

test('멤버십 권한 검사 실패 시 진행 중인 DB 준비를 기다리고 오류 원문을 계측에서 제외한다',async()=>{
  const phases = {};
  let release;
  const gate = new Promise(resolve=>{release=resolve;});
  const pending = prepareStartup({
    database:{ready:()=>gate},
    writer:{pool:{query:async()=>({rows:[{writer:true,inventory:true}]})}},
    loadArtwork:async()=>undefined,
  },phases);
  let finished=false;
  const rejected = assert.rejects(pending,/멤버십 DB/).then(()=>{finished=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(phases.membership.failed,true);
  assert.equal(finished,false);
  release();
  await rejected;
  assert.deepEqual(Object.keys(phases.membership).sort(),['durationMs','failed','startMs']);
});

test('일러스트 또는 카탈로그 오류가 있으면 서버 준비에 실패한다',async()=>{
  for(const target of ['artwork','catalog']){
    const phases={};
    const check=async name=>{if(name===target)throw Error('synthetic-error');};
    await assert.rejects(prepareStartup({
      database:{ready:()=>check('catalog')},loadArtwork:()=>check('artwork'),
    },phases),/synthetic-error/);
    assert.equal(phases[target].failed,true);
    assert.ok(!JSON.stringify(phases).includes('synthetic-error'));
  }
});

test('덱 파서는 서버 준비와 잘못된 요청에서 로드하지 않고 첫 유효 HTML부터 재사용한다',async()=>{
  const parser=require.resolve('cheerio');
  const source=createDeckSource(async()=>new Response('<div id="deck_image"><a target="_blank"><img title="카드"></a></div>'));
  assert.throws(()=>source.cards('https://example.com/'),/INVALID_QUERY/);
  assert.equal(require.cache[parser],undefined);
  const read=()=>source.cards('https://www.db.yugioh-card.com/yugiohdb/member_deck.action');
  assert.deepEqual((await read()).cards,[{name:'카드'}]);
  const loaded=require.cache[parser];
  assert.ok(loaded);
  assert.deepEqual((await read()).cards,[{name:'카드'}]);
  assert.equal(require.cache[parser],loaded);
});

test('DB와 일러스트 준비가 끝나기 전에 인증 SDK를 초기화하고 완료를 기다린다',async()=>{
 const phases={},started=[];
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 const pending=prepareStartup({
  database:{ready:()=>{started.push('db');return gate;}},
  loadArtwork:()=>{started.push('artwork');return gate;},
  prepareAuth:()=>{started.push('auth');return gate;},
 },phases);
 assert.deepEqual(started,['db','artwork','auth']);
 release('ready');
 assert.equal(await pending,'ready');
 assert.ok(phases.auth.durationMs>=0);
});

test('서버 자격 증명 준비 지연·실패는 기동을 막지 않고 오류 내용도 기록하지 않는다',async()=>{
 const phases={};
 let reject;
 const pending=new Promise((_,fail)=>{reject=fail;});
 const result=await prepareStartup({
  database:{ready:async()=>{}},loadArtwork:async()=>'ready',
  prepareAuth:()=>{},prepareCredential:()=>pending,preparePublicKeys:()=>pending,
 },phases);
 assert.equal(result,'ready');
 assert.ok(phases.authCredential.startMs>=0);
 assert.equal(phases.authCredential.durationMs,undefined);
 reject(Error('PRIVATE'));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(phases.authCredential.failed,true);
 assert.equal(phases.authPublicKeys.failed,true);
 assert.ok(phases.authCredential.durationMs>=0);
 assert.ok(!JSON.stringify(phases).includes('PRIVATE'));
});
