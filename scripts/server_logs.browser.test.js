'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright'),{fulfillTestWebAsset}=require('../docker/offline-web-assets.cjs');
const origin='http://server-logs.test';
const record=(n=1,patch={})=>({id:String(n).padStart(32,'0'),job:'cards.quick',trigger:'schedule',outcome:'completed',reason:'finished',occurredAt:'2026-10-27T05:00:00Z',crawled:10,remainingPacks:2,durationMs:1234,...patch});
async function fixture(page,{reply,hidden=false}={}){
 const calls=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
 const html=fs.readFileSync('functions/templates/admin/server-logs.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,s=>/src="\/admin-logs\.js/.test(s)?s:'').replace(/(<div id="admin-content"[^>]*?) hidden>/,hidden?'$1 hidden>':'$1 data-admin-uid="synthetic-owner" data-admin-role="owner">').replace('id="admin-login" class="admin-login"','id="admin-login" class="admin-login" hidden');
 await page.route('**/*',async route=>{
  if(await fulfillTestWebAsset(route))return;const url=new URL(route.request().url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/admin/server-logs')return route.fulfill({contentType:'text/html',body:html});
  if(url.pathname==='/admin/api/server-logs'){
   calls.push(Object.fromEntries(url.searchParams));assert.equal(route.request().method(),'GET');const response=reply?await reply(calls.length,url):{entries:[record()],nextCursor:null};
   return route.fulfill({status:response.status||200,json:{success:true,queriedAt:'2026-10-27T05:00:00Z',...response}}).catch(()=>{});
  }
  if(!/^\/(styles\/|admin-logs\.js)/.test(url.pathname))return route.fulfill({status:404});
  const file=path.join(process.cwd(),'public',url.pathname);return route.fulfill({contentType:file.endsWith('.css')?'text/css':'text/javascript',body:fs.readFileSync(file)});
 });await page.goto(origin+'/admin/server-logs');return{calls,errors};
}
test('서버 회차 목록·처리 건수·오류 분류·필터·다음 페이지와 테마/화면 폭을 검증한다',async()=>{
 const browser=await chromium.launch({headless:true});try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),f=await fixture(page,{reply:async(n,url)=>url.searchParams.has('cursor')?{entries:[record(),record(2,{job:'membership.drive',outcome:'failed',reason:'unknown',errorKind:'configuration'})],nextCursor:null}:{entries:[record()],nextCursor:'next'}});
  await page.waitForFunction(()=>document.querySelectorAll('#server-logs-list li').length===1);assert.match(await page.locator('#server-logs-list').textContent(),/회차 완료/);assert.match(await page.locator('#server-logs-list').textContent(),/예약 실행/);
  await page.locator('#server-logs-list summary').first().press('Enter');assert.equal(await page.locator('#server-logs-list details').first().getAttribute('open'),'');assert.match(await page.locator('#server-logs-list details').first().textContent(),/수집 카드: 10/);
  await page.getByRole('button',{name:'더 불러오기'}).click();await page.waitForFunction(()=>document.querySelectorAll('#server-logs-list li').length===2);assert.equal(f.calls[1].cursor,'next');assert.match(await page.locator('#server-logs-list').textContent(),/실행 설정 확인 필요/);
  const dir=process.env.TEST_ARTIFACT_DIR||'/tmp/server-history';fs.mkdirSync(dir,{recursive:true});
  for(const theme of ['light','dark'])for(const width of [1440,768,390,320]){
   await page.setViewportSize({width,height:width<500?844:1000});await page.evaluate(({theme,width})=>{document.documentElement.classList.toggle('dark-mode',theme==='dark');document.documentElement.classList.toggle('is-mobile-device',width<500);},{theme,width});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(await page.locator('main :is(select,button,summary)').evaluateAll(nodes=>nodes.filter(el=>{const r=el.getBoundingClientRect();return r.width&&r.height&&(r.left<-.5||r.right>innerWidth+.5);}).map(el=>el.id)),[]);
   if(width===1440||width===390)await page.screenshot({path:path.join(dir,`서버기록-${theme}-${width}.png`),fullPage:true});
  }
  await page.getByLabel('작업 종류',{exact:true}).selectOption('cards');await page.getByRole('button',{name:'조회',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#server-logs-list').getAttribute('aria-busy')==='false');assert.equal(f.calls.at(-1).type,'cards');assert.equal('cursor' in f.calls.at(-1),false);assert.deepEqual(f.errors,[]);
 }finally{await browser.close();}
});
test('서버 조회 실패/빈 결과를 구분하고 로그아웃 후 응답을 폐기하며 숨은 화면은 요청하지 않는다',async()=>{
 const browser=await chromium.launch({headless:true});try{
  const page=await browser.newPage();await fixture(page,{reply:async n=>n===1?{status:503,success:false}:{entries:[],nextCursor:null}});await page.getByText('작업 기록을 불러오지 못했습니다.',{exact:false}).waitFor();assert.equal(await page.locator('#server-logs-empty').isVisible(),false);await page.getByRole('button',{name:'조회',exact:true}).click();await page.locator('#server-logs-empty').waitFor();
  const second=await browser.newPage();let release;const gate=new Promise(resolve=>release=resolve);await fixture(second,{reply:async()=>{await gate;return{entries:[record()],nextCursor:null};}});await second.waitForFunction(()=>document.querySelector('#server-logs-list').getAttribute('aria-busy')==='true');await second.evaluate(()=>document.querySelector('#admin-content').hidden=true);release();await second.waitForFunction(()=>document.querySelector('#server-logs-list').getAttribute('aria-busy')==='false');assert.equal(await second.locator('#server-logs-list li').count(),0);
  const hidden=await browser.newPage();assert.equal((await fixture(hidden,{hidden:true})).calls.length,0);
 }finally{await browser.close();}
});
test('일반 오류 원문·임의 HTML·다른 작업은 화면에 삽입하지 않는다',async()=>{
 const browser=await chromium.launch({headless:true});try{
  const page=await browser.newPage();const f=await fixture(page,{reply:async()=>({entries:[record(1,{errorKind:'<img src=x>',reason:'<script>bad()</script>',message:'PRIVATE'}),record(2,{job:'__proto__'})],nextCursor:null})});await page.waitForFunction(()=>document.querySelector('#server-logs-list').getAttribute('aria-busy')==='false');assert.equal(await page.locator('#server-logs-list li').count(),1);assert.equal(await page.locator('#server-logs-list img,#server-logs-list script').count(),0);assert.doesNotMatch(await page.locator('#server-logs-list').textContent(),/PRIVATE|bad\(\)|img src/);assert.deepEqual(f.errors,[]);
 }finally{await browser.close();}
});
