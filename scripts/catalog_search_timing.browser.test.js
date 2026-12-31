'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const { measureSearch, observeSearch } = require('./benchmark_catalog_search.cjs');

const test = isolatedBrowserTest();
const css = ['base', 'layout'].map(name => readFileSync('public/styles/' + name + '.css', 'utf8')).join('\n');

// 실제 공통 전환 CSS와 브라우저 fetch를 사용하고 인증·운영 네트워크는 연결하지 않는다.
async function setup(browser, mode) {
    const page = await browser.newPage();
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'https://fixture.test') return route.abort();
        if (url.pathname === '/api/v2/search') return route.fulfill({
            headers: { 'Server-Timing': 'api;dur=7.5, appcheck;dur=1.1' }, json: { success: true }
        });
        return route.fulfill({contentType:'text/html',body:`<!doctype html>
            <style>${css}</style>
            <div id="app-page-home" class="content-section active"><input id="card-search"></div>
            <div id="app-page-search" class="content-section"><section id="result-area"></section></div>`});
    });
    await page.goto('https://fixture.test/');
    await page.evaluate(mode => {
        const input = document.getElementById('card-search');
        const request = suffix => fetch('/api/v2/search?q=' + encodeURIComponent(input.value) + suffix).then(r => r.json());
        let prepared;
        if (mode === 'prepared') input.oninput = () => { prepared = request(''); };
        input.onkeydown = async e => {
            if (e.key !== 'Enter') return;
            if (mode === 'pages') {
                await request('&mode=autocomplete');
                await request('&after=0');
                await request('&after=12');
            } else if (prepared) await prepared;
            const area = document.getElementById('app-page-search');
            const result = document.getElementById('result-area');
            result.innerHTML = '<a class="catalog-search-row" href="#">결과</a>';
            if (mode === 'prepared') result.innerHTML = '<h2 class="search-card__title">상세</h2>';
            document.getElementById('app-page-home').classList.remove('active');
            area.classList.add('active');
        };
    }, mode);
    return page;
}

test('마지막 목록 응답과 전환 단계를 브라우저에서 기록하고 자동완성을 제외한다', async browser => {
    const page = await setup(browser, 'pages');
    const s = await measureSearch(page, '비공개표본');
    assert.equal(s.pages, 2);
    assert.equal(s.result, 'list');
    assert.equal(s.requests[0].check, 'verified');
    assert.equal(s.requests[1].apiMs, 7.5);
    assert.ok(s.firstResponseMs <= s.lastResponseMs && s.lastResponseMs <= s.domMs);
    assert.ok(s.domMs <= s.visibleMs && s.visibleMs <= s.halfMs && s.halfMs <= s.fullMs);
    assert.ok(Math.abs(s.readyToDomMs - (s.domMs - s.lastResponseMs)) < 0.2);
    assert.doesNotMatch(JSON.stringify(s), /비공개표본|fixture\.test|api\/v2/);
    assert.match(await page.locator('#app-page-search').evaluate(e => getComputedStyle(e).transitionDuration), /^0\.4s/);
});

test('Enter 전 응답과 직접 상세 진입을 구분하고 늦은 회수에도 같은 시각을 반환한다', async browser => {
    const page = await setup(browser, 'prepared');
    const query = '합성';
    const probe = await page.evaluateHandle(observeSearch, { query, timeout: 10000 });
    await page.fill('#card-search', query);
    await page.waitForFunction(() => performance.getEntriesByType('resource').some(e => e.initiatorType === 'fetch'));
    await page.press('#card-search', 'Enter');
    const sample = await probe.evaluate(p => p.done);
    assert.equal(sample.result, 'detail');
    assert.equal(sample.prepared, true);
    assert.ok(sample.lastResponseMs < 0);
    assert.equal(sample.readyToDomMs, sample.domMs);
    // 일부러 검증 도구의 회수를 늦춰도 이미 완료한 측정은 변하지 않아야 한다.
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(await probe.evaluate(p => p.done), sample);
    await probe.dispose();
});

test('목록 요청이 없으면 응답 이후 시간을 0으로 오인하지 않는다', async browser => {
    const page = await setup(browser, 'cached');
    const s = await measureSearch(page, '합성');
    assert.equal(s.pages, 0);
    assert.equal(s.lastResponseMs, null);
    assert.equal(s.readyToFullMs, null);
    assert.ok(s.fullMs >= s.domMs);
});
