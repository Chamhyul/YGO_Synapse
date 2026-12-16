'use strict';
const assert = require('node:assert/strict');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const { logFixture, checkLogLayout } = require('./fixtures/log-pages.cjs');
const test = isolatedBrowserTest({ headless: true });
const record=(n=1,patch={})=>({id:String(n).padStart(32,'0'),job:'cards.quick',trigger:'schedule',outcome:'completed',reason:'finished',occurredAt:'2026-10-27T05:00:00Z',crawled:10,remainingPacks:2,durationMs:1234,...patch});
const fixture = logFixture('server-logs', record, { queriedAt: '2026-10-27T05:00:00Z' });
test('서버 회차 목록·처리 건수·오류 분류·필터·다음 페이지와 테마/화면 폭을 검증한다',async browser=>{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),f=await fixture(page,{reply:async(n,url)=>url.searchParams.has('cursor')?{entries:[record(),record(2,{job:'membership.drive',outcome:'failed',reason:'unknown',errorKind:'configuration'})],nextCursor:null}:{entries:[record()],nextCursor:'next'}});
  await page.waitForFunction(()=>document.querySelectorAll('#server-logs-list li').length===1);assert.match(await page.locator('#server-logs-list').textContent(),/회차 완료/);assert.match(await page.locator('#server-logs-list').textContent(),/예약 실행/);
  await page.locator('#server-logs-list summary').first().press('Enter');assert.equal(await page.locator('#server-logs-list details').first().getAttribute('open'),'');assert.match(await page.locator('#server-logs-list details').first().textContent(),/수집 카드: 10/);
  await page.getByRole('button',{name:'더 불러오기'}).click();await page.waitForFunction(()=>document.querySelectorAll('#server-logs-list li').length===2);assert.equal(f.calls[1].cursor,'next');assert.match(await page.locator('#server-logs-list').textContent(),/실행 설정 확인 필요/);
  await checkLogLayout(page, '/tmp/server-history', '서버기록');
  await page.getByLabel('작업 종류',{exact:true}).selectOption('cards');await page.getByRole('button',{name:'조회',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#server-logs-list').getAttribute('aria-busy')==='false');assert.equal(f.calls.at(-1).type,'cards');assert.equal('cursor' in f.calls.at(-1),false);assert.deepEqual(f.errors,[]);
});
test('서버 조회 실패/빈 결과를 구분하고 로그아웃 후 응답을 폐기하며 숨은 화면은 요청하지 않는다',async browser=>{
  const page=await browser.newPage();await fixture(page,{reply:async n=>n===1?{status:503,success:false}:{entries:[],nextCursor:null}});await page.getByText('작업 기록을 불러오지 못했습니다.',{exact:false}).waitFor();assert.equal(await page.locator('#server-logs-empty').isVisible(),false);await page.getByRole('button',{name:'조회',exact:true}).click();await page.locator('#server-logs-empty').waitFor();
  const second=await browser.newPage();let release;const gate=new Promise(resolve=>release=resolve);await fixture(second,{reply:async()=>{await gate;return{entries:[record()],nextCursor:null};}});await second.waitForFunction(()=>document.querySelector('#server-logs-list').getAttribute('aria-busy')==='true');await second.evaluate(()=>document.querySelector('#admin-content').hidden=true);release();await second.waitForFunction(()=>document.querySelector('#server-logs-list').getAttribute('aria-busy')==='false');assert.equal(await second.locator('#server-logs-list li').count(),0);
  const hidden=await browser.newPage();assert.equal((await fixture(hidden,{hidden:true})).calls.length,0);
});
test('일반 오류 원문·임의 HTML·다른 작업은 화면에 삽입하지 않는다',async browser=>{
  const page=await browser.newPage();const f=await fixture(page,{reply:async()=>({entries:[record(1,{errorKind:'<img src=x>',reason:'<script>bad()</script>',message:'PRIVATE'}),record(2,{job:'__proto__'})],nextCursor:null})});await page.waitForFunction(()=>document.querySelector('#server-logs-list').getAttribute('aria-busy')==='false');assert.equal(await page.locator('#server-logs-list li').count(),1);assert.equal(await page.locator('#server-logs-list img,#server-logs-list script').count(),0);assert.doesNotMatch(await page.locator('#server-logs-list').textContent(),/PRIVATE|bad\(\)|img src/);assert.deepEqual(f.errors,[]);
});
