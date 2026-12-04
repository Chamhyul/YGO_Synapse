'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {parseCard,isNotListed}=require('../crawler/parser.cjs'),{corrected}=require('../crawler/writer.cjs');
const row=(pid,number,ciid,label,code)=>`<div class="t_row"><div class="card_img"><img id="update_list_card_image_${ciid}"></div><div class="contents"><div class="card_number">${number}</div><div class="pack_name">실제 팩</div><input class="link_value" value="/yugiohdb/card_search.action?ope=1&pid=${pid}"></div><div class="icon rarity"><div class="lr_icon rid_4"><p>${code}</p><span>${label}</span></div></div></div>`;
const html=`<div class="cardname"><h1>검증 카드</h1></div><div id="thumbnail"><img id="thumbnail_card_image_1"><img id="thumbnail_card_image_3"></div><div class="CardText"><div class="frame imgset"><div class="item_box"><span class="item_box_title"><img alt="빛"></span><span class="item_box_value">빛</span></div><div class="item_box"><span class="item_box_value">레벨 8</span></div></div><p class="species"><span>드래곤족</span><span>일반</span></p></div><div id="update_list"><div class="t_body">${row('11','A-001',1,'시크릿 레어','SE')}${row('11','A-001',3,'울트라 레어','UR')}${row('22','',1,'울트라 레어','UR')}</div></div><script>$('#card_image_1').attr('src', '/yugiohdb/get_image.action?cid=4007&ciid=1');$('#card_image_3').attr('src', '/yugiohdb/get_image.action?cid=4007&ciid=3');</script>`;
test('new official page keeps printing, rarity and artwork as exact tuples',()=>{
 const p=parseCard(html,4007,'ko');assert.equal(p.rows.length,3);
 assert.deepEqual(p.rows.map(r=>[r.pid,r.number,r.ciid,r.displayCode]),[['11','A-001',1,'SE'],['11','A-001',3,'UR'],['22',null,1,'UR']]);
 assert.equal(p.rows[2].numberStatus,'not_assigned');assert.equal(p.localized.name,'검증 카드');
});
test('incomplete official pages fail without empty overwrites',()=>{
 assert.throws(()=>parseCard(html.replace('update_list_card_image_3','update_list_card_image_99'),4007,'ko'),{message:'OFFICIAL_ARTWORK_REFERENCE_MISSING'});
 assert.throws(()=>parseCard('<div>maintenance</div>',4007,'ko'),{message:'OFFICIAL_CARD_PAGE_INCOMPLETE'});
});
test('manual corrections stay over fresh crawl data',()=>{
 const page=parseCard(html,4007,'ko'),snapshot={cid:4007,pages:[page],images:[]};
 const result=corrected(snapshot,[{target:{cid:4007,field:'atk'},operation:'set_field',value:2999},{target:{cid:4007,locale:'ko',pid:'11',number:'A-001',ciid:1},operation:'hide_variant',value:{}},{target:{cid:999,field:'atk'},operation:'set_field',value:1}]);
 assert.equal(result.pages[0].common.atk,2999);assert.equal(result.pages[0].rows.length,2);assert.equal(snapshot.pages[0].rows.length,3);
});
test('metadata collection never downloads images and stops on access limits',async()=>{
 const {collect}=require('../crawler/fetch.cjs');const urls=[];
 const result=await collect(4007,{languages:['ko'],fetchPage:async url=>{urls.push(url);return {ok:true,status:200,text:async()=>html};}});
 assert.equal(urls.length,1);assert.ok(urls.every(u=>u.includes('card_search.action')));assert.equal(result.pages[0].rows.length,3);assert.equal(result.files,undefined);assert.equal(result.images,undefined);
 let requested=0;await assert.rejects(collect(4007,{languages:['ko','ja'],fetchPage:async()=>{requested++;return {status:429,ok:false};}}),{message:'OFFICIAL_RATE_OR_ACCESS_DENIED'});assert.equal(requested,1);
 await assert.rejects(collect(4007,{languages:['ko'],intervalMs:0}),{message:'INVALID_CRAWL_LIMIT'});
});
test('official none marker is scoped to exact cid and locale; errors are never missing locales',async()=>{
 const none='<meta name="title" content="none | Card Details"><meta property="og:url" content="https://www.db.yugioh-card.com/yugiohdb/card_search.action?ope=2&amp;cid=4007&amp;request_locale=ae">';
 assert.equal(isNotListed(none,4007,'ae'),true);assert.equal(isNotListed(none,4007,'ko'),false);
 assert.equal(isNotListed('<html>maintenance</html>',4007,'ae'),false);
 const {collect}=require('../crawler/fetch.cjs');
 const result=await collect(4007,{languages:['ae','ko'],limiter:{wait:async()=>{}},fetchPage:async url=>({ok:true,status:200,text:async()=>url.includes('locale=ae')?none:html})});
 assert.deepEqual(result.notListed,['ae']);assert.deepEqual(result.pages.map(p=>p.locale),['ko']);
});
test('automatic collector distinguishes unpublished details from malformed pages and preserves partial-pack context',async()=>{
 const {createAutomaticCollector}=require('../crawler/automatic-run.cjs');
 const none='<meta name="title" content="none | Card Details"><meta property="og:url" content="https://www.db.yugioh-card.com/yugiohdb/card_search.action?ope=2&amp;cid=4007&amp;request_locale=ko">';
 let body=none,guards=0;
 const collect=createAutomaticCollector({limiter:{wait:async()=>{}},guard:async()=>{guards++;},fetchPage:async()=>({ok:true,status:200,text:async()=>body})});
 await assert.rejects(collect(4007,'ko'),{message:'OFFICIAL_CARD_NOT_LISTED'});
 body='<html>maintenance</html>';
 await assert.rejects(collect(4007,'ko'),{message:'OFFICIAL_CARD_PAGE_INCOMPLETE'});
 body=html.replaceAll('<p>SE</p>','<p></p>');
 await assert.rejects(collect(4007,'ko'),{message:'OFFICIAL_VARIANT_INCOMPLETE'});
 const snapshot=await collect(4007,'ko',{partialPack:{pid:'11',preview:true}});
 assert.equal(snapshot.pages[0].pendingRows.length,1);
 assert.deepEqual(snapshot.pages[0].pendingRows[0].missingFields,['displayCode']);
 assert.equal(guards,4);
});
test('question-mark stats use -1 and link DEF is null, preserving real zero',()=>{
 const stats='<div class="item_box"><span class="item_box_title">ATK</span><span class="item_box_value">?</span></div><div class="item_box"><span class="item_box_title">DEF</span><span class="item_box_value">0</span></div>';
 const modified=html.replace('</p></div>',`</p><div class="frame">${stats}</div></div>`);
 const normal=parseCard(modified,4007,'ko');assert.equal(normal.common.atk,-1);assert.equal(normal.common.def,0);
 const link=parseCard(modified.replace('<span>일반</span>','<span>링크</span>'),4007,'ko');assert.equal(link.common.def,null);
});
test('printing pack names exclude ruby readings and preserve visual separators',()=>{
 const p=parseCard(html.replaceAll('실제 팩','<ruby><rb>V</rb><rt>ブイ</rt></ruby>ジャンプ<br>2019'),4007,'ko');
 assert.ok(p.rows.every(r=>r.packName==='Vジャンプ 2019'));
});
