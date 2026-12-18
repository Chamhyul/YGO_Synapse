'use strict';
// 합성 자료로 외형만 검증한다. 인증·운영 API는 실행하지 않는다.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const {fulfillTestWebAsset} = require('../docker/offline-web-assets.cjs');
const origin = 'http://admin-layout.test';
const pages = ['home','notices','cards','settings','server-logs','admin-logs','overframes'];
const {captureScreenshot} = require('./fixtures/browser-test.cjs');
async function fixture(page, name) {
    const html = fs.readFileSync(`functions/templates/admin/${name}.html`,'utf8')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'')
        .replace(/(<div id="admin-content"[^>]*?) hidden>/,'$1>')
        .replace('id="admin-login" class="admin-login"','id="admin-login" class="admin-login" hidden');
    await page.route('**/*',async route => {
        if (await fulfillTestWebAsset(route)) return;
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/admin') return route.fulfill({contentType:'text/html',body:html});
        if (name==='overframes' && url.pathname==='/admin/api/overframes') {
            const cases=[1,2].map(id=>({id:String(id),name:'합성 검수 카드 '+id,cid:id,ciid:1,locale:'ko',
                packs:[],decision:{status:'pending',revision:0},reason:id===1?'noCandidate':'dedicated',candidates:[]}));
            const image='data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
            cases[1].decision={status:'confirmed',revision:0,target:'2'};
            cases[1].candidates.push({id:'2',current:true,ciid:1,locale:'ko',image,score:{inliers:309,total:315,tiles:14,median:.98,lower:.92}});
            cases.push({...cases[0],id:'3',name:'합성 보류',reason:'weak',decision:{status:'held',revision:1}});
            cases.push({...cases[0],id:'4',name:'합성 추천',reason:'match',recommended:'normal',
                candidates:[{id:'normal',ciid:2,locale:'ko',image}]});
            if(route.request().method()==='POST') {
                const body=route.request().postDataJSON();
                if(body.artwork) {
                    assert.equal(body.id,'1');
                    assert.equal(body.status,'confirmed');
                    assert.equal(body.target,null);
                    assert.equal(body.revision,1);
                    assert.match(body.artwork,/^data:image\/png;base64,/);
                    const upload={id:'upload:1',uploaded:true,image:body.artwork};
                    return route.fulfill({json:{item:{...cases[0],candidates:[upload],decision:{status:'confirmed',revision:2,target:upload.id,upload}}}});
                }
                assert.deepEqual(body,{id:'1',revision:0,status:'needsArtwork',target:null});
                return route.fulfill({json:{item:{...cases[0],decision:{...body,revision:1}}}});
            }
            return route.fulfill({json:{cases,canUpload:true}});
        }
        if (!url.pathname.startsWith('/styles/')) return route.fulfill({status:404});
        return route.fulfill({contentType:'text/css',body:fs.readFileSync(path.join('public',url.pathname))});
    });
    await page.goto(origin + '/admin');
    if (name==='overframes') {
        await page.addScriptTag({path:'public/admin-overframes.js'});
        await page.locator('#overframe-list button[aria-current="true"]').waitFor();
    }
    await page.evaluate(name => {
        document.querySelector('#admin-settings').hidden = false;
        document.querySelector('#admin-account').textContent = '합성 관리자 · 소유자';
        document.querySelectorAll('fieldset,input').forEach(el => el.disabled = false);
        const text = (id,value) => {const el=document.getElementById(id);if(el)el.textContent=value;};
        text('notice-environment','운영 공지를 조회하고 편집합니다.');
        text('notice-status','공지 3개를 불러왔습니다.');
        if(name==='home') {
            ['admin-traffic-activeUsers','admin-traffic-sessions','admin-traffic-screenPageViews'].forEach((key,i) => text(key,[128,194,326][i]));
            text('admin-error-count','2'); text('admin-error-groups','1');
            text('admin-traffic-status','합성 검증 자료입니다.');
            text('membership-csv-current','현재 회원 42명 · 합성 검증 자료');
            text('admin-errors-status','최근 24시간 오류 2건 · 합성 검증 자료');
            document.querySelector('#admin-traffic-chart').innerHTML='<title>합성 방문 추이</title><path class="admin-home-chart-grid" d="M30 40H680M30 100H680M30 160H680"/><polyline class="admin-home-chart-line" points="30,150 138,120 246,134 354,68 462,90 570,44 680,58"/>';
        }
        if(name==='notices') {
            document.querySelector('#notice-list').innerHTML = ['서비스 업데이트 안내','카드 데이터 갱신 안내','정기 점검 안내'].map((s,i)=>`<li><button class="ui-button ${i===0?'color-tint-theme':'color-type004'} shape-rounded003 admin-home-record-link" aria-pressed="${i===0}"><span>${i+1}</span><span><span>${s}</span><span>2026.10.18 · ${i===0?'상단 고정':'일반 공지'}</span></span></button></li>`).join('');
            document.querySelector('#notice-new').disabled=false;
            document.querySelector('#notice-title').value='서비스 업데이트 안내';
            document.querySelector('#notice-body').innerHTML='<div class="tiptap" contenteditable="true"><h2>서비스 업데이트</h2><p>더 편리한 서비스를 위해 화면을 정리했습니다.</p><ul><li>공지 목록과 편집 영역을 개선했습니다.</li><li>기존 기능은 동일하게 사용할 수 있습니다.</li></ul><p>이 내용은 외형 확인용 합성 공지입니다.</p></div>';
        }
        if(name==='settings') {
            document.querySelector('#admin-accounts-list').innerHTML=['합성 소유자','합성 운영 계정'].map((s,i)=>`<li><button class="ui-button color-type004 shape-rounded003 admin-account-row"><span>${s}</span><span>sample-${i}@example.invalid</span><span>${i===0?'소유자':'관리자'}</span></button></li>`).join('');
            text('admin-accounts-status','관리자 계정 2개 · 합성 검증 자료');
        }
        if(name==='cards') {
            document.querySelector('#cards-results').innerHTML='<li><button class="ui-button color-navi shape-rounded003 admin-cards-result" aria-pressed="true"><span>합성 검증 카드</span><small>CID 100 · TEST-001</small></button></li>';
            document.querySelector('#cards-editor').hidden=false;
            document.querySelector('#cards-common').innerHTML='<label>카드 종류<input class="ui-input--filled color-surface-000 shape-rounded003" value="Monster"></label><label>공격력<input class="ui-input--filled color-surface-000 shape-rounded003" value="2500"></label>';
            document.querySelector('#cards-localized').innerHTML='<label class="admin-cards-field--wide">카드명<input class="ui-input--filled color-surface-000 shape-rounded003" value="합성 검증 카드"></label><label class="admin-cards-field--wide">텍스트<textarea class="color-surface-000 shape-rounded003" rows="5">이 내용은 외형 확인용 합성 카드입니다.</textarea></label>';
            document.querySelector('#cards-locale').innerHTML='<option>한국어</option>';
            text('cards-select-help','');text('cards-identity','CID 100 · 합성 검증 자료');text('cards-count','1개');text('cards-dirty','변경 없음');text('cards-empty','');text('cards-status','카드 1개를 조회했습니다.');
        }
    },name);
    await page.evaluate(() => document.fonts.ready);
}
test('관리자 7개 문서의 테마·화면 폭·정렬·세그먼트·확대 글꼴을 검증한다',async()=>{
    const browser=await chromium.launch({headless:true});
    try {
        for(const name of pages) {
            const page=await browser.newPage({viewport:{width:1440,height:1000}});
            await fixture(page,name);
            for(const theme of ['light','dark']) {
                await page.evaluate(dark=>document.documentElement.classList.toggle('dark-mode',dark),theme==='dark');
                assert.equal(await page.locator('html').evaluate(el=>getComputedStyle(el).colorScheme),theme);
                const wrongColor=await page.locator('main .ui-input--filled').evaluateAll(nodes=>nodes
                    .filter(el=>el.getClientRects().length && getComputedStyle(el).color!==getComputedStyle(document.body).color)
                    .map(el=>el.id || el.tagName));
                assert.deepEqual(wrongColor,[],`${name}/${theme}: 입력·선택창의 본문색`);
                if(name==='home') {
                    const options=page.locator('[data-trend-days]');
                    for (const option of await options.all()) {
                        await option.hover();
                        const colors=await option.evaluate(el=>{
                            const sample=document.createElement('span');
                            sample.style.color=el.getAttribute('aria-pressed')==='true'?'var(--theme-002)':'var(--text-000)';
                            document.body.append(sample);
                            const expected=getComputedStyle(sample).color;
                            sample.remove();
                            return {expected,actual:getComputedStyle(el).color,background:getComputedStyle(el).backgroundColor};
                        });
                        assert.equal(colors.actual,colors.expected);
                        assert.equal(colors.background,'rgba(0, 0, 0, 0)');
                    }
                    await page.mouse.move(0,0);
                }
                if(name==='overframes') {
                    const confirm=page.locator('#overframe-confirm');
                    assert.ok(await confirm.isDisabled());
                    assert.equal(await confirm.evaluate(el=>getComputedStyle(el).opacity),'1');
                    assert.equal(await page.locator('#overframe-list button:not([aria-current])').evaluate(el=>getComputedStyle(el).color===getComputedStyle(document.body).color),true);
                }
                for(const width of [1440,1024,768,390,320]) {
                    await page.setViewportSize({width,height:width<500?844:1000});
                    await page.evaluate(mobile=>document.documentElement.classList.toggle('is-mobile-device',mobile),width<500);
                    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`${name}/${theme}/${width}: 가로 넘침`);
                    const overflowing=await page.locator('main :is(input,select,textarea,button,a), .admin-header :is(button,a), .admin-bottom-nav a').evaluateAll(nodes=>nodes.filter(el=>{
                        const rect=el.getBoundingClientRect();return rect.width && rect.height && (rect.left<-.5 || rect.right>innerWidth+.5);
                    }).map(el=>el.id || el.className));
                    assert.deepEqual(overflowing,[],`${name}/${theme}/${width}: 가려진 조작 요소`);
                    const layout=await page.evaluate(()=>{
                        const rect=el=>el.getBoundingClientRect();
                        const main=rect(document.querySelector('main')), header=rect(document.querySelector('.admin-header'));
                        return {main:main.x,header:header.x};
                    });
                    assert.ok(Math.abs(layout.main-layout.header)<1,`${name}: 헤더와 본문 외곽 정렬`);
                    if(width===1440 && ['notices','settings','cards'].includes(name)) {
                        const tops=await page.locator(name==='notices'?'.admin-notices-layout .admin-home-section-heading h2':name==='settings'?'.admin-settings-grid .admin-home-section-heading h2':'.admin-cards-layout .admin-home-section-heading h2').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().top));
                        assert.ok(Math.max(...tops)-Math.min(...tops)<1,`${name}: 나란한 패널 제목 기준선`);
                    }
                    if(width===1440||width===390)await captureScreenshot(page,'/tmp/admin-layout',`${name}-${theme}-${width}.png`,{fullPage:true});
                }
            }
            for(const size of ['150%','200%']) {
                await page.evaluate(size=>document.documentElement.style.fontSize=size,size);
                assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`${name}: 글꼴 ${size}`);
                assert.deepEqual(await page.locator('main :is(input,select,textarea,button), .admin-header :is(button,a)').evaluateAll(nodes=>nodes.filter(el=>{const r=el.getBoundingClientRect();return r.width&&r.height&&(r.left<-.5||r.right>innerWidth+.5);}).map(el=>el.id||el.className)),[],`${name}: 글꼴 ${size} 조작 요소 경계`);
            }
            if(name==='home') {
                await page.evaluate(()=>document.documentElement.style.fontSize='');
                const options=page.locator('[data-trend-days]');
                const first=await options.nth(0).boundingBox(),second=await options.nth(1).boundingBox();
                assert.ok(first.height>=44 && Math.abs(first.width-second.width)<1 && Math.abs(first.y-second.y)<1,'기간 선택의 크기와 기준선');
                await options.nth(1).evaluate(el=>{el.setAttribute('aria-pressed','true');el.previousElementSibling.setAttribute('aria-pressed','false');});
                assert.equal(await page.locator('.ui-segment__indicator').evaluate(el=>getComputedStyle(el).transform),'matrix(1, 0, 0, 1, 64, 0)');
            }
            if(name==='overframes') {
                assert.equal(await page.locator('#overframe-filter').inputValue(),'unresolved');
                assert.equal(await page.locator('#overframe-count').textContent(),'2개');
                assert.match(await page.locator('#overframe-list').textContent(),/합성 보류/);
                await page.locator('#overframe-filter').selectOption('');
                assert.equal(await page.locator('#overframe-count').textContent(),'4개');
                await page.locator('#overframe-reason').selectOption('dedicated');
                assert.equal(await page.locator('#overframe-count').textContent(),'1개');
                assert.match(await page.locator('#overframe-score').textContent(),/309\/315/);
                await page.locator('#overframe-reason').selectOption('noCandidate');
                assert.ok(await page.locator('#overframe-confirm').isDisabled());
                assert.ok(await page.locator('#overframe-chosen-empty').isVisible());
                await page.locator('#overframe-needs-artwork').click();
                await page.locator('#overframe-detail-status').filter({hasText:'전용 이미지 필요'}).waitFor({timeout:3000});
                await page.locator('#overframe-filter').selectOption('needsArtwork');
                assert.equal(await page.locator('#overframe-count').textContent(),'1개');
                const png=await page.evaluate(()=>document.createElement('canvas').toDataURL());
                const choose=async()=>{
                    await page.locator('#overframe-file').setInputFiles({name:'art.png',mimeType:'image/png',buffer:Buffer.from(png.split(',')[1],'base64')});
                    await page.locator('#overframe-confirm').filter({hasText:'업로드 및 확정'}).waitFor({timeout:3000});
                    assert.equal(await page.locator('#overframe-chosen img').getAttribute('src'),png);
                    assert.ok(await page.locator('#overframe-hold').isDisabled());
                };
                await choose();
                await page.locator('#overframe-clear').click();
                assert.ok(await page.locator('#overframe-confirm').isDisabled());
                await choose();
                await page.locator('#overframe-confirm').click();
                await page.locator('#overframe-result').filter({hasText:'업로드하고 확정'}).waitFor({timeout:3000});
                assert.equal(await page.locator('#overframe-count').textContent(),'0개');
                assert.ok(await page.locator('#overframe-workspace').isHidden());
                await page.locator('#overframe-filter').selectOption('confirmed');
                assert.equal(await page.locator('#overframe-chosen img').getAttribute('src'),png);
                assert.equal(await page.locator('#overframe-target').inputValue(),'upload:1');
            }
            await page.close();
        }
    } finally {await browser.close();}
});

