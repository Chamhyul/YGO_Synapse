'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {runFull,receiptCounts}=require('../crawler/full.cjs'),{locales}=require('../crawler/parser.cjs');
function fixture(){const data=new Map(),bodies=new Map(),calls=[],writes=[],finished=[],linked=[];
 for(const locale of locales){const packs=locale==='ko'?[{pid:'1',locale,name:'팩1'},{pid:'2',locale,name:'팩2'}]:[];data.set('catalogs/'+locale,packs);}
 const state={version:1,id:'full-test',phase:'packs',status:'running',localeIndex:0,packIndex:0,catalogCounts:Object.fromEntries(locales.map(l=>[l,l==='ko'?2:0])),releaseDateCounts:Object.fromEntries(locales.map(l=>[l,0])),counts:{}};data.set('state',state);
 for(const [pid,cids]of [['1',[11,12]],['2',[12,13]]])data.set('packs/ko/'+pid,{pid,locale:'ko',name:'팩'+pid,cids});
 return {data,calls,writes,finished,linked,id:'full-test',log:()=>{},journal:{read:async k=>structuredClone(data.get(k)||null),write:async(k,v)=>{data.set(k,structuredClone(v));if(k.includes('.ok')||k.includes('.error'))writes.push(k);}},
  fetchHtml:()=>assert.fail('must use immutable discovered pack snapshots'),collectCard:async(cid,locale)=>{calls.push(cid);return {cid,pages:[{locale,localized:{name:'카드'+cid}}]};},store:async s=>({sourceRows:2,officialSources:1,verified:true}),link:async cid=>{linked.push(cid);return {missing:[],linked:1};},finish:async p=>{finished.push(p.pid);return {missing:[],extra:[],expected:p.cids.length,stored:p.cids.length};},
  loadReceipts:async locale=>receiptCounts([...data.entries()].filter(([k])=>k.startsWith('cards/'+locale+'/')).map(([k,v])=>({name:k+'.json',metadata:{metadata:{rows:String(v.rows||0),missing:String(v.missing?.length||0),pendingRows:String(v.pendingReleases?.length||0),pendingPids:JSON.stringify([...new Set((v.pendingReleases||[]).map(r=>r.pid))])}}})))
 };}
