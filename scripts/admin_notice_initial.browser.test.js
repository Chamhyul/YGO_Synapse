// 서버 문서·실제 Tiptap은 사용하고 인증/데이터/네트워크는 합성 값으로 격리한다.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright'),{fulfillTestWebAsset}=require('../docker/offline-web-assets.cjs');
const {renderAdminDocument}=require('../functions/services/adminPageSession');
const origin='http://admin-notice-initial.test';
const data={revision:'42',environment:'production',notices:[{id:'2026.10.27T12:00',date:'2026.10.27',title:'최초 응답 합성 공지',content:'<p><strong>최초 응답 합성 본문</strong></p>',isPinned:1}]};
async function document(state){
 const source=fs.readFileSync('functions/templates/admin/notices.html','utf8')
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,s=>/src="\/(?:vendor\/notice-editor|admin-notices)\.js/.test(s)?s:'');
 return renderAdminDocument({source,pathname:'/admin/notices',access:{uid:'synthetic-admin',role:'owner'},noticeDocument:state});
}
async function fixture(page,state){
 const html=await document(state),calls=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',async route=>{
  if(await fulfillTestWebAsset(route))return;
  const url=new URL(route.request().url());if(url.origin!==origin)return route.abort();
  if(url.pathname==='/admin/notices')return route.fulfill({contentType:'text/html',body:html});
  if(url.pathname==='/admin/api/notices'){
   calls.push({method:route.request().method(),body:route.request().postData()});
   return route.fulfill({json:{success:true,...data,revision:'43',notices:[]}});
  }
  if(!/^\/(styles\/|vendor\/|admin-notices\.js)/.test(url.pathname))return route.fulfill({status:404});
  const file=path.join(process.cwd(),'public',url.pathname);return route.fulfill({contentType:file.endsWith('.css')?'text/css':'text/javascript',body:fs.readFileSync(file)});
 });
 const response=await page.goto(origin+'/admin/notices');return {calls,errors,html:await response.text()};
}
test('JavaScript 없이도 첫 HTML 응답의 공지 목록을 표시하며 추가 데이터 요청이 없다',async()=>{
 const browser=await chromium.launch({headless:true});try{
  const context=await browser.newContext({javaScriptEnabled:false}),page=await context.newPage(),f=await fixture(page,{version:1,data});
  assert.match(f.html,/최초 응답 합성 공지/);assert.equal(await page.locator('#notice-list li').count(),1);
  assert.equal(await page.getByRole('button',{name:/최초 응답 합성 공지/}).isVisible(),true);assert.equal(await page.locator('#notice-title').isDisabled(),true);assert.equal(f.calls.length,0);
 }finally{await browser.close();}
});
test('실제 편집기는 HTML의 본문·버전을 바로 사용하고 최초 GET 없이 명시 새로고침만 요청한다',async()=>{
 const browser=await chromium.launch({headless:true});try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),f=await fixture(page,{version:1,data});
  await page.waitForFunction(()=>!document.querySelector('#notice-fields').disabled);assert.equal(f.calls.length,0);assert.equal(await page.locator('#notice-bootstrap').count(),0);
  await page.getByRole('button',{name:/최초 응답 합성 공지/}).click();assert.equal(await page.locator('.tiptap strong').textContent(),'최초 응답 합성 본문');
  assert.equal(await page.locator('#notice-title').inputValue(),data.notices[0].title);assert.equal(f.calls.length,0);
  const dir=process.env.TEST_ARTIFACT_DIR||'/tmp/admin-notice-initial';fs.mkdirSync(dir,{recursive:true});
  for(const [theme,width] of [['light',1440],['dark',390]]){
   await page.setViewportSize({width,height:width<500?844:1000});await page.evaluate(({theme,width})=>{document.documentElement.classList.toggle('dark-mode',theme==='dark');document.documentElement.classList.toggle('is-mobile-device',width<500);},{theme,width});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   await page.screenshot({path:path.join(dir,`공지-최초응답-${theme}-${width}.png`),fullPage:true});
  }
  await page.getByRole('button',{name:'새로고침',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#notice-list').children.length===0);
  assert.deepEqual(f.calls.map(c=>c.method),['GET']);assert.deepEqual(f.errors,[]);
 }finally{await browser.close();}
});
test('최초 조회 장애는 자동 GET·편집을 막고 사용자의 새로고침으로만 복구한다',async()=>{
 const browser=await chromium.launch({headless:true});try{
  const page=await browser.newPage(),f=await fixture(page,{version:1,unavailable:true});
  await page.getByText('공지 목록을 불러오지 못했습니다.',{exact:false}).waitFor();assert.equal(f.calls.length,0);assert.equal(await page.locator('#notice-title').isDisabled(),true);
  await page.getByRole('button',{name:'새로고침',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('#notice-fields').disabled);
  assert.deepEqual(f.calls.map(c=>c.method),['GET']);assert.equal(await page.locator('#notice-empty').isVisible(),true);assert.deepEqual(f.errors,[]);
 }finally{await browser.close();}
});
