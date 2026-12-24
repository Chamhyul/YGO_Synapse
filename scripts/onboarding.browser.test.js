'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const test = isolatedBrowserTest({ headless:true, args:['--no-sandbox'] });

async function openDemo(page) {
    const root = path.resolve(__dirname,'../public');
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        const file = path.join(root,url.pathname === '/demo' ? 'index.html' : url.pathname);
        if (url.origin !== 'https://localhost' || !file.startsWith(root+path.sep) ||
            !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
        return route.fulfill({path:file});
    });
    await page.goto('https://localhost/demo#inventory');
    await page.waitForFunction(() => window.AppBackend?.inventoryState.phase === 'ready');
    await page.evaluate(() => selectRegion('ko'));
}

test('데스크톱 온보딩은 데모 초기값을 사용하고 자동 위치와 판본 버튼을 벗어나지 않는다', async browser => {
    const page = await browser.newPage({viewport:{width:1280,height:800}});
    await openDemo(page);
    const result = await page.evaluate(async () => {
        applyTheme('dark');
        const find = selector => document.querySelector(selector);
        const next = () => find('.onboarding-btn-next').click();
        const frame = () => new Promise(resolve=>requestAnimationFrame(resolve));
        // 체험 세션에만 한 장을 더해 초기 예시와 실제 목록이 구분되는지 확인한다.
        const row = AppBackend.getLocationRows()[0];
        await AppBackend.request('addCards',{}, {rows:[row.slice(0,7)]});
        const before = JSON.stringify(AppBackend.getLocationRows());
        const beforeTotal = AppBackend.getLocationRows().reduce((n,r)=>n+r[3],0);
        const original = find('#inventory-mode-forms');
        await OnboardingManager.start('inventory',true);
        const hasHighlight = () => Boolean(find('#onboarding-holes-container rect'));
        const highlights = [hasHighlight()];
        next();
        highlights.push(hasHighlight());
        find('.onboarding-btn-prev').click();
        await frame();
        highlights.push(hasHighlight());
        const totals = ['#inv-total-cards','#inv-kind-cards'].map(id=>find(id).textContent);
        const places = [...find('#inv-location-stats [data-stat-content]').querySelectorAll('.stat-cnt')].map(n=>n.textContent);
        for (let i=1;i<ONBOARDING_STEPS.inventory.length;i++) next();
        const filtered = [...find('#inventory-grid-body').rows].map(r=>[r.cells[3].textContent,r.cells[4].textContent]);
        OnboardingManager.stop();
        const restoredInventory = original === find('#inventory-mode-forms');
        const checks = [];
        for (const [mode,step,selector] of [
            ['add',3,'#manage-auto-loc-container'],
            ['location',7,'#stock-rows .stock-printing button']
        ]) {
            await switchToMode(mode,true);
            await frame();
            await frame();
            const draft = find('#auto-location-input');
            draft.value = '작성 중';
            await OnboardingManager.start(mode,true);
            for (let i=1;i<step;i++) next();
            const started = performance.now();
            let covered = true, inside = true;
            do {
                await frame();
                const hole = find('#onboarding-holes-container rect');
                const get = key => Number(hole.getAttribute(key));
                const x = get('x'), y = get('y'), right = x+get('width'), bottom = y+get('height');
                const target = find(selector);
                const box = target.getBoundingClientRect();
                const tip = find('.onboarding-tooltip').getBoundingClientRect();
                covered &&= box.width>0 && box.height>0 && x<=box.left && y<=box.top &&
                    right>=box.right && bottom>=box.bottom &&
                    (tip.top>=bottom || tip.bottom<=y || tip.left>=right || tip.right<=x);
                if (mode === 'location') {
                    const printing = target.closest('.stock-printing').getBoundingClientRect();
                    inside &&= y>printing.top && bottom<printing.bottom;
                }
            } while (performance.now()-started < 350);
            OnboardingManager.stop();
            checks.push({mode,covered,inside,restored:draft===find('#auto-location-input') && draft.value==='작성 중'});
        }
        return {highlights,totals,places,checks,beforeTotal,filtered,restoredInventory,unchanged:before===JSON.stringify(AppBackend.getLocationRows())};
    });
    assert.deepEqual(result.highlights,[false,true,false]);
    assert.equal(result.beforeTotal,22);
    assert.deepEqual(result.filtered,[['1','컬렉션 바인더'],['3','푸른 눈 덱']]);
    assert.deepEqual(result.totals,['21','10']);
    assert.deepEqual(result.places,['10','3','3']);
    assert.ok(result.restoredInventory && result.unchanged);
    for (const check of result.checks) assert.deepEqual(check,{mode:check.mode,covered:true,inside:true,restored:true});
});