test('full run reuses cid-locale receipts across packs and includes all locales without the pilot caps',async()=>{
 const f=fixture(),result=await runFull(f);assert.equal(result.status,'complete');assert.deepEqual(f.calls,[11,12,13]);assert.deepEqual(f.finished,['1','2']);assert.equal(result.counts.ko.cards,3);assert.equal(result.counts.ko.packs,2);
 await runFull(f);assert.equal(f.calls.length,3);
});
function datedCatalog(date,pids=['1','2']){
 const input=pid=>'<input class="link_value" value="/yugiohdb/card_search.action?ope=1&amp;pid='+pid+'">';
 return '<div id="card_list_1">'+pids.map(pid=>'<div class="main"><p>팩'+pid+'</p>'+input(pid)+'</div>').join('')+'</div>'
  +'<div id="update_list"><div class="t_row"><div class="time">'+date+'</div>'+input('1')+'</div></div>';
}
test('full run reuses the official catalog it fetched in the same execution for release dates',async()=>{
 const f=fixture(),state=f.data.get('state'),requests=[],dated=[];
 delete state.catalogCounts.ko;delete state.releaseDateCounts.ko;f.data.delete('catalogs/ko');
 const done=await runFull({...f,fetchHtml:async url=>{requests.push(url);return datedCatalog('2026/12/11');},
  recordReleaseDates:async packs=>dated.push(...packs.filter(pack=>pack.releaseDate))});
 assert.equal(done.status,'complete');
 assert.deepEqual(requests,['https://www.db.yugioh-card.com/yugiohdb/card_list.action?request_locale=ko']);
 assert.deepEqual(dated,[{pid:'1',locale:'ko',name:'팩1',releaseDate:'2026-12-11'}]);
 assert.equal(done.releaseDateCounts.ko,1);
 assert.deepEqual(f.finished,['1','2']);
});
test('resuming fetches current dates for unfinished locales without replacing the pack checkpoint',async()=>{
 const f=fixture(),state=f.data.get('state'),requests=[],dated=[];
 delete state.releaseDateCounts.ko;
 const original=f.data.get('catalogs/ko');original[0].releaseDate='2026-12-01';
 const done=await runFull({...f,fetchHtml:async url=>{requests.push(url);return datedCatalog('2026/12/11',['1','3']);},
  recordReleaseDates:async packs=>dated.push(...packs.filter(pack=>pack.releaseDate))});
 assert.equal(done.status,'complete');
 assert.deepEqual(requests,['https://www.db.yugioh-card.com/yugiohdb/card_list.action?request_locale=ko']);
 assert.deepEqual(dated,[{pid:'1',locale:'ko',name:'팩1',releaseDate:'2026-12-11'}]);
 assert.deepEqual(f.data.get('catalogs/ko'),original);
 assert.deepEqual(f.finished,['1','2']);
 assert.equal(done.releaseDateCounts.ko,1);
});
test('time-bounded handoff resumes a partial large pack without dropping cards or refetching completed work',async()=>{
 const f=fixture();let tick=0;const result=await runFull({...f,now:()=>tick,workMs:50,collectCard:async(cid,locale)=>{f.calls.push(cid);tick+=60;return {cid,pages:[{locale,localized:{name:'카드'}}]};}});
 assert.equal(result.status,'running');assert.equal(result.packIndex,0);const again=await runFull(f);assert.equal(again.status,'complete');assert.deepEqual(f.calls,[11,12,13]);
});
test('access denial pauses the whole run and every following sequential task stays quiet',async()=>{
 const f=fixture(),r=await runFull({...f,collectCard:async()=>{throw Error('OFFICIAL_RATE_OR_ACCESS_DENIED');}});assert.equal(r.status,'paused');assert.equal(r.reason,'OFFICIAL_RATE_OR_ACCESS_DENIED');assert.equal(f.writes.length,0);
 await runFull({...f,collectCard:()=>assert.fail()});
});
test('individual malformed card is reported once and all affected packs stay incomplete',async()=>{
 const f=fixture(),real=f.collectCard;f.collectCard=async(cid,locale)=>{if(cid===12){f.calls.push(cid);throw Error('OFFICIAL_VARIANT_INCOMPLETE');}return real(cid,locale);};const r=await runFull(f);
 assert.equal(r.status,'complete_with_issues');assert.equal(r.counts.ko.cardErrors,1);assert.equal(r.counts.ko.packIssues,2);assert.equal(f.calls.filter(x=>x===12).length,1);
});
test('request budget yields work rather than classifying the next card as bad',async()=>{
 const f=fixture(),r=await runFull({...f,collectCard:async()=>{throw Error('CRAWL_REQUEST_LIMIT');}});assert.equal(r.status,'running');assert.equal(f.writes.length,0);assert.equal(r.packIndex,0);
});
function recoveryFixture(){const f=fixture(),state=f.data.get('state');state.packIndex=2;state.counts.ko={packs:2,packIssues:2};
 state.recovery={id:'jp-recheck-test',locale:'ko',pids:['1','2'],index:0,total:2,resolved:0,remainingIssues:0};
 for(const pid of ['1','2']){f.data.set('pack-results/ko/'+pid,{pid,status:'review',code:'OFFICIAL_PACK_PAGE_INCOMPLETE'});f.data.set('rechecked-packs/jp-recheck-test/ko/'+pid,f.data.get('packs/ko/'+pid));}
 f.data.set('cards/ko/11.ok',{rows:2,missing:[]});return f;
}
test('review recheck preserves original results, deduplicates committed cards and reduces unresolved issues once',async()=>{
 const f=recoveryFixture(),r=await runFull(f);assert.equal(r.status,'complete');assert.equal(r.recovery.resolved,2);assert.equal(r.recovery.index,2);assert.equal(r.counts.ko.packIssues,0);assert.equal(r.counts.ko.packs,2);
 assert.deepEqual(f.calls,[12,13]);assert.equal(f.data.get('pack-results/ko/1').status,'review');assert.equal(f.data.get('pack-rechecks/jp-recheck-test/ko/1').status,'complete');
 await runFull(f);assert.deepEqual(f.calls,[12,13]);
});
test('recheck time handoff preserves progress and does not double-decrement the old issue count',async()=>{
 const f=recoveryFixture();let tick=0;const real=f.collectCard;
 const first=await runFull({...f,now:()=>tick,workMs:50,collectCard:async(...args)=>{const v=await real(...args);tick+=60;return v;}});
 assert.equal(first.recovery.index,1);assert.equal(first.counts.ko.packIssues,1);
 const done=await runFull(f);assert.equal(done.recovery.resolved,2);assert.equal(done.counts.ko.packIssues,0);assert.deepEqual(f.calls,[12,13]);
});
test('five consecutive pack parse failures pause rather than skipping hundreds of packs',async()=>{
 const f=fixture(),packs=Array.from({length:8},(_,i)=>({pid:String(i+1),locale:'ko',name:'팩'+i}));
 f.data.set('catalogs/ko',packs);f.data.get('state').catalogCounts.ko=8;
 for(const p of packs)f.data.delete('packs/ko/'+p.pid);
 let requested=0;const r=await runFull({...f,fetchHtml:async()=>{requested++;throw Error('OFFICIAL_PACK_PAGE_INCOMPLETE');}});
 assert.equal(r.status,'paused');assert.equal(r.reason,'REPEATED_PACK_PARSING_ERRORS');assert.equal(requested,5);assert.equal(r.packIndex,5);
});
test('checkpoint failure is reported with storage details and never becomes a bad-card receipt',async()=>{
 const f=fixture(),write=f.journal.write;
 f.journal.write=async(k,v,o)=>{if(k.endsWith('.ok')){const e=Error('CHECKPOINT_WRITE_FAILED');e.details={operation:'WRITE',key:k,sourceCode:'429'};throw e;}return write(k,v,o);};
 const r=await runFull(f);assert.equal(r.status,'paused');assert.equal(r.reason,'CHECKPOINT_WRITE_FAILED');assert.equal(r.error.sourceCode,'429');assert.equal(f.data.has('cards/ko/11.error'),false);
});
test('partial success is checkpointed as pending only for its pack and survives a time handoff',async()=>{
 const f=fixture();let tick=0;
 const store=async s=>({sourceRows:1,officialSources:1,verified:true,pendingReleases:s.cid===12?[{cid:12,locale:'ko',pid:'1',releaseDate:'2099-01-01',recheckOn:'2099-01-01',missingFields:['rarityLabel']}]:[]});
 const first=await runFull({...f,store,now:()=>tick,workMs:50,collectCard:async(cid,locale)=>{const s=await f.collectCard(cid,locale);tick+=30;return s;}});
 assert.equal(first.status,'running');assert.equal(first.counts.ko.pendingCards,1);
 const done=await runFull({...f,store});assert.equal(done.status,'complete_with_pending');assert.equal(done.counts.ko.cardErrors,0);assert.equal(done.counts.ko.packIssues,0);assert.equal(done.counts.ko.pendingPacks,1);assert.equal(done.counts.ko.pendingCards,1);
 assert.equal(f.data.get('pack-results/ko/1').status,'pending_release');assert.equal(f.data.get('pack-results/ko/2').status,'complete');assert.equal(f.data.get('cards/ko/12.ok').pendingReleases[0].recheckOn,'2099-01-01');
 assert.equal(f.calls.filter(cid=>cid===12).length,1);await runFull({...f,collectCard:()=>assert.fail()});
});
test('six pending packs are not repeated parsing failures',async()=>{
 const f=fixture(),packs=Array.from({length:6},(_,i)=>({pid:String(i+1),locale:'ko',name:'미발매'}));
 f.data.set('catalogs/ko',packs);f.data.get('state').catalogCounts.ko=6;
 for(const p of packs)f.data.set('packs/ko/'+p.pid,{...p,cids:[11]});
 const done=await runFull({...f,store:async()=>({sourceRows:0,officialSources:1,verified:true,pendingReleases:packs.map(p=>({...p,cid:11,recheckOn:'2099-01-01'}))})});
 assert.equal(done.status,'complete_with_pending');assert.equal(done.counts.ko.pendingPacks,6);assert.equal(done.counts.ko.packIssues,0);assert.equal(done.packFailureStreak,0);
});
test('recovery separates pending release packs from both resolved and failed reviews',async()=>{
 const f=recoveryFixture();
 const done=await runFull({...f,store:async s=>({sourceRows:1,officialSources:1,verified:true,pendingReleases:s.cid===12?[{cid:12,locale:'ko',pid:'1',recheckOn:'2099-01-01'}]:[]})});
 assert.equal(done.status,'complete_with_pending');assert.equal(done.recovery.resolved,1);assert.equal(done.recovery.pendingPacks,1);assert.equal(done.recovery.remainingIssues,0);assert.equal(done.counts.ko.packIssues,0);
});
