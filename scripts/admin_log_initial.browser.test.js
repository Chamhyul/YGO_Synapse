const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright'),{fulfillTestWebAsset}=require('../docker/offline-web-assets.cjs');
const {renderAdminDocument}=require('../functions/services/adminPageSession');
const origin='http://log-initial.test',actor='a'.repeat(64),queriedAt='2026-10-27T05:00:00Z';
const paths=kind=>'/admin/'+(kind==='server'?'server-logs':'admin-logs');
const prefix=kind=>kind==='server'?'server-logs':'admin-logs';
const row=(kind,n=1)=>({id:String(n).padStart(32,'0'),occurredAt:queriedAt,durationMs:1234,
  ...(kind==='server'?{job:'cards.quick',trigger:'schedule',outcome:'partial',reason:'partial',errorKind:'storage',crawled:10,failed:1,remainingPacks:2}
    :{action:'notice.update',actorKey:actor,actorRole:'owner',outcome:'unconfirmed',noticeId:'2026.10.27T13:00'})});
const data=kind=>({entries:[row(kind)],queriedAt,nextCursor:'initial_next',...(kind==='admin'?{currentActorKey:actor}:{})});
async function fixture(page,kind,{state={version:1,kind,data:data(kind)},reply,hidden=false,restoredFilters=false}={}){
  const source=fs.readFileSync(`functions/templates/admin/${kind==='server'?'server-logs':'admin-logs'}.html`,'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,s=>/src="\/admin-logs\.js/.test(s)?s:'');
  let html=await renderAdminDocument({source,pathname:paths(kind),access:{uid:'synthetic-admin',role:'owner'},logDocument:state});
  if(hidden)html=html.replace(/(<div id="admin-content"[^>]*?)>/,'$1 hidden>');
  if(restoredFilters)html=html.replace('<option value="30">','<option value="30" selected>');
  const calls=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    if(await fulfillTestWebAsset(route))return;const url=new URL(route.request().url());if(url.origin!==origin)return route.abort();
    if(url.pathname===paths(kind))return route.fulfill({contentType:'text/html',body:html});
    if(url.pathname==='/admin/api/'+prefix(kind)){
      calls.push(Object.fromEntries(url.searchParams));assert.equal(route.request().method(),'GET');
      const result=reply?await reply(calls.length,url):{...data(kind),entries:[row(kind),row(kind,2)],nextCursor:null};
      return route.fulfill({status:result.status||200,json:{success:true,...result}}).catch(()=>{});
    }
    if(!/^\/(styles\/|admin-logs\.js)/.test(url.pathname))return route.fulfill({status:404});
    const file=path.join(process.cwd(),'public',url.pathname);return route.fulfill({contentType:file.endsWith('.css')?'text/css':'text/javascript',body:fs.readFileSync(file)});
  });await page.goto(origin+paths(kind));return{calls,errors};
}
const view=(page,kind)=>page.locator('#'+prefix(kind)+'-list').evaluate(el=>Array.from(el.children).map(li=>({summary:li.querySelector('summary').textContent,detail:li.querySelector('.admin-log-detail').textContent})));
for(const kind of ['admin','server']){
  test(`${kind} 첫 HTML은 JS 없이도 목록/상세/커서를 표시하고 수화 후에도 같은 내용이며 최초 GET이 없다`,async()=>{
    const browser=await chromium.launch({headless:true});try{
      const context=await browser.newContext({javaScriptEnabled:false}),raw=await context.newPage();const before=await fixture(raw,kind);
      assert.equal(await raw.locator('#'+prefix(kind)+'-list li').count(),1);assert.equal(await raw.getByRole('button',{name:'더 불러오기'}).isVisible(),true);assert.equal(before.calls.length,0);
      const original=await view(raw,kind),page=await browser.newPage({viewport:{width:1440,height:1000}}),live=await fixture(page,kind);
      await page.waitForFunction(()=>!document.getElementById('log-bootstrap'));assert.equal(live.calls.length,0);assert.deepEqual(await view(page,kind),original);
      await page.locator('#'+prefix(kind)+'-list summary').click();assert.equal(await page.locator('#'+prefix(kind)+'-list details').getAttribute('open'),'');
      const dir=process.env.TEST_ARTIFACT_DIR||'/tmp/log-initial';fs.mkdirSync(dir,{recursive:true});
      for(const [theme,width] of [['light',1440],['dark',390]]){
        await page.setViewportSize({width,height:width<500?844:1000});await page.evaluate(({theme,width})=>{document.documentElement.classList.toggle('dark-mode',theme==='dark');document.documentElement.classList.toggle('is-mobile-device',width<500);},{theme,width});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:path.join(dir,`${kind}-최초응답-${theme}-${width}.png`),fullPage:true});
      }
      assert.deepEqual(live.errors,[]);
    }finally{await browser.close();}
  });
  test(`${kind} 최초 커서로 더 불러오기 후 필터 변경은 새 조회로 시작하고 중복 기록을 합친다`,async()=>{
    const browser=await chromium.launch({headless:true});try{
      const page=await browser.newPage(),f=await fixture(page,kind,{restoredFilters:true});await page.waitForFunction(()=>!document.getElementById('log-bootstrap'));
      assert.equal(await page.getByLabel('조회 기간',{exact:true}).inputValue(),'7');
      await page.getByRole('button',{name:'더 불러오기'}).click();await page.waitForFunction(id=>document.getElementById(id).children.length===2,prefix(kind)+'-list');
      assert.deepEqual(f.calls[0],{days:'7',type:'all',outcome:'all',cursor:'initial_next'});
      await page.getByLabel('작업 종류',{exact:true}).selectOption(kind==='admin'?'role':'cards');await page.getByRole('button',{name:'조회',exact:true}).click();
      await page.waitForFunction(id=>document.getElementById(id).getAttribute('aria-busy')==='false',prefix(kind)+'-list');
      assert.equal(f.calls[1].type,kind==='admin'?'role':'cards');assert.equal('cursor' in f.calls[1],false);assert.deepEqual(f.errors,[]);
    }finally{await browser.close();}
  });
  test(`${kind} 빈 페이지의 커서/정상 빈 결과/조회 실패를 구별하고 자동 재조회 없이 수동 복구한다`,async()=>{
    const browser=await chromium.launch({headless:true});try{
      for(const mode of ['cursor','empty','error']){
        const page=await browser.newPage(),state=mode==='error'?{version:1,kind,unavailable:true}:{version:1,kind,data:{...data(kind),entries:[],nextCursor:mode==='cursor'?'initial_next':null}};
        const f=await fixture(page,kind,{state});await page.waitForFunction(()=>!document.getElementById('log-bootstrap'));assert.equal(f.calls.length,0);
        assert.equal(await page.locator('#'+prefix(kind)+'-empty').isVisible(),mode==='empty');assert.equal(await page.getByRole('button',{name:'더 불러오기'}).isVisible(),mode==='cursor');
        if(mode==='error'){
          await page.getByText('작업 기록을 불러오지 못했습니다.',{exact:false}).waitFor();await page.getByRole('button',{name:'조회',exact:true}).click();
          await page.waitForFunction(id=>document.getElementById(id).children.length===2,prefix(kind)+'-list');assert.equal(f.calls.length,1);assert.equal('cursor' in f.calls[0],false);
        }
        assert.deepEqual(f.errors,[]);await page.close();
      }
    }finally{await browser.close();}
  });
  test(`${kind} 초기 데이터도 로그아웃 시 지우며 늦은 추가 조회와 숨은 문서에서 재사용하지 않는다`,async()=>{
    const browser=await chromium.launch({headless:true});try{
      let release;const pending=new Promise(resolve=>release=resolve),page=await browser.newPage();const f=await fixture(page,kind,{reply:async()=>{await pending;return{...data(kind),entries:[row(kind,2)],nextCursor:null};}});
      await page.waitForFunction(()=>!document.getElementById('log-bootstrap'));await page.getByRole('button',{name:'더 불러오기'}).click();
      await page.waitForFunction(id=>document.getElementById(id).getAttribute('aria-busy')==='true',prefix(kind)+'-list');await page.evaluate(()=>document.getElementById('admin-content').hidden=true);release();
      await page.waitForFunction(id=>document.getElementById(id).children.length===0,prefix(kind)+'-list');assert.equal(await page.locator('#'+prefix(kind)+'-more').isVisible(),false);
      const hidden=await browser.newPage(),second=await fixture(hidden,kind,{hidden:true});assert.equal(second.calls.length,0);assert.equal(await hidden.locator('#'+prefix(kind)+'-list').isVisible(),false);assert.deepEqual(f.errors,[]);
    }finally{await browser.close();}
  });
}
