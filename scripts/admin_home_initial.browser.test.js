const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright'),{fulfillTestWebAsset}=require('../docker/offline-web-assets.cjs');
const {renderAdminDocument}=require('../functions/services/adminPageSession');
const {traffic,errors}=require('./fixtures/admin-home-summary.cjs');
const origin='http://home-initial.test';
async function fixture(page,{state={version:1,traffic:{data:traffic},errors:{data:errors}},legacy=false,corrupt=false,hidden=false,reply}={}){
  const source=fs.readFileSync('functions/templates/admin/home.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,s=>/src="\/admin-home\.js/.test(s)?s:'');
  let html=await renderAdminDocument({source,pathname:'/admin',access:{uid:'synthetic-owner',role:'owner'},homeDocument:legacy?undefined:state});
  if(corrupt)html=html.replace(/(<script id="home-bootstrap"[^>]*>)[\s\S]*?(<\/script>)/,'$1{$2');
  if(hidden)html=html.replace(/(<div id="admin-content"[^>]*?)>/,'$1 hidden>');
  const calls=[],pageErrors=[];page.on('pageerror',e=>pageErrors.push(e.message));
  await page.route('**/*',async route=>{
    if(await fulfillTestWebAsset(route))return;const url=new URL(route.request().url());if(url.origin!==origin)return route.abort();
    if(url.pathname==='/admin')return route.fulfill({contentType:'text/html',body:html});
    if(['/admin/api/traffic','/admin/api/errors'].includes(url.pathname)){
      assert.equal(route.request().method(),'GET');const kind=url.pathname.endsWith('traffic')?'traffic':'errors';calls.push(kind);
      const result=reply?await reply(kind):{...(kind==='traffic'?traffic:errors)};return route.fulfill({status:result.status||200,json:{success:true,...result}}).catch(()=>{});
    }
    if(!/^\/(styles\/|admin-home\.js)/.test(url.pathname))return route.fulfill({status:404});
    const file=path.join(process.cwd(),'public',url.pathname);return route.fulfill({contentType:file.endsWith('.css')?'text/css':'text/javascript',body:fs.readFileSync(file)});
  });await page.goto(origin+'/admin');return{calls,pageErrors};
}
const hydrated=page=>page.waitForFunction(()=>!document.getElementById('home-bootstrap'));
const view=page=>page.evaluate(()=>({metrics:['activeUsers','sessions','screenPageViews'].map(m=>[document.getElementById('admin-traffic-'+m).textContent,document.getElementById('admin-previous-'+m).textContent]),
  range:document.getElementById('trend-range').textContent,chartTitle:document.getElementById('chart-title')?.textContent,
  points:Array.from(document.querySelectorAll('#admin-traffic-chart circle')).map(c=>[c.getAttribute('cx'),c.getAttribute('cy'),c.textContent]),
  table:Array.from(document.querySelectorAll('#admin-traffic-rows tr')).map(r=>r.textContent),errorCount:document.getElementById('admin-error-count').textContent,
  errorGroups:document.getElementById('admin-error-groups').textContent,errorRows:Array.from(document.querySelectorAll('#admin-errors-list li')).map(r=>r.textContent),
  trafficStatus:document.getElementById('admin-traffic-status').textContent,errorStatus:document.getElementById('admin-errors-status').textContent,
  trafficSource:document.getElementById('admin-traffic-source').textContent,errorSource:document.getElementById('admin-errors-source').textContent}));
test('JS 없이도 첫 HTML에 통계/그래프/표/오류가 있고 수화 후 같은 내용이며 최초 통계 GET은 없다',async()=>{
  const browser=await chromium.launch({headless:true});try{
    const context=await browser.newContext({javaScriptEnabled:false}),raw=await context.newPage(),before=await fixture(raw);assert.equal(await raw.locator('#admin-traffic-activeUsers').textContent(),'12');assert.equal(await raw.locator('#admin-traffic-chart circle').count(),7);assert.equal(before.calls.length,0);
    const original=await view(raw),page=await browser.newPage({viewport:{width:1440,height:1100}}),f=await fixture(page);await hydrated(page);assert.equal(f.calls.length,0);assert.deepEqual(await view(page),original);
    const dir=process.env.TEST_ARTIFACT_DIR||'/tmp/home-initial';fs.mkdirSync(dir,{recursive:true});
    for(const [theme,width] of [['light',1440],['dark',390]]){
      await page.setViewportSize({width,height:width<500?844:1100});await page.evaluate(({theme,width})=>{document.documentElement.classList.toggle('dark-mode',theme==='dark');document.documentElement.classList.toggle('is-mobile-device',width<500);},{theme,width});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:path.join(dir,`홈-최초통계-${theme}-${width}.png`),fullPage:true});
    }
    assert.deepEqual(f.pageErrors,[]);
  }finally{await browser.close();}
});
test('7/30일 전환은 재조회 없이 작동하고 수동 방문/오류 새로고침은 각 영역만 갱신한다',async()=>{
  const browser=await chromium.launch({headless:true});try{
    const page=await browser.newPage(),f=await fixture(page,{reply:async kind=>kind==='traffic'?{...traffic,current:{...traffic.current,activeUsers:99}}:{...errors,occurrenceCount:0,groupCount:0,topErrors:[]}});await hydrated(page);
    await page.getByRole('button',{name:'30일',exact:true}).click();assert.equal(await page.locator('#admin-traffic-rows tr').count(),30);assert.equal(await page.locator('#admin-traffic-chart circle').count(),30);assert.equal(f.calls.length,0);
    await page.getByRole('button',{name:'방문 통계 새로고침',exact:true}).click();await page.waitForFunction(()=>document.getElementById('admin-traffic-activeUsers').textContent==='99');assert.equal(await page.locator('#admin-error-count').textContent(),'12');assert.deepEqual(f.calls,['traffic']);
    await page.getByRole('button',{name:'오류 새로고침',exact:true}).click();await page.waitForFunction(()=>document.getElementById('admin-error-count').textContent==='0');assert.equal(await page.locator('#admin-traffic-activeUsers').textContent(),'99');assert.deepEqual(f.calls,['traffic','errors']);assert.deepEqual(f.pageErrors,[]);
  }finally{await browser.close();}
});
test('최초 부분 실패/전체 실패는 자동 통계 GET 없이 해당 영역만 안내하고 수동 복구한다',async()=>{
  const browser=await chromium.launch({headless:true});try{
    for(const mode of ['traffic','errors','both']){
      const page=await browser.newPage(),state={version:1,traffic:mode==='traffic'||mode==='both'?{unavailable:true}:{data:traffic},errors:mode==='errors'||mode==='both'?{unavailable:true}:{data:errors}},f=await fixture(page,{state});await hydrated(page);
      assert.equal(f.calls.length,0);assert.equal(await page.locator('#admin-traffic-activeUsers').textContent(),mode==='traffic'||mode==='both'?'—':'12');assert.equal(await page.locator('#admin-error-count').textContent(),mode==='errors'||mode==='both'?'—':'12');
      if(mode==='traffic'||mode==='both'){assert.equal(await page.getByRole('button',{name:'30일',exact:true}).isDisabled(),true);await page.getByRole('button',{name:'방문 통계 새로고침',exact:true}).click();await page.waitForFunction(()=>document.getElementById('admin-traffic-activeUsers').textContent==='12');}
      if(mode==='errors'||mode==='both'){await page.getByRole('button',{name:'오류 새로고침',exact:true}).click();await page.waitForFunction(()=>document.getElementById('admin-error-count').textContent==='12');}
      assert.deepEqual(f.pageErrors,[]);await page.close();
    }
  }finally{await browser.close();}
});
test('정상0건/제한 및 일부 집계는 실패와 구분하며 평평한 그래프도 유효하다',async()=>{
  const browser=await chromium.launch({headless:true});try{
    const page=await browser.newPage(),f=await fixture(page,{state:{version:1,traffic:{data:{...traffic,limited:true,current:{activeUsers:0,sessions:0,screenPageViews:0},daily:traffic.daily.map(e=>({...e,value:0}))}},errors:{data:{...errors,partial:true}}}});await hydrated(page);
    assert.equal(await page.locator('#admin-traffic-activeUsers').textContent(),'0');assert.match(await page.locator('#admin-traffic-status').textContent(),/데이터 제한/);assert.equal(await page.locator('#admin-error-count').textContent(),'≥ 12');assert.doesNotMatch(await page.locator('#admin-traffic-chart').innerHTML(),/NaN|Infinity/);assert.equal(f.calls.length,0);assert.deepEqual(f.pageErrors,[]);
  }finally{await browser.close();}
});
test('로그아웃 시 최초 자료를 비우고 화면이 다시 보여도 늦은 조회로 이전 통계를 복원하지 않는다',async()=>{
  const browser=await chromium.launch({headless:true});try{
    let release;const pending=new Promise(resolve=>release=resolve),page=await browser.newPage(),f=await fixture(page,{reply:async kind=>{await pending;return kind==='traffic'?traffic:errors;}});await hydrated(page);
    await page.getByRole('button',{name:'오류 새로고침',exact:true}).click();await page.waitForFunction(()=>document.getElementById('admin-errors-list').getAttribute('aria-busy')==='true');
    await page.evaluate(()=>document.getElementById('admin-content').hidden=true);await page.waitForFunction(()=>document.getElementById('admin-traffic-activeUsers').textContent==='—'&&document.getElementById('admin-traffic-chart').children.length===0);
    await page.evaluate(()=>document.getElementById('admin-content').hidden=false);release();await page.waitForFunction(()=>document.getElementById('admin-errors-list').getAttribute('aria-busy')==='false');assert.equal(await page.locator('#admin-error-count').textContent(),'—');assert.equal(await page.locator('#admin-errors-list li').count(),0);assert.deepEqual(f.pageErrors,[]);
    const hidden=await browser.newPage(),h=await fixture(hidden,{hidden:true});assert.equal(h.calls.length,0);assert.equal(await hidden.locator('#admin-content').isVisible(),false);
  }finally{await browser.close();}
});
test('손상된 최초 자료는 자동 통계 재조회 없이 실패하며 구형 문서는 기존 API로 호환한다',async()=>{
  const browser=await chromium.launch({headless:true});try{
    const page=await browser.newPage(),f=await fixture(page,{corrupt:true});await hydrated(page);assert.equal(f.calls.length,0);assert.equal(await page.locator('#admin-traffic-activeUsers').textContent(),'—');assert.equal(await page.locator('#admin-error-count').textContent(),'—');assert.deepEqual(f.pageErrors,[]);
    const legacy=await browser.newPage(),old=await fixture(legacy,{legacy:true});await legacy.waitForFunction(()=>document.getElementById('admin-traffic-activeUsers').textContent==='12'&&document.getElementById('admin-error-count').textContent==='12');assert.deepEqual(old.calls.sort(),['errors','traffic']);assert.deepEqual(old.pageErrors,[]);
  }finally{await browser.close();}
});
