'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {parseCatalog,parsePackPage}=require('../crawler/pack-parser.cjs'),{runPacks,packTargets}=require('../crawler/packs.cjs'),{requestHtml}=require('../crawler/fetch.cjs');
const catalog='<div id="card_list_1">'+[1,2,3].map(pid=>`<div class="main"><p>팩${pid}</p><input class="link_value" value="/yugiohdb/card_search.action?ope=1&amp;pid=${pid}"></div>`).join('')+'</div>';
const page=(pid,cids)=>`<meta property="og:url" content="https://www.db.yugioh-card.com/yugiohdb/card_search.action?ope=1&amp;pid=${pid}&amp;request_locale=ko"><div id="broad_title"><h1>팩${pid}</h1></div><div id="card_list">`+cids.map(cid=>`<div class="t_row"><input class="link_value" value="/yugiohdb/card_search.action?ope=2&amp;cid=${cid}"></div>`).join('')+'</div>';
const targets=packTargets('1_ko:2_ko:3_ko');
function memory(){let state;return {read:async()=>state&&structuredClone(state),save:async s=>{state=structuredClone(s);},snapshot:async()=>{},get value(){return state;}};}
function options(extra={}){const urls=[],calls=[],saved=[],journal=memory();return {id:'packs-test',targets,journal,urls,calls,saved,log:()=>{},fetchHtml:async url=>{urls.push(url);if(url.includes('card_list.action'))return catalog;const pid=Number(new URL(url).searchParams.get('pid'));return page(pid,pid===1?[11,12]:pid===2?[12,13]:[14]);},collectCard:async(cid,{languages})=>{calls.push([cid,languages]);return {cid,pages:[{locale:languages[0],rows:[{pid:'1'},{pid:'999'}]}]};},store:async snapshot=>{saved.push(snapshot);return {cid:snapshot.cid};},finish:async p=>({expected:p.cids.length,stored:p.cids.length,missing:[],extra:[]}),...extra};}
test('catalog identity and first-seen CID order are preserved; invalid or paginated pages fail closed',()=>{
 assert.equal(parseCatalog(catalog,'ko').length,3);
 assert.deepEqual(parsePackPage(page(1,[12,11,12]),{pid:'1',locale:'ko',name:'팩1'}).cids,[12,11]);
 assert.throws(()=>parsePackPage(page(1,[]),{pid:'1',locale:'ko',name:'팩1'}),{message:'OFFICIAL_PACK_EMPTY_REVIEW_REQUIRED'});
 assert.throws(()=>parsePackPage(page(1,[1])+'<a href="?page=2">next</a>',{pid:'1',locale:'ko',name:'팩1'}),{message:'OFFICIAL_PACK_PAGINATION_REVIEW_REQUIRED'});
 assert.throws(()=>parseCatalog('<html>maintenance</html>','ko'),{message:'OFFICIAL_PACK_CATALOG_INCOMPLETE'});
});
test('pack dates come from unambiguous entries in the official release-date list',()=>{
 const row=(date,...pids)=>`<div class="t_row"><div class="time">${date}</div>${pids.map(pid=>
  `<input class="link_value" value="/yugiohdb/card_search.action?ope=1&amp;pid=${pid}">`).join('')}</div>`;
 const releases='<div id="update_list">'+row('2024/02/29',1,1)+row('2024-02-29',1)
  +row('2025/02/29',2)+row('2025/03/01',2)+row('1990/01/01',3)+'</div>';
 assert.deepEqual(parseCatalog(catalog+releases,'ko').map(p=>p.releaseDate),['2024-02-29',null,null]);
 const ambiguous='<div id="update_list">'+row('2025/03/01',1,2)+row('2099/03/01',3)+'</div>';
 assert.deepEqual(parseCatalog(catalog+ambiguous,'ko').map(p=>p.releaseDate),[null,null,'2099-03-01']);
 const conflict='<div id="update_list">'+row('2025/03/01',1)+row('2025/03/02',1)+'</div>';
 assert.equal(parseCatalog(catalog+conflict,'ko')[0].releaseDate,null);
});
test('malformed auxiliary release links do not abort the catalog or hide valid dates',()=>{
 const valid='<input class="link_value" value="/yugiohdb/card_search.action?ope=1&amp;pid=1">';
 const malformed='<input class="link_value" value="https://[broken">';
 const releases='<div id="update_list"><div class="t_row"><div class="time">2024/02/29</div>'+malformed+valid+'</div>'
  +'<div class="t_row"><div class="time">2024/03/01</div>'+malformed+'</div></div>';
 assert.deepEqual(parseCatalog(catalog+releases,'ko').map(({pid,releaseDate})=>[pid,releaseDate]),
  [['1','2024-02-29'],['2',null],['3',null]]);
});
test('PID and locale identify the pack; inconsistent visible title is only a warning and never replaces catalog name',()=>{
 const pack={pid:'1',locale:'ko',name:'어드밴스드 이벤트 팩2022 Vol.1 Ver.2'};
 const html=page(1,[11,12]).replace('팩1','어드밴스드 이벤트 팩2022 Vol.2 Ver.1');
 const result=parsePackPage(html,pack);assert.equal(result.name,pack.name);assert.deepEqual(result.cids,[11,12]);
 assert.equal(result.warnings[0].code,'OFFICIAL_PACK_TITLE_MISMATCH');
 for(const [from,to] of [['pid=1','pid=2'],['request_locale=ko','request_locale=ja'],['ope=1','ope=2'],['https://www.db.yugioh-card.com','https://example.org']]){
  assert.throws(()=>parsePackPage(html.replace(from,to),pack),{message:'OFFICIAL_PACK_IDENTITY_MISMATCH'});
 }
 assert.throws(()=>parsePackPage(html.replace(/<meta[^>]+>/,''),pack),{message:'OFFICIAL_PACK_IDENTITY_MISSING'});
});
test('Japanese ruby readings and visual line breaks do not change the pack title',()=>{
 const jp=page(1,[11]).replace('request_locale=ko','request_locale=ja').replace('팩1','<strong><ruby><rb>V</rb><rt>ブイ</rt></ruby>ジャンプ</strong><br>2019年');
 const r=parsePackPage(jp,{pid:'1',locale:'ja',name:'Vジャンプ 2019年'});assert.deepEqual(r.cids,[11]);assert.equal(r.warnings,undefined);
});
test('pack crawl ignores database presence, deduplicates shared cid-locale and passes full card pages to the writer',async()=>{
 const o=options(),state=await runPacks(o);assert.equal(state.status,'complete');assert.equal(o.urls.length,4);assert.equal(o.calls.length,4);
 assert.deepEqual(o.calls.map(c=>c[0]),[11,12,13,14]);assert.ok(o.calls.every(c=>c[1].length===1&&c[1][0]==='ko'));
 assert.ok(o.saved.every(s=>s.pages[0].rows.some(r=>r.pid==='999')));
 const count=o.calls.length;assert.equal((await runPacks(o)).status,'complete');assert.equal(o.calls.length,count);assert.equal(o.urls.length,4);
});
test('failed cards keep packs incomplete; explicit resume retries only failed work',async()=>{
 let failed=true;const o=options();const real=o.collectCard;o.collectCard=async(cid,opts)=>{if(cid===12&&failed)throw Error('CARD_ERROR');return real(cid,opts);};
 let state=await runPacks(o);assert.equal(state.status,'incomplete');assert.equal(state.packs['1_ko'].status,'incomplete');assert.equal(state.packs['2_ko'].status,'incomplete');assert.equal(state.packs['3_ko'].status,'complete');
 failed=false;state=await runPacks({...o,retryFailed:true});assert.equal(state.status,'complete');assert.equal(o.calls.filter(c=>c[0]===12).length,1);assert.equal(state.packs['1_ko'].failed,undefined);
});
test('missing active printings cannot be hidden by successful card fetches',async()=>{
 const state=await runPacks(options({finish:async p=>({expected:p.cids.length,stored:0,missing:p.cids,extra:[]})}));assert.equal(state.status,'incomplete');assert.ok(Object.values(state.packs).every(p=>p.status==='incomplete'));
});
test('403/429 pauses all packs without requesting another card or falsely finishing',async()=>{
 const o=options({collectCard:async()=>{throw Error('OFFICIAL_RATE_OR_ACCESS_DENIED');},finish:()=>assert.fail()});const state=await runPacks(o);assert.equal(state.status,'paused');assert.equal(Object.keys(state.cards).length,1);
});
test('metadata-only HTTP helper rejects image endpoints before any network request',async()=>{
 await assert.rejects(requestHtml('https://www.db.yugioh-card.com/yugiohdb/get_image.action?cid=1',{limiter:{wait:()=>assert.fail()},fetchPage:()=>assert.fail()}),{message:'OFFICIAL_METADATA_URL_REQUIRED'});
});
test('pack batches keep pending release fields and do not mark other packs incomplete',async()=>{
 const o=options({store:async s=>({pendingReleases:s.cid===12?[{cid:12,locale:'ko',pid:'1',recheckOn:'2099-01-01',rarityLabel:null}]:[]})});
 const state=await runPacks(o);assert.equal(state.status,'complete_with_pending');assert.equal(state.packs['1_ko'].status,'pending_release');assert.equal(state.packs['2_ko'].status,'complete');
 assert.deepEqual(state.packs['1_ko'].result.pending,[12]);assert.equal(state.cards['12_ko'].result.pendingReleases[0].rarityLabel,null);
});