for (const mobile of [false,true]) {
    test((mobile?'모바일':'데스크톱')+' 카드 검색은 이름과 번호만 한 영역으로 강조한다', async browser => {
        const page = await browser.newPage(mobile ? require('playwright').devices['iPhone 13'] : {viewport:{width:1280,height:720}});
        await openDemo(page);
        for (const mode of ['add','move','discard']) {
            const checks = await page.evaluate(async mode => {
                const find = s => document.querySelector(s);
                const settle = () => new Promise(resolve => setTimeout(resolve,350));
                await switchToMode(mode,true);
                await settle();
                await OnboardingManager.start(mode,true);
                const next = () => find('.onboarding-btn-next').click();
                for (let i=1;i<(mode==='add'?5:3);i++) next();
                const mobile = getActiveViewMode()==='mobile-card';
                const root = mobile ? find('#sheet-fields-container') : getOnboardingTarget('card');
                const box = (key,grouped) => root.querySelector('[data-field="'+key+'"]')
                    .closest(mobile&&grouped?'.sheet-form-field':'.custom-select-wrapper').getBoundingClientRect();
                const check = async grouped => {
                    await settle();
                    const holes = document.querySelectorAll('#onboarding-holes-container rect');
                    const get = key => Number(holes[0].getAttribute(key));
                    const x=get('x'), y=get('y'), right=x+get('width'), bottom=y+get('height');
                    const a=box(grouped?'name':'no',grouped), b=box('no',grouped);
                    const tip=find('.onboarding-tooltip').getBoundingClientRect();
                    return holes.length===1 && a.width>0 && b.width>0 &&
                        x<=a.left && x>=a.left-7 && y<=a.top && y>=a.top-7 &&
                        right>=b.right && right<=b.right+7 && bottom>=b.bottom && bottom<=b.bottom+7 &&
                        y>=0 && bottom<=innerHeight && (tip.top>=bottom || tip.bottom<=y || tip.left>=right || tip.right<=x);
                };
                const grouped = await check(true);
                next();
                const single = await check(false);
                find('.onboarding-btn-prev').click();
                const back = await check(true);
                OnboardingManager.stop();
                return {mobile,grouped,single,back};
            },mode);
            assert.deepEqual(checks,{mobile,grouped:true,single:true,back:true},mode);
        }
    });
}

