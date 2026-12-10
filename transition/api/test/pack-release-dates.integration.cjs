'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {runFull,receiptCounts}=require('../crawler/full.cjs');
const {finishPack,recordPackReleaseDates}=require('../crawler/packs.cjs');
const {writeSnapshot}=require('../crawler/writer.cjs');
const {locales}=require('../crawler/parser.cjs');

test('a full crawl stores locale-specific release dates even when pack detail is unavailable',async()=>{
 const url=new URL(process.env.TEST_ADMIN_DATABASE_URL);
 assert.equal(url.hostname,'database-test');
 assert.equal(url.pathname,'/demo_synapse_transition_test');
 const admin=new Pool({connectionString:url.href,max:1});
 const client=await admin.connect();
 const pid='9999997400',cid=900099;
 const packLink=`/yugiohdb/card_search.action?ope=1&amp;pid=${pid}`;
 const packInput=`<input class="link_value" value="${packLink}">`;
 const dates={ko:'2024/02/29',es:'2099/11/12',pt:'1990/01/01'};
 const catalog=locale=>`<div id="card_list_1"><div class="main"><p>팩 ${locale}</p>${packInput}</div></div>
  <div id="update_list"><div class="t_row"><div class="time">${dates[locale]??''}</div>${packInput}</div></div>`;
 const packPage=locale=>`<meta property="og:url" content="https://www.db.yugioh-card.com${packLink}&amp;request_locale=${locale}">
  <div id="broad_title"><h1>팩 ${locale}</h1></div>
  <div id="card_list"><div class="t_row"><input class="link_value" value="?ope=2&amp;cid=${cid}"></div></div>`;
 const checkpoints=new Map();
 const journal={
  read:async key=>structuredClone(checkpoints.get(key)?.value??null),
  write:async(key,value,opts)=>checkpoints.set(key,structuredClone({value,metadata:opts?.metadata})),
 };
 const crawler={query:(...args)=>client.query(...args),connect:async()=>({query:(...args)=>client.query(...args),release(){}})};
 const packRows=async()=>(await client.query(`select locale,name,release_date::text,reported_card_count,xmin::text
  from catalog.packs where pid=$1 order by locale`,[pid])).rows;
 try{
  await client.query("insert into catalog.packs(pid,locale,name,release_date) values($1,'ja','팩 ja','2024-01-27')",[pid]);
  await client.query('set role synapse_transition_crawler');
  const options={
   id:'full-pack-release-test',journal,log:()=>{},
   fetchHtml:async href=>{
    const url=new URL(href),locale=url.searchParams.get('request_locale');
    if(url.pathname.endsWith('/card_list.action'))return catalog(locale);
    if(locale==='es')throw Error('OFFICIAL_PACK_PAGE_INCOMPLETE');
    return packPage(locale);
   },
   recordReleaseDates:packs=>recordPackReleaseDates(crawler,packs),
   collectCard:async(cid,locale)=>({cid,pages:[{
    locale,common:{card_type:'Monster',atk:0,def:0},localized:{name:'합성 카드',ciid:[1],text:'합성 설명'},
    rows:[{cid,locale,pid,packName:`팩 ${locale}`,number:'RELEASE-001',numberStatus:'known',ciid:1,
     rarityLabel:'합성 레어도',displayCode:'QREL',officialRid:9994}],
   }]}),
   store:snapshot=>writeSnapshot(crawler,snapshot,{verify:true}),
   link:async()=>({linked:0,missing:[]}),
   finish:pack=>finishPack(crawler,pack),
   loadReceipts:async locale=>receiptCounts([...checkpoints].filter(([key])=>key.startsWith('cards/'+locale+'/'))
    .map(([name,record])=>({name:name+'.json',metadata:{metadata:record.metadata}}))),
  };
  await runFull({...options,discoveryOnly:true});
  assert.deepEqual((await packRows()).map(row=>row.locale),['ja']);

  const result=await runFull(options),rows=await packRows(),byLocale=new Map(rows.map(row=>[row.locale,row]));
  assert.equal(result.status,'complete_with_issues');
  assert.deepEqual(Object.keys(result.releaseDateCounts),locales);
  assert.equal(result.releaseDateCounts.ko,1);
  assert.equal(result.releaseDateCounts.es,1);
  assert.equal(result.counts.es.packIssues,1);
  assert.equal(byLocale.get('ko').release_date,'2024-02-29');
  assert.equal(byLocale.get('ko').reported_card_count,1);
  assert.equal(byLocale.get('ja').release_date,'2024-01-27');
  assert.equal(byLocale.get('es').release_date,'2099-11-12');
  assert.equal(byLocale.get('es').reported_card_count,null);
  assert.equal(byLocale.get('pt').release_date,null);

  await recordPackReleaseDates(crawler,[{pid,locale:'ko',name:'다른 이름',releaseDate:'2024-02-29'}]);
  assert.deepEqual(await packRows(),rows);
  await recordPackReleaseDates(crawler,[{pid,locale:'ko',name:'다른 이름',releaseDate:'2024-03-02'}]);
  const corrected=(await packRows()).find(row=>row.locale==='ko');
  assert.equal(corrected.release_date,'2024-03-02');
  assert.equal(corrected.name,'팩 ko');
  assert.equal(corrected.reported_card_count,1);
 }finally{
  client.release();
  await admin.end();
 }
});
