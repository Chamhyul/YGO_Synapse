'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {chromium}=require('playwright'),{clientSource}=require('./fixtures/name-search-index.cjs');
const before=fs.readFileSync('/baseline/public/script.js','utf8'),records=[];
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
(async()=>{
 const browser=await chromium.launch();
 try{
  for(const cards of [0,64,1000]){
   for(let round=-1;round<9;round++){
    const pair=[];
    for(const mode of round%2?['after','before']:['before','after']){
     const page=await browser.newPage();
     try{
      await page.addScriptTag({content:clientSource(mode==='before'?before:undefined)});
      const value=await page.evaluate(cards=>{
       const f=nameFixture,locales=['한글','日本語','亞洲','中文','English','Deutsch','Français','Italiano','Español','Português'];
       let names=Array.from({length:cards},(_,i)=>locales.map(locale=>`${locale} 카드 ${i}`)).flat();
       const rows=Array.from({length:cards},(_,i)=>[names[i*10],`TEST-${String(i).padStart(6,'0')}`,'N',i%4,`위치 ${i%3}`,'1',String(1000+i)]);
       f.data.allCardNumbers=rows.map(r=>r[1]);
       const queries=['카드','ㅎㄱ','english','日本','中文','français','português','TEST-00000',' 한 글 카드 1 '];
       const phases=[];
       function measure(phase,work){f.reset();const start=performance.now();work();phases.push({phase,ms:performance.now()-start,...f.counts()});}
       measure('cold',()=>f.publish(names));
       f.cache.setInventory(rows);
       measure('unchanged25',()=>{for(let i=0;i<25;i++)f.publish([...names]);});
       measure('append8',()=>{for(let i=0;i<8;i++){names=[...names,`추가 카드 ${i}`];f.publish(names);}});
       const states=[f.snapshot(queries)];
       f.cache.setInventory([['계정 B 별칭','SECOND-000001','R',7,'B 위치','2','9000']]);states.push(f.snapshot(queries));
       f.cache.clearAll();states.push(f.snapshot(queries));
       return {phases,states};
      },cards);
      const hash=createHash('sha256').update(JSON.stringify(value.states)).digest('hex');
      pair.push(hash);if(round>=0)records.push({cards,names:cards*10,round,mode,hash,phases:value.phases});
     }finally{await page.close();}
    }
    assert.equal(pair[0],pair[1],'ordered search/holdings states differ');
   }
  }
 }finally{await browser.close();}
 const summary=[];
 for(const cards of [0,64,1000])for(const phase of ['cold','unchanged25','append8'])for(const mode of ['before','after']){
  const samples=records.filter(r=>r.cards===cards&&r.mode===mode).map(r=>r.phases.find(p=>p.phase===phase));
  for(const key of ['normalized','indexes','lookups'])assert(samples.every(s=>s[key]===samples[0][key]));
  summary.push({cards,names:cards*10,phase,mode,medianMs:median(samples.map(s=>s.ms)),normalized:samples[0].normalized,inventoryIndexes:samples[0].indexes});
 }
 const result={method:'Network-disabled Docker Chromium, actual task-start/current ClientCache, updateNormalizedNames, getChosung and collectCatalogMatches; synthetic 10-language names and holdings; 9 alternating pairs after one warmup, benchmark alone; timings exclude API/SQL/OAuth/App Check and search assertions; exact ordered states compared after updates/account switch/logout; no production latency claim',equal:true,summary,records};
 if(process.env.TEST_ARTIFACT_DIR){fs.mkdirSync(process.env.TEST_ARTIFACT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.TEST_ARTIFACT_DIR,'name-search-index-benchmark.json'),JSON.stringify(result,null,2)+'\n');}
 console.log(JSON.stringify({equal:true,summary},null,2));
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