for (const mobile of [false,true]) {
    test((mobile?'모바일':'데스크톱')+' 온보딩은 이전 선택을 분리하고 결과 확인 후 원본을 복원한다', async browser => {
        const page = await browser.newPage(mobile ? require('playwright').devices['iPhone 13'] : {viewport:{width:1280,height:720}});
        await openDemo(page);
        const result = await page.evaluate(async () => {
            const q = s => document.querySelector(s);
            const next = () => q('.onboarding-btn-next').click();
            const wait = () => new Promise(resolve=>setTimeout(resolve,360));
            const initial = JSON.stringify(AppBackend.getLocationRows());
            const original = q('#stock-popup'), progress = q('#sheet-card-progress');
            q('#stock-delete').setAttribute('aria-pressed','true');
            q('#stock-delete').classList.add('color-text-theme');
            q('#stock-destination').parentElement.hidden = true;
            q('#stock-sheet-to').closest('.sheet-form-field').hidden = true;
            progress.textContent = '2 / 2';
            const states = [], results = [], counters = [];
            for (const mode of ['location','add','move','discard','inventory']) {
                await switchToMode(mode,true);
                await wait();
                await OnboardingManager.start(mode,true);
                for (const [i,[key,,,phase]] of ONBOARDING_STEPS[mode].entries()) {
                    if (i) next();
                    if (phase?.startsWith('stock-')) {
                        const selected = [...document.querySelectorAll('#stock-actions [aria-pressed="true"]')];
                        const destination = q(getActiveViewMode()==='mobile-card'?'#stock-sheet-to':'#stock-target-input');
                        states.push([selected.map(n=>n.id),destination.offsetWidth>0,q('#stock-art-input').value]);
                    }
                    if (key==='@search') counters.push(q('#sheet-card-progress').textContent);
                    if (phase==='result') {
                        const message = q('#onboarding-instruction').textContent;
                        q('.onboarding-btn-prev').click();
                        next();
                        results.push([q('.onboarding-center [data-result-status]').textContent,message===q('#onboarding-instruction').textContent,message.match(/\d+장/g)]);
                    }
                    if (key==='@rows') {
                        const hole = q('#onboarding-holes-container rect');
                        const [first,second] = [...q('#inventory-grid-body').rows]
                            .filter(row => row.cells[1].textContent === 'GPC1-KR002')
                            .map(row => row.getBoundingClientRect());
                        const y = Number(hole.getAttribute('y'));
                        if (y>first.top || y<first.top-7 || y+Number(hole.getAttribute('height'))<second.bottom) throw Error('위치 두 행 강조 실패');
                    }
                }
                OnboardingManager.stop();
            }
            return {states,results,counters,restored:initial===JSON.stringify(AppBackend.getLocationRows()) &&
                q('#stock-popup')===original && q('#stock-delete').getAttribute('aria-pressed')==='true' &&
                q('#sheet-card-progress')===progress && progress.textContent==='2 / 2' && !q('[data-onboarding-sample]')};
        });
        assert.deepEqual(result.states,['list','move','delete'].map(action=>[['stock-'+action],action==='move','한글판 3rd']));
        assert.deepEqual(result.counters,Array(3).fill(mobile?'1 / 1':'2 / 2'));
        assert.deepEqual(result.results,[
            ['총 1종 · 2장 등록',true,['2장','3장','3장']],
            ['총 1종 · 1장 이동',true,['1장','2장','2장']],
            ['총 1종 · 1장 제거',true,['1장','1장','2장']]
        ]);
        assert.ok(result.restored);
    });
}

