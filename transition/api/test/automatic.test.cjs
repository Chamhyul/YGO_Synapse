'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {runAutomatic,planTargets,selectedLocales}=require('../crawler/automatic.cjs');
const {parsePackPage,publicationStatus}=require('../crawler/pack-parser.cjs');
const catalog=entries=>'<div id="card_list_1">'+entries.map(p=>`<div class="main"><p>${p.name||'Pack'+p.pid}</p><input class="link_value" value="/yugiohdb/card_search.action?ope=1&amp;pid=${p.pid}"></div>`).join('')+'</div>';
const packPage=(pid,locale,cids,preview=false)=>`<meta property="og:url" content="https://www.db.yugioh-card.com/yugiohdb/card_search.action?ope=1&amp;pid=${pid}&amp;request_locale=${locale}"><div id="broad_title"><h1>Pack${pid}${preview?' (Vista previa de las cartas seleccionadas. Fecha de lanzamiento de la Lista de Cartas: 12/11/2026)':''}</h1></div><div id="card_list">${cids.map(cid=>`<div class="t_row"><input class="link_value" value="/yugiohdb/card_search.action?ope=2&amp;cid=${cid}"></div>`).join('')}</div>`;
function fixture(extra={}){
 const data=new Map(),calls=[],stored=[],finished=[],partials=[];let preview=false;
 const journal={async read(k){return data.has(k)?structuredClone(data.get(k)):null;},async write(k,v){data.set(k,structuredClone(v));}};
 const o={mode:'quick',id:'scheduled-test',journal,now:()=>Date.parse('2026-11-05T03:00:00Z'),log:()=>{},
  loadKnown:async()=>[{pid:'2',locale:'ko',name:'Pack2',reported_card_count:1}],
  fetchHtml:async url=>{calls.push(url);const u=new URL(url),locale=u.searchParams.get('request_locale');return u.pathname.endsWith('card_list.action')?catalog(locale==='ko'?[{pid:'1'},{pid:'2'}]:[{pid:'2'}]):packPage(u.searchParams.get('pid'),locale,[11,12],preview);},
  collectCard:async(cid,locale)=>({cid,pages:[{locale,rows:[{pid:'1'},{pid:'other'}]}]}),
  store:async s=>{stored.push(s);return {pendingReleases:[]};},finish:async p=>{finished.push(p);return {missing:[],extra:[]};},partial:async p=>partials.push(p),...extra};
 // 다른 언어의 기수집 팩도 완료로 알려 전수 수집으로 확대하지 않는다.
 const known=o.loadKnown;o.loadKnown=async()=>[...await known(),...['ja','en','ae','cn','de','fr','it','es','pt'].map(locale=>({pid:'2',locale,name:'Pack2',reported_card_count:1}))];
 return {o,data,calls,stored,finished,partials,setPreview:v=>preview=v};
}
test('full and quick modes preserve the approved language schedules',()=>{
 assert.deepEqual(selectedLocales('quick'),['ko','ja','en']);assert.equal(selectedLocales('full').length,10);assert.throws(()=>selectedLocales('all'),/INVALID_AUTOMATIC_MODE/);
});
test('공식 목록의 발매 예정 팩 3개는 대기하고 발매 당일 다시 읽는다',async()=>{
 const f=fixture({languages:['ja'],loadKnown:async()=>[],collectCard:async(cid,locale)=>({cid,pages:[{locale,rows:[{pid:String(cid)}]}]})});
 const ids=['3','4','5','6'];
 const list=catalog(ids.map(pid=>({pid})))+'<div id="update_list">'+ids.slice(0,3).map(pid=>
  '<div class="t_row"><span class="time">2026/11/06</span><input class="link_value" value="/yugiohdb/card_search.action?ope=1&amp;pid='+pid+'&amp;request_locale=ja"></div>').join('')+'</div>';
 let released=false;
 f.o.fetchHtml=async url=>{
  const pid=new URL(url).searchParams.get('pid');
  if(!pid)return list;
  if(released||pid==='6')return packPage(pid,'ja',[Number(pid)]);
  const empty=packPage(pid,'ja',[]);
  if(pid==='3')return empty.split('<div')[0]+'<meta name="title" content="none | Cards">';
  if(pid==='4')return empty.split('<div id="card_list"')[0];
  return empty;
 };
 const result=await runAutomatic(f.o);
 assert.deepEqual([result.status,result.pending,result.stored,result.complete],['complete',3,1,1]);
 for(const pid of ids.slice(0,3)){
  const p=f.data.get('state').packs['ja/'+pid];
  assert.equal(p.status,'pending_release');assert.equal(p.recheckOn,'2026-11-06');
 }
 released=true;
 const retry=await runAutomatic({...f.o,now:()=>Date.parse('2026-11-05T15:00:00Z')});
 assert.equal(retry.pending,0);assert.equal(retry.complete,4);
});
test('미래 발매일도 점검 페이지, 잘못된 PID 및 발매 후 오류의 보호 중지를 해제하지 않는다',async()=>{
 const pack={pid:'3',locale:'ja',name:'Pack3',releaseDate:'2026-11-06'};
 const missing=packPage('3','ja',[]).split('<div')[0]+'<title>none | Cards</title>';
 const opt={allowPartial:true,asOf:'2026-11-05'};
 for(const html of [missing.replace('pid=3','pid=4'),missing.replace('locale=ja','locale=ko'),missing.replace('none','Maintenance')])
  assert.throws(()=>parsePackPage(html,pack,opt),/INCOMPLETE/);
 assert.throws(()=>parsePackPage(missing,pack,{...opt,asOf:pack.releaseDate}),/INCOMPLETE/);
 assert.throws(()=>parsePackPage(missing,{...pack,releaseDate:null},opt),/INCOMPLETE/);
 assert.equal(parsePackPage(packPage('3','ja',[8]),pack,opt).publication.announcedDate,pack.releaseDate);
 const f=fixture({languages:['ja'],fetchHtml:async url=>url.includes('card_list.action')?
  catalog(['3','4','5'].map(pid=>({pid})))+'<div id="update_list">'+['3','4','5'].map(pid=>
   '<div class="t_row"><span class="time">2026/11/06</span><input class="link_value" value="/yugiohdb/card_search.action?ope=1&amp;pid='+pid+'"></div>').join('')+'</div>':'<h1>Maintenance</h1>'});
 const result=await runAutomatic(f.o);
 assert.equal(result.status,'paused');assert.equal(result.reason,'REPEATED_AUTOMATIC_PACK_ERRORS');
});
test('수동으로 지정한 언어만 수집하며 잘못된 언어는 요청 전에 거부한다',async()=>{
 const f=fixture({languages:['ko']});await runAutomatic(f.o);
 assert.ok(f.calls.length>0);assert.ok(f.calls.every(url=>new URL(url).searchParams.get('request_locale')==='ko'));
 for(const languages of [[],['ko','ko'],['unknown']])await assert.rejects(runAutomatic({...f.o,languages}),/INVALID_AUTOMATIC_LOCALES/);
});
test('new packs, incomplete SQL packs and managed preview packs are selected while verified packs are skipped',()=>{
 const known=[{pid:'1',locale:'ko',name:'done',reported_card_count:2},{pid:'3',locale:'es',name:'MAMS',reported_card_count:null}];
 const managed={'ko/1':{pid:'1',locale:'ko',name:'done',status:'pending_release'},'pt/4':{pid:'4',locale:'pt',name:'pending',status:'pending_release'}};
 const p=planTargets({ko:[{pid:'1',locale:'ko'},{pid:'2',locale:'ko'}],es:[]},known,managed,['ko','es']);
 assert.deepEqual(p.map(x=>x.locale+'/'+x.pid),['ko/1','ko/2','es/3']);
 assert.equal(planTargets({ko:[{pid:'1',locale:'ko'}]},known,{},['ko']).length,0);
 assert.equal(planTargets({ko:[{pid:'1',locale:'ko'}]},[{...known[0],observed_card_count:3,positioned_count:2}],{},['ko']).length,1);
});
test('scheduled catalog dates refresh packs whose cards do not need another crawl',async()=>{
 const f=fixture({languages:['ko']}),get=f.o.fetchHtml;
 f.o.fetchHtml=async url=>await get(url)+(url.includes('card_list.action')?
  '<div id="update_list"><div class="t_row"><div class="time">2026/10/31</div><input class="link_value" value="/yugiohdb/card_search.action?ope=1&amp;pid=2"></div></div>':'');
 const dateWrites=[];
 const result=await runAutomatic({...f.o,recordReleaseDates:async packs=>dateWrites.push(...packs.filter(p=>p.releaseDate))});
 assert.deepEqual(dateWrites,[{pid:'2',locale:'ko',name:'Pack2',releaseDate:'2026-10-31'}]);
 assert.equal(result.targets,1);
 assert.ok(f.calls.every(url=>!url.includes('pid=2')));
});
test('Spanish and Portuguese selected-card preview dates remain partial even after the announced day',()=>{
 for(const [locale,text]of[['es','Vista previa de las cartas seleccionadas. Fecha de lanzamiento de la Lista de Cartas: 12/11/2026'],['pt','Amostra previa dos cards selecionados. Data de lançamento da Lista de Cards: 12/11/2026']]){
  assert.deepEqual(publicationStatus(text,locale),{preview:true,announcedDate:'2026-11-12'});
  const p={pid:'1',locale,name:'Pack1'},html=packPage('1',locale,[11],true);assert.throws(()=>parsePackPage(html,p),/OFFICIAL_PACK_PREVIEW_REVIEW_REQUIRED/);
  assert.equal(parsePackPage(html,p,{allowPartial:true}).publication.preview,true);
 }
 assert.equal(publicationStatus('Release 11/12/2026','en').announcedDate,'2026-11-12');
 assert.equal(publicationStatus('発売日 2026年11月12日','ja').announcedDate,'2026-11-12');
 assert.equal(publicationStatus('12/32/2026','en').announcedDate,null);
});
test('discovery writes full card locale pages once per run and never reprocesses SQL-complete packs',async()=>{
 const f=fixture();const r=await runAutomatic(f.o);assert.equal(r.status,'complete');assert.equal(r.stored,2);assert.equal(f.finished.length,1);assert.ok(f.stored.every(s=>s.pages[0].rows.some(r=>r.pid==='other')));
 assert.equal(f.data.get('state').packs['ko/1'].status,'complete');
 const count=f.stored.length;await runAutomatic({...f.o,loadKnown:async()=>[{pid:'1',locale:'ko',reported_card_count:2},...await f.o.loadKnown()]});assert.equal(f.stored.length,count);
});
test('future preview is stored as observed data, rechecked before release and finalized only after full publication',async()=>{
 const f=fixture();f.setPreview(true);await runAutomatic(f.o);assert.equal(f.partials.length,1);assert.equal(f.finished.length,0);assert.equal(f.data.get('state').packs['ko/1'].status,'pending_release');
 await runAutomatic({...f.o,id:'scheduled-next'});assert.equal(f.stored.length,4);assert.equal(f.partials.length,2);
 f.setPreview(false);await runAutomatic({...f.o,id:'scheduled-published'});assert.equal(f.finished.length,1);assert.equal(f.data.get('state').packs['ko/1'].status,'complete');
});
test('missing future variant fields remain pending even without a preview header and mature after recheck',async()=>{
 let pending=true;const f=fixture({store:async s=>({pendingReleases:pending?[{cid:s.cid,locale:'ko',pid:'1',recheckOn:'2026-11-12',missingFields:['rarityLabel']}]:[]})});
 await runAutomatic(f.o);assert.equal(f.data.get('state').packs['ko/1'].pendingRows,2);assert.equal(f.finished.length,0);
 pending=false;await runAutomatic({...f.o,id:'resolved-next'});assert.equal(f.finished.length,1);
});
test('empty future packs stay pending; empty released packs remain review and are never finalized',async()=>{
 for(const preview of[true,false]){const f=fixture();const real=f.o.fetchHtml;f.o.fetchHtml=async url=>url.includes('card_list.action')?real(url):packPage('1',new URL(url).searchParams.get('request_locale'),[],preview);await runAutomatic(f.o);assert.equal(f.finished.length,0);assert.equal(f.stored.length,0);assert.equal(f.data.get('state').packs['ko/1'].status,preview?'pending_release':'review');}
});
test('request budget yields and resumes committed CID progress without another write',async()=>{
 let calls=0,fail=true;const f=fixture();f.o.collectCard=async(cid,locale)=>{calls++;if(cid===12&&fail)throw Error('CRAWL_REQUEST_LIMIT');return {cid,pages:[{locale,rows:[{pid:'1'}]}]};};
 assert.equal((await runAutomatic(f.o)).status,'yielded');assert.equal(f.data.get('state').packs['ko/1'].status,'collecting');
 fail=false;await runAutomatic({...f.o,id:'resume-next'});assert.equal(f.stored.length,2);assert.equal(calls,3);assert.equal(f.finished.length,1);
});
test('403 and 429 persist a pause and scheduled retries stay silent until an explicit resume control',async()=>{
 const f=fixture({collectCard:async()=>{throw Error('OFFICIAL_RATE_OR_ACCESS_DENIED');}});const r=await runAutomatic(f.o);assert.equal(r.status,'paused');const count=f.calls.length;
 assert.equal((await runAutomatic({...f.o,id:'later'})).status,'paused');assert.equal(f.calls.length,count);
 f.data.set('control',{resumeId:'operator-1'});await runAutomatic({...f.o,collectCard:async(cid,locale)=>({cid,pages:[{locale,rows:[{pid:'1'}]}]})});assert.equal(f.data.get('state').status,'idle');
});
test('plan-only mode cannot write checkpoints or cards and exposes incomplete targets',async()=>{
 const f=fixture({planOnly:true,store:()=>assert.fail(),finish:()=>assert.fail(),partial:()=>assert.fail(),recordReleaseDates:()=>assert.fail()});f.o.journal.write=()=>assert.fail();assert.equal((await runAutomatic(f.o)).status,'planned');assert.equal(f.data.size,0);
 const bad=fixture({planOnly:true,fetchHtml:async()=>{throw Error('OFFICIAL_HTTP_503');}});bad.o.journal.write=()=>assert.fail();await assert.rejects(runAutomatic(bad.o),/OFFICIAL_HTTP_503/);
});
test('stop control and malformed source pages do not produce false completion',async()=>{
 const f=fixture();f.data.set('control',{stop:true});assert.equal((await runAutomatic(f.o)).status,'stopped');assert.equal(f.calls.length,0);
 const b=fixture({fetchHtml:async()=>'<html>maintenance</html>'});assert.equal((await runAutomatic(b.o)).status,'paused');assert.equal(b.finished.length,0);
});
test('temporary network and server failures preserve progress for the next scheduled run',async()=>{
 const f=fixture({fetchHtml:async()=>{throw Error('OFFICIAL_HTTP_503');}});assert.equal((await runAutomatic(f.o)).status,'deferred');assert.equal(f.data.get('state').status,'idle');
 const real=fixture().o.fetchHtml;assert.equal((await runAutomatic({...f.o,fetchHtml:real,id:'next-after-network'})).status,'complete');
});
test('fully described upcoming packs are rechecked until the announced date',async()=>{
 const f=fixture(),real=f.o.fetchHtml;f.o.fetchHtml=async url=>(await real(url)).replace('Pack1</h1>','Pack1 (2026-11-12)</h1>');
 await runAutomatic(f.o);assert.equal(f.partials.length,1);assert.equal(f.finished.length,0);
 assert.equal(f.data.get('state').packs['ko/1'].reason,'OFFICIAL_RELEASE_UPCOMING');
 await runAutomatic({...f.o,id:'release-day',now:()=>Date.parse('2026-11-12T03:00:00Z')});assert.equal(f.finished.length,1);
});
test('unpublished card details are watched without inventing SQL card data or blocking other preview cards',async()=>{
 let ready=false;const f=fixture({collectCard:async(cid,locale)=>{if(cid===12&&!ready)throw Error('OFFICIAL_CARD_CLASSIFICATION_MISSING');return {cid,pages:[{locale,rows:[{pid:'1'}]}]};}});f.setPreview(true);
 await runAutomatic(f.o);assert.equal(f.stored.length,1);assert.equal(f.finished.length,0);assert.equal(f.data.get('state').packs['ko/1'].cards[12].status,'awaiting_publication');assert.equal(f.data.get('state').packs['ko/1'].pendingCards,1);
 ready=true;f.setPreview(false);await runAutomatic({...f.o,id:'details-published'});assert.equal(f.finished.length,1);
});
test('automatic runtime retains exact official not-listed details without declaring a pack complete or accepting malformed pages',async()=>{
 const {createAutomaticCollector}=require('../crawler/automatic-run.cjs');
 const collector=createAutomaticCollector({limiter:{wait:async()=>{}},fetchPage:async url=>{
  const u=new URL(url);return {ok:true,status:200,text:async()=>`<meta name="title" content="none | Card Details"><meta property="og:url" content="${u.href.replaceAll('&','&amp;')}">`};
 }});
 const preview=fixture({collectCard:collector});preview.setPreview(true);
 const result=await runAutomatic(preview.o);
 assert.equal(result.status,'complete');assert.equal(preview.stored.length,0);assert.equal(preview.finished.length,0);
 assert.equal(preview.partials.length,1);assert.equal(preview.data.get('state').packs['ko/1'].pendingCards,2);
 const unmarked=fixture({collectCard:collector});
 assert.equal((await runAutomatic(unmarked.o)).status,'complete');
 assert.equal(unmarked.finished.length,0);assert.equal(unmarked.stored.length,0);
 assert.equal(unmarked.data.get('state').packs['ko/1'].reason,'OFFICIAL_CARD_DETAILS_UNAVAILABLE');
 let attempts=0;const malformed=fixture({collectCard:async()=>{attempts++;throw Error('OFFICIAL_CARD_PAGE_INCOMPLETE');}});
 malformed.o.fetchHtml=async url=>url.includes('card_list.action')?catalog([{pid:'1'}]):packPage('1',new URL(url).searchParams.get('request_locale'),[11,12,13]);
 assert.equal((await runAutomatic(malformed.o)).reason,'REPEATED_AUTOMATIC_CARD_ERRORS');
 assert.equal(attempts,3);assert.equal(malformed.finished.length,0);assert.equal(malformed.partials.length,0);
});
test('bounded runs rotate pending packs so early-language previews do not starve later targets',async()=>{
 let elapsed=0;const visited=[],f=fixture({now:()=>Date.parse('2026-11-05T03:00:00Z')+elapsed,workMs:50,partial:async p=>{visited.push(p.pid);elapsed=100;}});
 f.o.fetchHtml=async url=>{const u=new URL(url),locale=u.searchParams.get('request_locale');return u.pathname.endsWith('card_list.action')?catalog(locale==='ko'?[{pid:'1'},{pid:'3'},{pid:'4'}]:[{pid:'2'}]):packPage(u.searchParams.get('pid'),locale,[11],true);};
 f.o.collectCard=async(cid,locale)=>({cid,pages:[{locale,rows:[{pid:'1'},{pid:'3'},{pid:'4'}]}]});
 await runAutomatic(f.o);elapsed=0;await runAutomatic({...f.o,id:'rotation-next'});assert.deepEqual(visited,['1','3']);
});
