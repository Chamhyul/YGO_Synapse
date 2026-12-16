'use strict';
const assert = require('node:assert/strict');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const { logFixture, checkLogLayout } = require('./fixtures/log-pages.cjs');
const test = isolatedBrowserTest({ headless: true });
const actor='a'.repeat(64);
const record=(n=1,patch={})=>({id:String(n).padStart(32,'0'),action:'notice.update',actorKey:actor,actorRole:'owner',outcome:'succeeded',occurredAt:'2026-10-27T03:00:00Z',noticeId:'2026.10.27T12:00',durationMs:120,...patch});
const fixture = logFixture('admin-logs', record, { queriedAt: '2026-10-27T03:00:00Z', currentActorKey: actor });
test('관리자 작업 내역·필터·다음 페이지·중복 제외·키보드 상세 펼침과 테마별 화면을 확인한다',async browser=>{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const f=await fixture(page,{reply:async(n,url)=>url.searchParams.get('type')==='role'?{entries:[record(3,{action:'role.revoke',actorKey:'b'.repeat(64),actorRole:'admin',targetKey:'c'.repeat(64)})],nextCursor:null}:url.searchParams.has('cursor')?{entries:[record(),record(2,{action:'membership.replace',memberCount:42,outcome:'unconfirmed'})],nextCursor:null}:{entries:[record(),record(3,{action:'role.revoke',actorKey:'b'.repeat(64),actorRole:'admin',targetKey:'c'.repeat(64)})],nextCursor:'synthetic-cursor'}});
  await page.waitForFunction(()=>document.querySelectorAll('#admin-logs-list li').length===2);
  assert.equal(f.calls.length,1);assert.match(await page.locator('#admin-logs-list').textContent(),/본인/);
  await page.getByRole('button',{name:'더 불러오기'}).click();await page.waitForFunction(()=>document.querySelectorAll('#admin-logs-list li').length===3);
  assert.equal(f.calls[1].cursor,'synthetic-cursor');await page.locator('#admin-logs-list summary').first().focus();await page.locator('#admin-logs-list summary').first().press('Enter');assert.equal(await page.locator('#admin-logs-list details').first().getAttribute('open'),'');
  await page.getByLabel('작업 종류',{exact:true}).selectOption('role');assert.equal(await page.getByRole('button',{name:'더 불러오기'}).isVisible(),false);await page.getByRole('button',{name:'조회',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#admin-logs-list').getAttribute('aria-busy')==='false');assert.equal(f.calls.at(-1).type,'role');assert.equal('cursor' in f.calls.at(-1),false);
  await checkLogLayout(page, '/tmp/admin-history', '작업기록');
  assert.deepEqual(f.errors,[]);
});
test('조회 실패를 빈 결과로 표시하지 않고 다시 조회하며 빈 페이지의 다음 토큰도 사용한다',async browser=>{
  const page=await browser.newPage();const f=await fixture(page,{reply:async n=>n===1?{status:503,success:false}:n===2?{entries:[],nextCursor:'next'}:{entries:[],nextCursor:null}});
  await page.getByText('작업 기록을 불러오지 못했습니다.',{exact:false}).waitFor();assert.equal(await page.locator('#admin-logs-empty').isVisible(),false);
  await page.getByRole('button',{name:'조회',exact:true}).click();await page.getByRole('button',{name:'더 불러오기'}).waitFor();assert.equal(await page.locator('#admin-logs-empty').isVisible(),false);
  await page.getByRole('button',{name:'더 불러오기'}).click();await page.locator('#admin-logs-empty').waitFor();assert.equal(f.calls.length,3);assert.deepEqual(f.errors,[]);
});
test('인증 본문 숨김 시 기록을 비우고 늦게 도착한 응답을 폐기하며 숨겨진 최초 문서는 조회하지 않는다',async browser=>{
  const page=await browser.newPage();let release;const pending=new Promise(resolve=>release=resolve);const f=await fixture(page,{reply:async()=>{await pending;return{entries:[record()],nextCursor:null};}});
  await page.waitForFunction(()=>document.querySelector('#admin-logs-list').getAttribute('aria-busy')==='true');await page.evaluate(()=>document.querySelector('#admin-content').hidden=true);release();await page.waitForFunction(()=>document.querySelector('#admin-logs-list').getAttribute('aria-busy')==='false');assert.equal(await page.locator('#admin-logs-list li').count(),0);
  const hidden=await browser.newPage();const second=await fixture(hidden,{hidden:true});assert.equal(second.calls.length,0);assert.deepEqual(f.errors,[]);
});
test('원문 로그·임의 HTML·허용되지 않은 작업을 화면에 삽입하지 않는다',async browser=>{
  const page=await browser.newPage();await fixture(page,{reply:async()=>({entries:[record(1,{message:'<script>bad()</script>',noticeId:'<img src=x>'}),record(2,{action:'__proto__'})],nextCursor:null})});
  await page.waitForFunction(()=>document.querySelector('#admin-logs-list').getAttribute('aria-busy')==='false');assert.equal(await page.locator('#admin-logs-list li').count(),1);assert.equal(await page.locator('#admin-logs-list script,#admin-logs-list img').count(),0);assert.doesNotMatch(await page.locator('#admin-logs-list').textContent(),/bad\(\)|img src/);
});