test('일러스트 검수에서 미해결·자동 매칭·대기를 분리하고 판본과 후보를 대조해 확정한다', async()=>{
    const browser=await chromium.launch({headless:true});
    try {
        for(const mobile of [false,true]) for(const cloud of [false,true]) {
            const page=await browser.newPage({viewport:mobile?{width:375,height:810}:{width:1280,height:960},
                ...(mobile?{userAgent:'iPhone Mobile',isMobile:true}:{})});
            const failures=[];
            page.on('pageerror',error=>failures.push(error.message));
            await fixture(page,'overframes');
            const image='data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
            const first={id:'asset:a',asset:{},provider:'hd-arts',image,width:624,height:624,best:true,
                similarity:{corr:.98,edge:.93,local:.91,lower:.82}};
            const second={...first,id:'asset:b',provider:'master-duel',width:512,height:512,best:false};
            const item={id:'12345:ko:3',cid:'12345',locale:'ko',ciid:3,name:'검수용 일반판',packs:[],image,
                decision:{status:'pending',revision:0},snapshot:'snapshot',shape:'ordinary',intake:'review',
                candidates:[first,second],reason:'local_difference',regions:[24,25]};
            const cases=[item,{...item,id:'12345:ko:4',ciid:4,name:'자동 추천',intake:'matched',reason:'unique_match',recommended:first.id},
                {...item,id:'12345:ko:5',ciid:5,name:'대기 중',intake:'waiting',reason:'reference_unavailable',image:null},
                {...item,id:'12345:ko:6',ciid:6,name:'전용 그림',of:true,frame:image,frames:[image],reason:'dedicated_possible',candidates:[]}];
            let posted;
            const monitor={cloud,interval:21600000,nextAt:Date.now()+21600000,lastSuccessAt:Date.now(),history:[{
                startedAt:Date.now()-60000,finishedAt:Date.now(),status:'success',scanned:4009,details:30,
                failedDetails:0,collected:28,compared:20,new:29,missing:0,changed:0,matched:0,review:1,waiting:28,
                retry:8,pending:0,collectionBacklog:0,matchBacklog:0,sourceErrors:{'master-duel/HTTP_404':8},
            }]};
            await page.route('**/admin/api/overframes',route=>{
                if(route.request().method()==='GET') return route.fulfill({json:{cases,canUpload:true,canPublish:true,monitor,
                    environment:cloud?'production':'local'}});
                posted=route.request().postDataJSON();
                return route.fulfill({json:{item:{...item,applied:true,decision:{...posted,revision:1}}}});
            });
            const get=name=>page.locator('#overframe-'+name);
            await get('refresh').click();
            await get('detail-title').filter({hasText:item.name}).waitFor({timeout:3000});
            assert.equal(await get('run-status').textContent(),'완료');
            assert.match(await get('run-schedule').textContent(),/6시간마다/);
            assert.match(await get('summary').textContent(),/발매판 대기 1/);
            await get('run-details').locator('summary').click();
            assert.ok(await get('run-history').isVisible());
            assert.match(await get('run-history').textContent(),/Master Duel.*404.*8판본/);
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
            monitor.stale=true;
            await get('refresh').click();
            await get('run-status').filter({hasText:'확인 필요'}).waitFor({timeout:3000});
            assert.match(await get('run-alert').textContent(),cloud?/Cloud Run/:/Docker/);
            assert.equal(await get('count').textContent(),'2개');
            assert.ok(await get('chip').isHidden());
            assert.match(await get('analysis').textContent(),/부분 형태 차이.*3, 5/);
            assert.match(await get('score').textContent(),/윤곽 0.930/);
            assert.equal(await get('target').inputValue(),first.id);
            await get('kind').selectOption('of');
            assert.equal(await get('count').textContent(),'1개');
            assert.ok(await get('frame').isVisible());
            assert.ok(await get('confirm').isDisabled());
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
            await get('kind').selectOption('');
            for(const state of ['auto','waiting']){
                await get('filter').selectOption(state);
                assert.equal(await get('count').textContent(),'1개');
                assert.equal(await get('detail-status').textContent(),state==='auto'?'자동 매칭':'수집·비교 대기');
            }
            await get('filter').selectOption('unresolved');
            await get('reason').selectOption('job-local_difference');
            await get('target').selectOption(second.id);
            await get('confirm').click();
            await get('result').filter({hasText:'확정'}).waitFor({timeout:3000});
            assert.match(await get('result').textContent(),cloud?/운영 서비스에 반영/:/5005에 반영/);
            assert.match(await get('environment').textContent(),/검색·등록·보유/);
            assert.deepEqual(posted,{id:item.id,status:'confirmed',revision:0,target:second.id,snapshot:item.snapshot});
            assert.equal(await get('count').textContent(),'0개');
            assert.deepEqual(failures,[]);
            await page.close();
        }
    } finally {await browser.close();}
});
