'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fulfillTestWebAsset } = require('../../docker/offline-web-assets.cjs');

function logFixture(name, record, defaults) {
 const origin = 'http://' + name + '.test';
 return async function fixture(page, { reply, hidden = false } = {}) {
  const calls=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
  const html=fs.readFileSync(`functions/templates/admin/${name}.html`,'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,s=>/src="\/admin-logs\.js/.test(s)?s:'').replace(/(<div id="admin-content"[^>]*?) hidden>/,hidden?'$1 hidden>':'$1 data-admin-uid="synthetic-owner" data-admin-role="owner">').replace('id="admin-login" class="admin-login"','id="admin-login" class="admin-login" hidden');
  await page.route('**/*',async route=>{
   if(await fulfillTestWebAsset(route))return;
   const url=new URL(route.request().url());if(url.origin!==origin)return route.abort();
   if(url.pathname==='/admin/' + name)return route.fulfill({contentType:'text/html',body:html});
   if(url.pathname==='/admin/api/' + name){
    calls.push(Object.fromEntries(url.searchParams));assert.equal(route.request().method(),'GET');
    const response=reply?await reply(calls.length,url):{entries:[record()],nextCursor:null};
    return route.fulfill({status:response.status||200,json:{success:true,...defaults,...response}}).catch(()=>{});
   }
   if(!/^\/(styles\/|admin-logs\.js)/.test(url.pathname))return route.fulfill({status:404});
   const file=path.join(process.cwd(),'public',url.pathname);return route.fulfill({contentType:file.endsWith('.css')?'text/css':'text/javascript',body:fs.readFileSync(file)});
  });
  await page.goto(origin+'/admin/' + name);return{calls,errors};
 };
}

async function checkLogLayout(page, fallback, label) {
  const dir=process.env.TEST_ARTIFACT_DIR||fallback;fs.mkdirSync(dir,{recursive:true});
  for(const theme of ['light','dark'])for(const width of [1440,768,390,320]){
   await page.setViewportSize({width,height:width<500?844:1000});await page.evaluate(({theme,width})=>{document.documentElement.classList.toggle('dark-mode',theme==='dark');document.documentElement.classList.toggle('is-mobile-device',width<500);},{theme,width});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,theme+'/'+width);
   assert.deepEqual(await page.locator('main :is(select,button,summary)').evaluateAll(nodes=>nodes.filter(el=>{const r=el.getBoundingClientRect();return r.width&&r.height&&(r.left<-.5||r.right>innerWidth+.5);}).map(el=>el.id)),[]);
   if(width===1440||width===390)await page.screenshot({path:path.join(dir,`${label}-${theme}-${width}.png`),fullPage:true});
  }
}

module.exports = { logFixture, checkLogLayout };
