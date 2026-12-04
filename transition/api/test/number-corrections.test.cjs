'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {correctPrintingNumber,uncorrectedNumberCondition}=require('../crawler/number-corrections.cjs');
const {corrected}=require('../crawler/writer.cjs');

test('all 81 Korean numbers and the approved German card are corrected idempotently',()=>{
 const cases=[...Array.from({length:30},(_,i)=>({cid:10849,locale:'ko',pid:'78809000',number:'DP15-JP'+String(i+1).padStart(3,'0')})),
  ...Array.from({length:51},(_,i)=>({cid:12998,locale:'ko',pid:'78812003',number:'20AP-JP'+String(i+51).padStart(3,'0')})),
  {cid:4439,locale:'de',pid:'23301000',number:'SDY-G023'}];
 for(const row of cases){const number=correctPrintingNumber(row);assert.notEqual(number,row.number);assert.equal(number, row.locale==='ko'?row.number.replace('-JP','-KR'):'SDY-G022');assert.equal(correctPrintingNumber({...row,number}),number);}
 assert.equal(correctPrintingNumber({cid:4007,locale:'ko',pid:'78812002',number:'20AP-JP000'}),'20AP-KR000');
});
test('Japanese printings, other packs, the other German card, fullwidth text and missing numbers remain unchanged',()=>{
 for(const row of [
  {cid:10849,locale:'ja',pid:'3309014',number:'DP15-JP001'},
  {cid:12998,locale:'ja',pid:'3304005',number:'20AP-JP051'},
  {cid:10849,locale:'ko',pid:'999',number:'DP15-JP001'},
  {cid:4476,locale:'de',pid:'23301000',number:'SDY-G023'},
  {cid:4439,locale:'en',pid:'23301000',number:'SDY-G023'},
  {cid:4439,locale:'de',pid:'999',number:'SDY-G023'},
  {cid:4998,locale:'ko',pid:'7111102002',number:'LB01－KR001'},
  {cid:10849,locale:'ko',pid:'78809000',number:'DP15-JP001-extra'},
  {cid:10849,locale:'ko',pid:'78809000',number:null}
 ])assert.equal(correctPrintingNumber(row),row.number);
});
test('writer corrects normal and pending rows without mutating source snapshots or changing their metadata',()=>{
 const snapshot={cid:10849,pages:[{locale:'ko',rows:[{pid:'78809000',number:'DP15-JP001',ciid:1,rarityLabel:'UR'}],pendingRows:[{pid:'78809000',number:'DP15-JP002',status:'awaiting_release',missingFields:['displayCode']}]},
  {locale:'ja',rows:[{pid:'3309014',number:'DP15-JP001'}]}]};
 const original=structuredClone(snapshot),value=corrected(snapshot,[]);
 assert.equal(value.pages[0].rows[0].number,'DP15-KR001');assert.equal(value.pages[0].pendingRows[0].number,'DP15-KR002');
 assert.equal(value.pages[1].rows[0].number,'DP15-JP001');
 value.pages[0].rows[0].number='DP15-JP001';value.pages[0].pendingRows[0].number='DP15-JP002';delete value.files;
 assert.deepEqual(value,original);assert.deepEqual(snapshot,original);
});
test('explicit manual corrections can override canonical numbers',()=>{
 const snapshot={cid:4439,pages:[{locale:'de',rows:[{pid:'23301000',number:'SDY-G023',numberStatus:'known'}]}]};
 for(const number of ['SDY-G022','SDY-G023']){
  const result=corrected(snapshot,[{target:{cid:4439,locale:'de',pid:'23301000',field:'number',number},operation:'set_field',value:'SDY-G099'}]);
  assert.equal(result.pages[0].rows[0].number,'SDY-G099');
 }
});
test('audit condition restricts number corrections to their explicit scope',()=>{
 const sql=uncorrectedNumberCondition('p');assert.ok(sql.includes("p.locale='ko'"));assert.ok(sql.includes('p.cid=4439'));assert.ok(sql.includes("p.number='SDY-G023'"));
 assert.throws(()=>uncorrectedNumberCondition('p;delete'),{message:'INVALID_NUMBER_CORRECTION_ALIAS'});
});
test('manual hide and add rules still match original source numbers after canonical correction',()=>{
 const base={pid:'78809000',locale:'ko',number:'DP15-JP001',numberStatus:'known'};
 const snapshot={cid:10849,pages:[{locale:'ko',rows:[{...base,ciid:1},{...base,ciid:2}]}]};
 const target={cid:10849,pid:base.pid,locale:'ko',number:base.number};
 const value=corrected(snapshot,[{target:{...target,ciid:1},operation:'hide_variant',value:{}},
  {target,operation:'add_variant',value:{ciid:3,rarityLabel:'SE'}}]);
 assert.deepEqual(value.pages[0].rows.map(r=>[r.number,r.ciid]),[['DP15-KR001',2],['DP15-KR001',3]]);
 assert.equal(snapshot.pages[0].rows[0].number,'DP15-JP001');
});