for (const mobile of [false,true]) {
    test((mobile?'모바일':'데스크톱')+' 비로그인 사용법은 수동으로 열리고 계정 저장 확인 후 임시 기록을 지운다', async browser => {
        const page = await browser.newPage(mobile ? require('playwright').devices['iPhone 13'] : {viewport:{width:1280,height:720}});
        page.setDefaultTimeout(5000);
        const root = path.resolve(__dirname,'../public');
        const key = 'ygo_onboarding_done:pending-guest';
        const read = () => page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
        let release;
        const hold = new Promise(resolve=>{ release=resolve; });
        const patches = [];
        await page.addInitScript(()=>{
            const app = {name:'[DEFAULT]',options:{}};
            const auth = {currentUser:null,onAuthStateChanged(fn){ this.notify=fn; queueMicrotask(()=>fn(null)); }};
            window.firebase = {apps:[app],app:()=>app,auth:()=>auth,appCheck:()=>({activate(){},getToken:async()=>({token:'synthetic'})})};
            firebase.appCheck.ReCaptchaEnterpriseProvider = class {};
            window.testLogin = () => {
                auth.currentUser = {uid:'test-owner',providerData:[],getIdToken:async()=>'synthetic',getIdTokenResult:async()=>({claims:{}})};
                auth.notify(auth.currentUser);
            };
        });
        await page.route('**/*',async route=>{
            const url = new URL(route.request().url());
            if (url.origin!=='https://localhost') return route.abort();
            if (url.pathname==='/api/v2/environment') return route.fulfill({json:{environment:'local',authMode:'firebase'}});
            if (url.pathname==='/api/v2/registration') return route.fulfill({json:{success:true,registered:true,initialData:{
                success:true,practiceOnboarding:true,profile:{userId:'test-owner',nickname:'테스트',revision:'1'},
                items:[],locations:[],generation:'1',preferences:{onboarding:{home:false,inventory:true}}
            }}});
            if (url.pathname==='/api/v2/preferences') {
                const patch=route.request().postDataJSON();
                if (patch.onboarding) { patches.push(patch.onboarding); await hold; }
                return route.fulfill({json:{success:true,preferences:patch}});
            }
            const file=path.join(root,['/', '/manage'].includes(url.pathname)?'index.html':url.pathname);
            return file.startsWith(root+path.sep) && fs.statSync(file,{throwIfNoEntry:false})?.isFile()
                ? route.fulfill({path:file}) : route.abort();
        });
        await page.goto('https://localhost/');
        await page.waitForFunction(()=>window.isAuthInitialized);
        const home = page.locator(mobile?'.onboarding-mobile-help':'.search-header-row .help-trigger-btn');
        const finish = async () => {
            await page.locator('.onboarding-btn-next').waitFor();
            await page.evaluate(()=>{
                for (const step of ONBOARDING_STEPS[UIStore.mode]) document.querySelector('.onboarding-btn-next').click();
            });
        };
        await home.click();
        await page.locator('.onboarding-btn-skip').click();
        assert.equal(await read(),null);
        await home.click();
        const before = await page.evaluate(()=>Date.now());
        await finish();
        const after = await page.evaluate(()=>Date.now());
        const {expiresAt} = (await read()).home;
        assert.ok(expiresAt >= before + 3600000 && expiresAt <= after + 3600000);
        assert.ok(await page.locator('#home-unauth-content').isVisible());
        await page.evaluate(()=>switchToMode('location',true));
        await page.waitForTimeout(600);
        assert.equal(await page.locator('.onboarding-tooltip').count(),0);
        await page.locator('#manage-common-footer .help-trigger-btn').click();
        await finish();
        assert.ok(await page.locator('#manage-location-login').isVisible());
        assert.deepEqual(Object.keys(await read()).sort(),['home','location']);
        assert.equal(page.url(), 'https://localhost/manage?tab=location');
        await page.reload();
        await page.waitForFunction(()=>window.isAuthInitialized && UIStore.mode === 'location');
        const saving = page.waitForRequest(r=>r.url().endsWith('/preferences') && r.postDataJSON()?.onboarding);
        await page.evaluate(()=>testLogin());
        try {
            await saving;
            await page.waitForTimeout(450);
            assert.equal(await page.locator('.onboarding-tooltip').count(),0);
            assert.equal((await read()).location.owner,'test-owner');
            assert.deepEqual(patches,[{home:true,location:true,inventory:true}]);
        } finally { release(); }
        await page.waitForFunction(k=>localStorage.getItem(k)===null,key);
        assert.equal(await page.evaluate(()=>OnboardingManager.isPageDone('location')),true);
    });
}

