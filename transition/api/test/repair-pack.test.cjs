'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {repairTarget,runRepair}=require('../crawler/repair-pack.cjs');
const pack={pid:'1010001161000',locale:'ko',name:'어드밴스드 이벤트 팩2022 Vol.1 Ver.2'};
const html=`<meta property="og:url" content="https://www.db.yugioh-card.com/yugiohdb/card_search.action?ope=1&amp;pid=${pack.pid}&amp;request_locale=ko"><div id="broad_title"><h1>어드밴스드 이벤트 팩2022 Vol.2 Ver.1</h1></div><div id="card_list">`+[11,12].map(cid=>`<div class="t_row"><input class="link_value" value="/yugiohdb/card_search.action?ope=2&amp;cid=${cid}"></div>`).join('')+'</div>';
function fixture(){const data=new Map(),calls=[],stored=[];return {id:'repair-test',pack,calls,stored,log:()=>{},guard:async()=>{},
 journal:{read:async k=>structuredClone(data.get(k)||null),write:async(k,v)=>{assert.ok(['state','pack'].includes(k));data.set(k,structuredClone(v));}},
 fetchHtml:async()=>html,collectCard:async(cid,locale)=>{calls.push(cid);return {cid,pages:[{locale,localized:{name:'카드'+cid},rows:[{pid:pack.pid,packName:'잘못된 제목'},{pid:'999',packName:'다른 팩'}]}]};},
 store:async s=>{stored.push(structuredClone(s));return {storedVariants:2,verified:true};},link:async()=>({missing:[],linked:0}),
 finish:async p=>({expected:2,stored:2,missing:[],extra:[]})};}
test('repair only accepts a reviewed pack already passed by the full worker',()=>{
 const full={status:'running',localeIndex:0,packIndex:1},review={...pack,status:'review'};
 assert.deepEqual(repairTarget(full,review,[pack],pack),pack);
 assert.throws(()=>repairTarget({...full,packIndex:0},review,[pack],pack),{message:'REPAIR_PACK_NOT_PASSED'});
 assert.throws(()=>repairTarget({...full,status:'paused'},review,[pack],pack),{message:'REPAIR_SOURCE_RUN_NOT_READY'});
 assert.throws(()=>repairTarget(full,{...review,status:'complete'},[pack],pack),{message:'REPAIR_REQUIRES_REVIEWED_PACK'});
});
test('independent repair preserves catalog name, other pack names and completed-card receipts',async()=>{
 const f=fixture(),state=await runRepair(f);assert.equal(state.status,'complete');assert.equal(state.warnings[0].code,'OFFICIAL_PACK_TITLE_MISMATCH');
 assert.deepEqual(f.calls,[11,12]);assert.ok(f.stored.every(s=>s.pages[0].rows[0].packName===pack.name));assert.ok(f.stored.every(s=>s.pages[0].rows[1].packName==='다른 팩'));
 await runRepair({...f,fetchHtml:()=>assert.fail()});assert.deepEqual(f.calls,[11,12]);
});
test('access denial stops repair without a later request or pack completion',async()=>{
 const f=fixture();const r=await runRepair({...f,collectCard:async()=>{throw Error('OFFICIAL_RATE_OR_ACCESS_DENIED');},finish:()=>assert.fail()});assert.equal(r.status,'paused');assert.equal(r.error,'OFFICIAL_RATE_OR_ACCESS_DENIED');assert.equal(f.stored.length,0);
});
test('wrong PID/locale page cannot cause card reads or database writes',async()=>{
 const f=fixture(),r=await runRepair({...f,fetchHtml:async()=>html.replace('request_locale=ko','request_locale=ja')});assert.equal(r.status,'paused');assert.equal(r.error,'OFFICIAL_PACK_IDENTITY_MISMATCH');assert.equal(f.calls.length,0);assert.equal(f.stored.length,0);
});
test('full-run pause and missing active rows cannot be hidden by repair success',async()=>{
 const f=fixture(),r=await runRepair({...f,guard:async()=>{throw Error('REPAIR_SOURCE_RUN_PAUSED');}});assert.equal(r.error,'REPAIR_SOURCE_RUN_PAUSED');assert.equal(f.calls.length,0);
 const g=fixture(),s=await runRepair({...g,finish:async()=>({missing:[12],extra:[],stored:1})});assert.equal(s.status,'incomplete');
});
