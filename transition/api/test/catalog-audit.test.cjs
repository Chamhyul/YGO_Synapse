'use strict';
const {test} = require('node:test'), assert = require('node:assert/strict');
const {buildAuditQuery,runAudit} = require('../audit/catalog.cjs');
const {loadAuditScope} = require('../audit/checkpoints.cjs');

test('audit scope rejects malformed identifiers and duplicate expected cards',()=>{
  assert.throws(()=>buildAuditQuery({completedPacks:[{pid:"1');delete",locale:'ko'}]}),/INVALID_COMPLETED/);
  assert.throws(()=>buildAuditQuery({expectedPacks:[{pid:'1',locale:'ko',cids:[4,4]}]}),/INVALID_EXPECTED/);
  assert.throws(()=>buildAuditQuery({sampleLimit:201}),/INVALID_SAMPLE/);
  assert.match(buildAuditQuery(),/finished_packs as materialized\(select p\.\* from catalog\.packs p where false\)/);
});
test('failed audit rolls back and releases its read-only repeatable snapshot',async()=>{
  const calls=[]; const client={async query(sql){calls.push(sql);if(sql.startsWith('with active'))throw Error('query failure');},release(){calls.push('release');}};
  await assert.rejects(runAudit({connect:async()=>client}),/query failure/);
  assert.equal(calls[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.deepEqual(calls.slice(-2),['ROLLBACK','release']);
});
test('checkpoint scope excludes active pack and uses recovered Japanese snapshot',async()=>{
  const files={state:{version:1,id:'test',localeIndex:1,packIndex:1,counts:{ko:{packs:2},ja:{packs:1}},recovery:{locale:'ja',id:'fix'}},
    'catalogs/ko':[{pid:'1',locale:'ko'},{pid:'2',locale:'ko'}], 'catalogs/ja':[{pid:'3',locale:'ja'},{pid:'4',locale:'ja'}],
    'pack-results/ko/1':{status:'review'},'pack-results/ko/2':{status:'complete',expected:1},'packs/ko/2':{pid:'2',locale:'ko',cids:[4007]},
    'pack-results/ja/3':{status:'review'},'pack-rechecks/fix/ja/3':{status:'complete',expected:1},
    'rechecked-packs/fix/ja/3':{pid:'3',locale:'ja',cids:[4538]}};
  const r=await loadAuditScope(async key=>files[key]||null,{packLimit:0});
  assert.equal(r.completedPacks.length,3);assert.equal(r.expectedPacks.length,2);assert.equal(r.coverage.reviews.length,1);
  assert.ok(!r.completedPacks.some(p=>p.pid==='4'));assert.deepEqual(r.expectedPacks[1].cids,[4538]);
  files.state.packIndex=2;await assert.rejects(loadAuditScope(async key=>files[key]),/CURSOR_MISMATCH/);
});
test('checkpoint sample is distributed and missing evidence remains visible',async()=>{
  const catalog=Array.from({length:5},(_,i)=>({pid:String(i+1),locale:'ko'}));
  const r=await loadAuditScope(async key=>key==='state'?{version:1,id:'test',localeIndex:0,packIndex:5,counts:{ko:{packs:5}}}:key==='catalogs/ko'?catalog:null,{packLimit:2});
  assert.deepEqual(r.coverage.skipped.map(p=>p.pid),['1','5']);assert.equal(r.expectedPacks.length,0);
});