for (const mobile of [false, true]) {
    test((mobile ? '모바일' : 'PC') + ' 검색 사용법은 전환 패널과 함께 이동하고 예시와 중복되지 않는다', async browser => {
        const page = await browser.newPage(mobile
            ? require('playwright').devices['iPhone 13']
            : { viewport: { width: 1280, height: 800 } });
        page.setDefaultTimeout(6000);
        await openDemo(page);
        await page.evaluate(() => {
            const items = AppBackend.getLocationRows().map(row => ({
                name: row[0], number: row[1], cid: row[6], nameMatch: true
            }));
            const state = { type: 'broad', query: '카드', items };
            SearchNavigation.showCatalog(state, mount => renderCatalogResults(state, mount), { instant: true });
        });
        const search = page.locator('#app-page-search');
        const help = search.getByRole('button', { name: '카드 검색 사용법' });
        const active = search.locator('.search-results__pane:not([inert])');
        const waitForRest = () => page.waitForFunction(() => !document.querySelector('#result-area.is-transitioning'));
        const checkTour = async () => {
            await help.click();
            await page.locator('.onboarding-btn-next').waitFor();
            assert.equal(await search.locator('.help-trigger-btn:visible').count(), 1);
            await page.locator('.onboarding-btn-skip').click();
            await help.waitFor();
            assert.equal(await help.count(), 1);
        };
        await active.locator('.catalog-search-summary button').waitFor();
        assert.equal(await help.locator('span').count(), 0);
        await checkTour();
        const transition = await page.evaluate(() => {
            document.querySelector('.catalog-search-row').click();
            const area = document.getElementById('result-area');
            const pane = area.querySelector('[data-search-view="target"]:not([inert])');
            return { y: area.getBoundingClientRect().top, moving: area.classList.contains('is-transitioning'),
                hasHelp: !!pane?.querySelector('.search-detail-help') };
        });
        assert.ok(transition.moving && transition.hasHelp);
        await waitForRest();
        assert.equal((await page.locator('#result-area').boundingBox()).y, transition.y);
        assert.equal(await help.locator('span').innerText(), '사용법');
        const card = await active.locator('.search-card').boundingBox();
        const button = await help.boundingBox();
        assert.equal(card.y - button.y - button.height, 4);
        await checkTour();
        await active.locator('.search-results__back').click();
        await active.locator('.catalog-search-summary').waitFor();
        await waitForRest();
        assert.equal(await help.count(), 1);
        assert.equal(await help.locator('span').count(), 0);
        for (const error of [false, true]) {
            await page.evaluate(error => {
                const state = { type: 'broad', query: '없음', items: [], error };
                SearchNavigation.showCatalog(state, mount => renderCatalogResults(state, mount), { instant: true });
            }, error);
            assert.equal(await help.count(), 1);
            assert.equal(await help.locator('span').count(), 0);
        }
        await page.evaluate(() => renderTargetByCid('4007', null, true));
        await active.locator('.search-detail-help').waitFor();
        assert.equal(await help.count(), 1);
        assert.equal(await active.locator('.search-results__back').count(), 0);
        await checkTour();
    });
}

test('등록 확장 영역을 전환하는 동안 등록 버튼을 숨기고 접으면 복원한다', async browser => {
    const page = await browser.newPage({viewport:{width:1280,height:800}});
    await openDemo(page);
    await page.evaluate(()=>switchToMode('add',true));
    const submit = page.locator('#manage-primary-btn');
    await submit.waitFor();
    const buttons = page.locator('.desktop-cards-wrapper .manage-registration-options > button');
    for (let i=0; i<3; i++) {
        await buttons.nth(i).click();
        assert.equal(await submit.isVisible(),false);
        assert.equal(await page.locator('#manage-common-footer [data-help-mode]').isVisible(),true);
    }
    await buttons.last().click();
    await submit.waitFor();
});

