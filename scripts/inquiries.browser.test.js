'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const test = isolatedBrowserTest({headless:true,args:['--no-sandbox']});

async function settings(browser, width, preview = false) {
    const mobile=width===390;
    const page=await browser.newPage({locale:'ko-KR',viewport:{width,height:850},isMobile:mobile,
        ...(mobile?{userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'}:{})});
    page.setDefaultTimeout(5000);
    if (preview) await page.addInitScript(() => {
        document.addEventListener('readystatechange', () => document.documentElement.setAttribute('data-inquiries-disabled', ''));
    });
    const root=path.resolve('public');
    await page.route('**/*',route=>{
        const url=new URL(route.request().url());
        const file=path.join(root,url.pathname==='/demo'?'index.html':url.pathname);
        if (url.origin!=='https://localhost' || !file.startsWith(root+path.sep) ||
            !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
        return route.fulfill({path:file});
    });
    await page.goto('https://localhost/demo#settings');
    await page.waitForFunction(()=>window.AppBackend?.inventoryState.phase==='ready');
    return page;
}

for (const width of [390,1280]) test('5005 문의 디자인과 클릭 시 무동작 '+width, async browser => {
    const page = await settings(browser, width, true);
    await page.evaluate(() => {
        document.querySelector('.onboarding-btn-skip')?.click();
        window.calls = 0;
        YgoInquiries.connect({uid:'local'}, 'admin', true, () => { window.calls++; });
    });
    assert.ok(await page.isEnabled('#support-open'));
    assert.doesNotMatch(await page.textContent('#support-section'), /로컬에서는/);
    await page.click('#support-open');
    await page.fill('#support-message', '디자인 확인');
    await page.click('#support-form [type="submit"]');
    assert.ok(await page.isVisible('#support-form'));
    assert.equal(await page.inputValue('#support-message'), '디자인 확인');
    assert.equal(await page.textContent('#support-result'), '');
    assert.equal(await page.evaluate(() => window.calls), 0);
    await page.click('#support-form header button');
    await page.waitForSelector('#support-form', {state:'hidden'});

    await page.goto('about:blank');
    const admin = fs.readFileSync('functions/templates/admin/home.html','utf8');
    const inbox = admin.match(/<section id="inquiries"[^]*?<\/section>/)[0];
    await page.setContent('<html data-inquiries-disabled><body><div id="admin-content" data-admin-uid="staff">' + inbox + '</div></body></html>');
    await page.evaluate(() => { window.calls = 0; window.fetch = () => { window.calls++; }; });
    await page.addScriptTag({path:'public/admin-inquiries.js'});
    const before = await page.innerText('#inquiries');
    assert.match(before, /확인됨/);
    for (const selector of ['#inbox-all', '#inbox-refresh', '#inbox-items button', '#inbox-more']) {
        assert.ok(await page.isEnabled(selector));
        await page.click(selector);
    }
    assert.ok(await page.isChecked('#inbox-all'));
    assert.equal(await page.innerText('#inquiries'), before);
    assert.equal(await page.evaluate(() => window.calls), 0);
});

for (const width of [390,1280]) test('문의 작성·알림·운영진 확인 '+width, async browser=>{
    const mobile=width===390;
    const page=await settings(browser, width);
    await page.evaluate(()=>{
        document.querySelector('.onboarding-btn-skip')?.click();
        window.mockRequest=async message=>{
            if (!message) return {pending:true};
            window.submitted=message;
            return {success:true};
        };
        YgoInquiries.connect({uid:'local'},'none',false,mockRequest);
    });
    const input=page.locator('#support-message');
    assert.equal(await input.isVisible(),false);
    await page.click('#support-open');
    await page.waitForSelector('#support-form.ui-overlay--'+(mobile?'sheet':'modal'));
    await page.waitForFunction(()=>document.activeElement.id==='support-message');
    assert.ok((await input.boundingBox()).height >= 120);
    await input.fill('문의 연습');
    await page.click('#support-form header button');
    await page.waitForSelector('#support-form',{state:'hidden'});
    assert.equal(await page.evaluate(()=>document.activeElement.id),'support-open');
    await page.click('#support-open');
    assert.equal(await input.inputValue(),'문의 연습');
    assert.equal(await page.textContent('#support-count'),'5 / 2,000자');
    await page.click('#support-form [type=submit]');
    assert.equal(await page.evaluate(()=>window.submitted),undefined);
    assert.equal(await input.inputValue(),'문의 연습');
    assert.match(await page.textContent('#support-result'),/전송되지 않습니다/);
    await page.evaluate(()=>YgoInquiries.connect({uid:'member'},'none',true,mockRequest));
    assert.equal(await input.inputValue(),'');
    assert.equal(await page.isVisible('#inquiry-badge'),false);
    await page.waitForSelector('#support-form',{state:'hidden'});
    await page.click('#support-open');
    await input.fill('   ');
    assert.equal(await page.isDisabled('#support-form [type=submit]'),true);
    await input.fill('  문의 내용  ');
    await page.click('#support-form [type=submit]');
    assert.equal(await page.evaluate(()=>window.submitted),'문의 내용');
    assert.equal(await input.inputValue(),'');
    assert.ok((await input.boundingBox()).width<=width);
    await page.evaluate(()=>{
        YgoInquiries.connect({uid:'staff'},'owner',true,mockRequest);
        document.getElementById('noti-badge').hidden=false;
    });
    const yellow=await page.locator('#inquiry-badge').boundingBox();
    const red=await page.locator('#noti-badge').boundingBox();
    assert.ok(yellow.x+yellow.width<=red.x);
    await page.evaluate(async ()=>{
        let resolve;
        const pending=new Promise(done=>{ resolve=done; });
        YgoInquiries.connect({uid:'admin'},'admin',true,()=>pending);
        YgoInquiries.reset();
        YgoInquiries.connect({uid:'member'},'none',true,mockRequest);
        resolve({pending:true});
        await pending;
    });
    assert.equal(await page.isVisible('#inquiry-badge'),false);

    await page.goto('about:blank');
    const admin=fs.readFileSync('functions/templates/admin/home.html','utf8');
    await page.setContent('<div id="admin-content" data-admin-uid="staff">'+admin.match(/<section id="inquiries"[^]*?<\/section>/)[0]+'</div>');
    await page.addStyleTag({path:'public/styles/admin-home.css'});
    await page.evaluate(()=>{
        const auth={currentUser:{uid:'staff',getIdToken:async()=>'fixture'},onAuthStateChanged:f=>f()};
        window.proofs=[];
        const appCheck=()=>({activate(){window.activations=(window.activations||0)+1;},getToken:async()=>({token:'synthetic-check'})});
        appCheck.ReCaptchaEnterpriseProvider=class {};
        window.firebase={auth:()=>auth,appCheck};
        const item={id:'1',nickname:'합성 회원',message:'<img src=x>\n문의',createdAt:'2026-12-17T16:00:00Z'};
        window.fetch=async(url,options)=>{
            window.proofs.push([options.method,options.headers['X-Firebase-AppCheck'],options.headers.Authorization]);
            if (options.body && JSON.parse(options.body).id==='1') item.confirmedAt=item.createdAt;
            return Response.json({success:true,items:item.confirmedAt&&!url.includes('filter=all')?[]:[item],more:false});
        };
    });
    await page.addScriptTag({path:'public/admin-inquiries.js'});
    assert.equal(await page.textContent('#inbox-items p'),'<img src=x>\n문의');
    assert.equal(await page.locator('#inbox-items img').count(),0);
    await page.click('#inbox-items button');
    await page.waitForFunction(()=>!document.querySelector('#inbox-items article'));
    await page.check('#inbox-all');
    await page.waitForSelector('#inbox-items article');
    assert.match(await page.textContent('#inbox-items'),/확인됨/);
    assert.equal(await page.evaluate(()=>window.activations),1);
    const proofs=await page.evaluate(()=>window.proofs);
    assert.equal(proofs.filter(([method])=>method==='POST').length,1);
    for(const [,proof,identity] of proofs)assert.deepEqual([proof,identity],['synthetic-check','Bearer fixture']);
});
