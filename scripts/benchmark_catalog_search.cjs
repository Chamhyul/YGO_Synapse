'use strict';

// Docker에서 node scripts/benchmark_catalog_search.cjs --production 실행.
// 공개 검색 전용 새 컨텍스트를 사용한다. 검색어·URL·토큰·응답 본문은 출력하지 않는다.
const { chromium } = require('playwright');

// 페이지 내부에서만 실행한다. Playwright가 결과를 회수하는 시각은 사용하지 않는다.
function observeSearch({ query, timeout }) {
    const now = () => performance.now();
    const start = now();
    const resources = [];
    let enter, dom, visible, half, frame, timer, resolve;
    const done = new Promise(r => { resolve = r; });
    const area = document.getElementById('app-page-search');
    const results = document.getElementById('result-area');
    const network = new PerformanceObserver(list => collect(list.getEntries()));
    function collect(entries) {
        for (const entry of entries) {
            if (entry.startTime < start || entry.initiatorType !== 'fetch' || entry.responseStatus >= 400) continue;
            const { pathname, searchParams } = new URL(entry.name);
            if (pathname !== '/api/v2/search' || searchParams.get('q') !== query ||
                ['mode', 'field', 'view'].some(key => searchParams.has(key))) continue;
            resources.push(entry);
        }
    }
    function stop() {
        network.disconnect();
        changes.disconnect();
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('visibilitychange', hidden);
        cancelAnimationFrame(frame);
        clearTimeout(timer);
    }
    function fail(error) {
        stop();
        resolve({ error });
    }
    function hidden() {
        if (document.hidden) fail('background');
    }
    function onKey(event) {
        if (event.key !== 'Enter' || event.isComposing || event.target.id !== 'card-search' ||
            event.target.value.trim() !== query || enter !== undefined) return;
        enter = event.timeStamp;
        changes.observe(area, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    }
    const changes = new MutationObserver(() => {
        if (!area.classList.contains('active')) return;
        const el = Array.from(results.querySelectorAll('.catalog-search-row, .search-card__title, .catalog-search-empty'))
            .find(node => !node.closest('[inert], [hidden], .search-results__pane--leaving'));
        if (!el) return;
        dom = now();
        changes.disconnect();
        frame = requestAnimationFrame(() => inspect(el));
    });
    function inspect(el) {
        if (!el.isConnected || !area.classList.contains('active')) return fail('result-replaced');
        const rect = el.getBoundingClientRect();
        let opacity = 1;
        for (let node = el; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            opacity *= style.visibility === 'visible' ? Number(style.opacity) : 0;
        }
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const time = now();
        if (opacity > 0 && rect.width && rect.height && el.contains(hit)) {
            visible ??= time;
            if (opacity >= 0.5) half ??= time;
            if (opacity >= 0.999 && !area.getAnimations().some(a =>
                a.playState === 'running' && ['opacity', 'grid-template-rows'].includes(a.transitionProperty))) {
                collect(network.takeRecords());
                stop();
                const pages = resources.filter(e => e.responseEnd <= dom).sort((a,b) => a.responseEnd - b.responseEnd);
                const last = pages.at(-1)?.responseEnd;
                const round = value => Math.round(value * 10) / 10;
                const elapsed = t => round(t - enter);
                // 사전 검색이 끝나고 사용자가 Enter를 누르기까지의 대기를 렌더링에 합산하지 않는다.
                const ready = Math.max(enter, last ?? enter);
                const result = el.matches('.catalog-search-row') ? 'list' :
                    el.matches('.search-card__title') ? 'detail' : 'empty';
                return resolve({
                    result, pages: pages.length, prepared: last ? last <= enter : null,
                    requests: pages.map(entry => {
                        const phases = entry.serverTiming || [];
                        const check = phases.find(s => /^appcheck(_(missing|failed|pending|skipped))?$/.test(s.name));
                        return {
                            responseMs: elapsed(entry.responseEnd), durationMs: round(entry.duration),
                            apiMs: phases.find(s => s.name === 'api')?.duration ?? null,
                            check: check?.name === 'appcheck' ? 'verified' : check?.name.slice(9) ?? 'unknown'
                        };
                    }),
                    firstResponseMs: last ? elapsed(pages[0].responseEnd) : null,
                    lastResponseMs: last ? elapsed(last) : null,
                    domMs: elapsed(dom), visibleMs: elapsed(visible), halfMs: elapsed(half), fullMs: elapsed(time),
                    readyToDomMs: last ? round(dom - ready) : null,
                    readyToVisibleMs: last ? round(visible - ready) : null,
                    readyToHalfMs: last ? round(half - ready) : null,
                    readyToFullMs: last ? round(time - ready) : null
                });
            }
        }
        frame = requestAnimationFrame(() => inspect(el));
    }
    network.observe({ type: 'resource' });
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('visibilitychange', hidden);
    timer = setTimeout(() => fail('search-timeout'), timeout);
    hidden();
    return { done, stop };
}

async function measureSearch(page, query, { timeout = 15000 } = {}) {
    const input = page.locator('#card-search');
    await page.waitForFunction(() => {
        const home = document.querySelector('#app-page-home.active');
        const search = document.querySelector('#app-page-search');
        return home && search && getComputedStyle(home).opacity === '1' &&
            getComputedStyle(search).opacity === '0' && !document.querySelector('#result-area .search-results__pane');
    }, null, { timeout });
    const probe = await page.evaluateHandle(observeSearch, { query, timeout });
    try {
        await input.fill(query, { timeout });
        await input.press('Enter', { timeout });
        const sample = await probe.evaluate(p => p.done);
        if (sample.error) throw new Error(sample.error);
        return sample;
    } finally {
        await probe.evaluate(p => p.stop()).catch(() => {});
        await probe.dispose();
    }
}

async function main() {
    if (process.argv.length !== 3 || process.argv[2] !== '--production') {
        console.error('운영 공개 검색 측정은 --production 옵션이 필요합니다.');
        process.exitCode = 1;
        return;
    }
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1440, height: 900 } });
        await page.goto('https://ygo-synapse.web.app/?catalogTiming=1');
        const queries = ['백룡', '백룡', '기사', '마도', '전사', '백룡', '흑룡'];
        const samples = [];
        for (const [index, query] of queries.entries()) {
            if (index) await page.locator('a.app-navi-item[data-page=home]:visible').first().click();
            const sample = await measureSearch(page, query);
            if (!sample.pages || sample.result !== 'list') throw new Error('invalid-sample');
            samples.push(sample);
            console.log(JSON.stringify({ sample: index + 1, ...sample }));
        }
        const median = key => {
            const values = samples.map(s => s[key]).sort((a,b) => a-b);
            const mid = Math.floor(values.length / 2);
            return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
        };
        const keys = ['readyToDomMs', 'readyToVisibleMs', 'readyToHalfMs', 'readyToFullMs'];
        console.log(JSON.stringify({ samples: samples.length, median: Object.fromEntries(keys.map(k => [k, median(k)])) }));
    } finally {
        await browser.close();
    }
}

module.exports = { measureSearch, observeSearch };
if (require.main === module) main().catch(error => {
    console.error(['background','result-replaced','search-timeout','invalid-sample'].includes(error.message)
        ? error.message : '검색 계측을 완료하지 못했습니다.');
    process.exitCode = 1;
});