for (const mobile of [false,true]) {
    test((mobile?'모바일':'PC')+' 사용법은 실제 사진·조회·상세 화면에 데모만 표시하고 역순으로 복원한다', async browser => {
        const page = await browser.newPage(mobile ? require('playwright').devices['iPhone 13'] : {viewport:{width:1280,height:800}});
        const errors = [];
        page.on('pageerror', e=>errors.push(e.message));
        await openDemo(page);
        const unexpected = [];
        await page.route('**/api/v2/**',route=>{
            const request = route.request();
            const path = new URL(request.url()).pathname;
            if (path === '/api/v2/artwork-urls') return route.fulfill({json:{
                validFor:300, urls:request.postDataJSON().paths.map(value=>value+'?expires=123')
            }});
            if (path.startsWith('/api/v2/artwork-sources/')) return route.fulfill({
                contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>'
            });
            unexpected.push(path);
            return route.abort();
        });
        const result = await page.evaluate(async mobile=>{
            const q = s=>document.querySelector(s);
            const check = (ok, label)=>{ if (!ok) throw Error(label); };
            const wait = ms=>new Promise(resolve=>setTimeout(resolve,ms));
            const before = JSON.stringify(AppBackend.getLocationRows());
            const original = q('#registration-lookup-sheet');
            for (const mode of ['add','search']) {
                if (mode==='add') await switchToMode(mode,true);
                else {
                    const state = {type:'broad',query:'원래 검색',items:[]};
                    SearchNavigation.showCatalog(state,mount=>renderCatalogResults(state,mount),{instant:true});
                }
                await wait(400);
                const url = location.href;
                const oldPane = q('#result-area').firstElementChild;
                await OnboardingManager.start(mode,true);
                const steps = ONBOARDING_STEPS[mode];
                for (const direction of [1,-1]) {
                    for(let i=direction===1?1:steps.length-2; i>=0 && i<steps.length; i+=direction) {
                        q(direction===1?'.onboarding-btn-next':'.onboarding-btn-prev').click();
                        const [key,,,phase] = steps[i];
                        check(OnboardingManager.isActive(), mode+' '+i);
                        if (mode==='search') {
                            const panes = [...document.querySelectorAll('#app-page-search .search-results__pane')].filter(el=>el.offsetWidth);
                            check(panes.length===1 && panes[0].dataset.searchView===(phase?'target':'broad'),'검색 목록·상세 중복');
                            if (phase==='stats') {
                                check(panes[0].querySelector('.search-results__back') && panes[0].textContent.includes('높은 공격력'),'카드 상세');
                                check(panes[0].querySelector('.target-inventory-section .owned-card'),'상세 보유 정보');
                            }
                        }
                        if (key!=='@lookup') continue;
                        await wait(150);
                        const panel = mobile ? q('.ui-overlay.active:not([hidden]) .onboarding-panel') : q('[data-onboarding-sample] [data-registration-pane]');
                        check(panel?.offsetWidth,phase+' 패널');
                        const action = panel.querySelector('[data-analyze],[data-finish],[data-lookup-add]');
                        const style = getComputedStyle(action);
                        const primary = getComputedStyle(q('#manage-primary-btn'));
                        for (const prop of ['height','paddingInline','fontSize','fontWeight','lineHeight','borderRadius']) {
                            check(style[prop]===primary[prop],phase+' 등록 버튼과 '+prop+' 일치');
                        }
                        check(style.letterSpacing===primary.letterSpacing,phase+' 버튼 자간');
                        check(getComputedStyle(action.querySelector('span')).marginInlineEnd===getComputedStyle(q('#manage-primary-btn span')).marginInlineEnd,phase+' 끝 자간 보정');
                        if (phase==='regions') check(action.textContent==='분석','사진 등록 분석 문구');
                        if (phase==='regions' || phase==='photo') {
                            const regions = phase==='regions';
                            check(panel.querySelector('.photo-preview img').naturalWidth===700,'사진 원본');
                            if (regions) {
                                check(panel.querySelectorAll('[data-region-id]').length===2 && panel.querySelector('[data-analyze]'),'카드 테두리');
                            } else {
                                const choices = [...panel.querySelectorAll('.photo-candidate-image[data-cid]')];
                                check(choices.map(el=>el.dataset.cid).join(',')==='4007,7734,12998','백룡 인식 후보 순서');
                                check(choices.every(el=>el.querySelector('img')?.naturalWidth),'후보 이미지');
                                check(panel.querySelector('.photo-candidate.selected [data-cid="4007"] img')?.naturalWidth,'백룡 선택');
                                check(panel.querySelector('[data-finish]') && panel.querySelector('[data-manual-option],[data-mobile-manual-option]'),'직접 입력과 추가');
                            }
                            const target=panel.querySelector(regions?'.photo-preview':'.photo-candidate-content').getBoundingClientRect();
                            const tip=q('.onboarding-tooltip').getBoundingClientRect();
                            check(target.top>=0 && target.bottom<=innerHeight+1 && (target.bottom<=tip.top || target.top>=tip.bottom || target.right<=tip.left || target.left>=tip.right), phase+' 강조 가림');
                        } else {
                            check(!panel.querySelector('[data-lookup-add]').disabled,'추가 버튼');
                            check(phase==='pack' ? panel.querySelector('.registration-lookup__pack-detail').innerText.includes('10') :
                                panel.querySelector('.registration-lookup__status').textContent==='푸른 눈 덱','조회 결과');
                        }
                    }
                }
                OnboardingManager.stop();
                check(location.href===url && q('#result-area').firstElementChild===oldPane,'경로와 검색 원본');
            }
            return before===JSON.stringify(AppBackend.getLocationRows()) && original===q('#registration-lookup-sheet') &&
                !q('[data-onboarding-sample],#photo-registration-sheet');
        },mobile);
        assert.ok(result);
        assert.deepEqual(errors,[]);
        assert.deepEqual(unexpected,[]);
    });
}

