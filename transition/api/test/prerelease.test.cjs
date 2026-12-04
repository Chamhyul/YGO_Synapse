'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {parseCard}=require('../crawler/parser.cjs'),{pendingReleases,officialDate}=require('../crawler/release.cjs'),{pendingReport}=require('../crawler/pending.cjs');
const row=({date='2026-11-12',pid='22',number='MAMS-SP062',ciid=1,rarity=false}={})=>`<div class="t_row"><div class="time">${date}</div><div class="card_img"><img id="update_list_card_image_${ciid}"></div><div class="contents"><div class="card_number">${number}</div><div class="pack_name">공식 팩</div><input class="link_value" value="/yugiohdb/card_search.action?ope=1&amp;pid=${pid}"></div>${rarity?'<div class="icon rarity"><div class="lr_icon rid_4"><p>UR</p><span>울트라 레어</span></div></div>':''}</div>`;
const page=rows=>`<div class="cardname"><h1>공개 카드</h1></div><div id="thumbnail"><img id="thumbnail_card_image_1"></div><div class="CardText"><div class="frame imgset"><div class="item_box"><span class="item_box_title"><img alt="빛"></span><span class="item_box_value">빛</span></div></div><p class="species"><span>드래곤족</span><span>일반</span></p></div><div id="update_list"><div class="t_body">${rows}</div></div><script>$('#card_image_1').attr('src','/yugiohdb/get_image.action?cid=5715&ciid=1');</script>`;
const opts={now:'2026-11-04T03:00:00Z'};
test('future incomplete release keeps known fields separately while released rows remain usable',()=>{
 const p=parseCard(page(row({pid:'11',date:'2025-01-01',rarity:true})+row()),5715,'ko',opts);
 assert.equal(p.localized.name,'공개 카드');assert.equal(p.rows.length,1);assert.equal(p.pendingRows.length,1);
 const r=p.pendingRows[0];assert.equal(r.number,'MAMS-SP062');assert.equal(r.ciid,1);assert.equal(r.rarityLabel,null);assert.equal(r.displayCode,null);
 assert.deepEqual(r.missingFields,['rarityLabel','displayCode']);assert.equal(r.checkedOn,'2026-11-04');assert.equal(r.recheckOn,'2026-11-12');
});
test('release day, past, missing and impossible dates do not relax required fields',()=>{
 for(const date of ['2026-11-04','2026-11-03','','2026-02-30','soon'])assert.throws(()=>parseCard(page(row({date})),5715,'ko',opts),{message:'OFFICIAL_VARIANT_INCOMPLETE'});
 assert.equal(officialDate('2028-02-29'),'2028-02-29');assert.equal(officialDate('2026-02-29'),null);
});
test('Korean calendar boundary is deterministic and release-day omissions remain errors',()=>{
 assert.equal(parseCard(page(row({date:'2026-11-05'})),5715,'ko',{now:'2026-11-04T14:59:59Z'}).pendingRows.length,1);
 assert.throws(()=>parseCard(page(row({date:'2026-11-05'})),5715,'ko',{now:'2026-11-04T15:00:00Z'}),{message:'OFFICIAL_VARIANT_INCOMPLETE'});
});
test('all-future partial page is accepted without inventing numbers, CIIDs or rarity',()=>{
 const p=parseCard(page(row({number:'',ciid:''})),5715,'ko',opts);assert.deepEqual(p.rows,[]);
 const r=p.pendingRows[0];assert.equal(r.number,null);assert.equal(r.numberStatus,'unverified');assert.equal(r.ciid,null);
 assert.deepEqual(r.missingFields,['rarityLabel','displayCode','ciid','number']);
});
test('unannounced artwork reference is pending only for a known future date; malformed pack identity still fails',()=>{
 const p=parseCard(page(row({ciid:99,rarity:true})),5715,'ko',opts);assert.deepEqual(p.pendingRows[0].missingFields,['artworkReference']);
 assert.throws(()=>parseCard(page(row({pid:'invalid'})),5715,'ko',opts),{message:'OFFICIAL_PACK_ID_MISSING'});
 assert.throws(()=>parseCard(page(row({date:'2025-01-01',ciid:99,rarity:true})),5715,'ko',opts),{message:'OFFICIAL_ARTWORK_REFERENCE_MISSING'});
});
test('fully described future rows retain ordinary exact variants',()=>{
 const p=parseCard(page(row({rarity:true})),5715,'ko',opts);assert.equal(p.rows.length,1);assert.equal(p.pendingRows,undefined);assert.equal(p.rows[0].releaseDate,'2026-11-12');
});
test('explicit partial pack context keeps missing row dates pending only for that pack',()=>{
 const options={...opts,partialPack:{pid:'22',preview:true,announcedDate:'2026-11-12'}};
 const p=parseCard(page(row({date:'',number:''})),5715,'ko',options);assert.equal(p.pendingRows.length,1);assert.equal(p.pendingRows[0].releaseDate,null);assert.equal(p.pendingRows[0].recheckOn,'2026-11-12');assert.equal(p.pendingRows[0].numberStatus,'unverified');
 assert.throws(()=>parseCard(page(row({pid:'23',date:''})),5715,'ko',options),{message:'OFFICIAL_VARIANT_INCOMPLETE'});
 assert.throws(()=>parseCard(page(row({date:''})),5715,'ko',{...opts,partialPack:{pid:'22',preview:false,announcedDate:'2026-11-01'}}),{message:'OFFICIAL_VARIANT_INCOMPLETE'});
});
test('pending list retains each observed row, separates language pairs and marks due without fetching',()=>{
 const p=parseCard(page(row()+row()),5715,'ko',opts),records=[{pendingReleases:pendingReleases({cid:5715,pages:[p]})}];
 const waiting=pendingReport(records,opts);assert.equal(waiting.cards,1);assert.equal(waiting.rows,2);assert.equal(waiting.dueRows,0);
 const due=pendingReport(records,{now:'2026-11-12T03:00:00Z'});assert.equal(due.dueRows,2);assert.ok(due.entries.every(r=>r.status==='due'));
});