for (const mobile of [false, true]) test(`데모 사진 등록은 두 카드의 실제 후보를 따로 선택하고 목록에 추가한다 (${mobile?'모바일':'PC'})`, async browser => {
    const page = await browser.newPage(mobile ? require('playwright').devices['iPhone 13'] : {viewport:{width:1440,height:900}});
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await openDemo(page);
    const unexpected = [];
    await page.route('**/api/v2/**', route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === '/api/v2/artwork-urls') return route.fulfill({json:{
            validFor:300, urls:request.postDataJSON().paths.map(value=>value+'?expires=123')
        }});
        if (path.startsWith('/api/v2/artwork-sources/')) return route.fulfill({
            contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>'
        });
        unexpected.push(path);
        return route.abort();
    });
    await page.evaluate(()=>switchToMode('add',true));
    const open = page.locator(mobile ? '[onclick="openPhotoRegistration()"]' : '[onclick*="openInline(\'photo\'"]');
    await open.click();
    const upload = page.getByRole('button', {name:'예시 불러오기',exact:true});
    assert.equal(await page.locator('.photo-upload-panel [data-photo-file]').count(),0);
    await upload.click();
    await page.locator('.photo-detection-loading').waitFor();
    await page.locator('[data-replace]').click();
    await upload.click();
    await page.locator('[data-analyze]').waitFor();
    assert.equal(await page.locator('[data-region-id]').count(),2);
    const choices = () => page.locator('.photo-candidate-image[data-cid]').evaluateAll(items=>items.map(i=>i.dataset.cid));
    const selected = () => page.locator('.photo-candidate.selected [data-cid]').getAttribute('data-cid');
    await page.locator('[data-analyze]').click();
    await page.locator('.photo-detection-loading').waitFor();
    await page.locator('[data-candidate="0"]').waitFor();
    assert.deepEqual(await choices(),['4007','7734','12998']);
    assert.equal(await selected(),'4007');
    const dimensions = await page.locator('.photo-editor-content').evaluate(panel => {
        const art = panel.querySelector('[data-candidate] .photo-candidate-image');
        const pencil = panel.querySelector('.photo-manual-candidate .photo-candidate-image');
        const size = el => [el.offsetWidth, el.offsetHeight];
        return {art:size(art), pencil:size(pencil), font:parseFloat(getComputedStyle(pencil.querySelector('i')).fontSize)};
    });
    assert.deepEqual(dimensions.pencil, dimensions.art);
    assert.ok(Math.abs(dimensions.font - Math.min(...dimensions.art)*0.64) < 1);
    await page.locator('[data-region-previous]:visible').first().click();
    assert.deepEqual(await choices(),['4041','14554','9010']);
    await page.locator('[data-candidate="1"]').click();
    assert.equal(await selected(),'14554');
    await page.locator('[data-region-next]:visible').first().click();
    assert.equal(await selected(),'4007');
    await page.locator('[data-region-previous]:visible').first().click();
    assert.equal(await selected(),'14554');
    await page.locator('[data-candidate="0"]').click();
    assert.equal(await selected(),'4041');
    await page.locator('[data-previous]').click();
    await page.locator('[data-edit-region]').first().click();
    await page.locator('[data-analyze]').click();
    await page.locator('[data-candidate="0"]').waitFor();
    assert.equal(await selected(),'4041');
    assert.deepEqual(unexpected,[]);
    await page.locator('[data-finish]').click();
    const list = mobile ? '#mobile-cards-list-general' : '#desktop-cards-list-general';
    await page.waitForFunction(list=>document.querySelectorAll(list+' [data-field="name"]').length>=2,list);
    assert.deepEqual(await page.locator(list+' [data-field="name"]').evaluateAll(items=>items.map(i=>i.value)),['블랙 매지션','푸른 눈의 백룡']);
    assert.deepEqual(errors,[]);
});
