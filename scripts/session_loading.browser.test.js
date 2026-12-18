'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { devices } = require('playwright');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const test = isolatedBrowserTest({ headless:true, args:['--no-sandbox'] });

async function openInventory(page, mode) {
    const root = path.resolve(__dirname,'../public');
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        const file = path.join(root,url.pathname === '/demo' ? 'index.html' : url.pathname);
        if (url.origin !== 'https://localhost' || !file.startsWith(root+path.sep) ||
            !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
        return route.fulfill({path:file});
    });
    await page.goto('https://localhost/demo#inventory/' + mode);
    await page.waitForFunction(() => window.AppBackend?.inventoryState.phase === 'ready');
    await page.evaluate(() => document.fonts.ready);
}

test('보유 목록 미리보기는 150ms 머문 뒤 발급하고 스크롤과 이탈 시 취소한다', async browser => {
    const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    await openInventory(page, 'list');
    await page.locator('#inventory-scroll-area').waitFor({state:'visible'});
    await page.clock.install({time:new Date('2026-12-18T00:00:00Z')});
    await page.clock.pauseAt(new Date('2026-12-18T00:00:01Z'));
    await page.evaluate(() => {
        window.AppBackend = {...AppBackend, inventoryArtworkUrl:cid => '/api/v2/artwork-sources/' + cid + '.webp'};
        inventoryGridState.filteredData = Array.from({length:50}, (_, i) =>
            ['카드', 'TEST'+i, 'N', 1, '보관함', '기본', String(i+1), 'item'+i]);
        renderInventoryListTable();
        window.signals = [];
        const original = window.fetch;
        window.fetch = (url, options) => {
            if (url !== '/api/v2/artwork-urls') return original(url, options);
            signals.push(options.signal);
            return new Promise((resolve,reject) => {
                options.signal.addEventListener('abort', () => reject(options.signal.reason), {once:true});
            });
        };
    });
    const cell = page.locator('#inventory-grid-body td[data-artwork-url]').first();
    const box = await cell.boundingBox();
    const hover = () => page.mouse.move(box.x + box.width/2, box.y + box.height/2);
    const status = () => page.evaluate(() => signals.map(signal => signal.aborted));
    const scroll = () => page.evaluate(() => document.getElementById('inventory-scroll-area').dispatchEvent(new Event('scroll')));
    await hover();
    await page.clock.runFor(149);
    assert.deepEqual(await status(), []);
    await page.mouse.move(1,1);
    await page.clock.runFor(200);
    assert.deepEqual(await status(), []);
    await hover();
    await page.clock.runFor(100);
    await scroll();
    await page.clock.runFor(149);
    assert.deepEqual(await status(), []);
    await page.clock.runFor(1);
    assert.deepEqual(await status(), [false]);
    await scroll();
    assert.deepEqual(await status(), [true]);
    await page.mouse.move(1,1);
    await cell.focus();
    await page.clock.runFor(150);
    assert.deepEqual(await status(), [true,false]);
    await page.keyboard.press('Escape');
    assert.deepEqual(await status(), [true,true]);
    assert.equal(await page.locator('#inventory-illustration-tooltip').isVisible(), false);
});

for (const width of [390,1280]) test(`세션 로딩 중 통계 행과 요약 카드 정렬 유지 (${width}px)`, async browser => {
    const page = await browser.newPage({viewport:{width,height:850},isMobile:width < 600,reducedMotion:'reduce'});
    await openInventory(page, 'dashboard');
    const result = await page.evaluate(() => {
        const value = document.getElementById('inv-total-cards');
        const measure = selector => Array.from(document.querySelectorAll(selector), node => {
            const {x,y,height,right} = node.getBoundingClientRect();
            return [node.matches('.stat-name') ? x : right, y+height/2, height];
        });
        renderSessionLoading(true);
        const skeleton = measure('.stat-placeholder .stat-item > span');
        const height = value.parentElement.offsetHeight;
        const style = getComputedStyle(value,'::before');
        const shape = [style.width,style.height,style.borderRadius,style.animationName];
        renderSessionLoading(false);
        updateTotals();
        for (const id of ['inv-location-stats','inv-rarity-stats']) {
            renderDashboardStatList(id,[['바인더',15],['덱',8],['기타',2]],'종');
        }
        return {skeleton,shape,height,loadedHeight:value.parentElement.offsetHeight,
            rows:measure('[data-stat-content] .stat-item > span')};
    });
    assert.deepEqual(result.shape,['80px','32px','8px','none']);
    assert.ok(result.height > 0);
    assert.equal(result.height,result.loadedHeight);
    assert.equal(result.skeleton.length,12);
    assert.deepEqual(result.skeleton,result.rows);
});

for (const width of [320,390,1280]) test(`목록 스켈레톤은 표의 열과 수량 정렬을 유지한다 (${width}px)`, async browser => {
    const mobile = width < 600;
    const page = await browser.newPage({
        ...(mobile ? devices['iPhone 13'] : {}),
        viewport:{width,height:850},reducedMotion:'reduce'
    });
    await openInventory(page, 'list');
    await page.locator('#inventory-scroll-area').waitFor({state:'visible',timeout:5000});
    const result = await page.evaluate(() => {
        const table = document.querySelector('.inventory-table');
        const measure = selector => Array.from(table.querySelectorAll(selector))
            .filter(cell => cell.offsetWidth)
            .map(cell => {
                const {x,y,width,height} = cell.getBoundingClientRect();
                return [x,y,width,height];
            });
        renderInventoryBatch(true,{filteredData:Array(6).fill(['카드','AB','N',2,'덱','기본']),displayLimit:6});
        const status = document.getElementById('grid-status-area');
        status.hidden = false;
        renderSessionLoading(true);
        const cells = measure('.inventory-placeholder td');
        const header = measure('th');
        const busy = table.tHead.inert && !status.offsetHeight && !measure('#inventory-grid-body td').length;
        const centered = Array.from(table.querySelectorAll('.inventory-placeholder td:nth-child(4)')).every(td => {
            const cell = td.getBoundingClientRect();
            const bar = td.firstElementChild.getBoundingClientRect();
            return bar.width > 0 && Math.abs(cell.x + cell.width/2 - bar.x - bar.width/2) < .1;
        });
        renderSessionLoading(false);
        return {cells,header,busy,centered,rows:measure('#inventory-grid-body td'),loadedHeader:measure('th'),
            restored:!table.tHead.inert && status.offsetHeight > 0 && !measure('.inventory-placeholder td').length};
    });
    assert.ok(result.busy && result.restored && result.centered);
    assert.equal(result.cells.length,6*(mobile ? 4 : 6));
    assert.deepEqual(result.header,result.loadedHeader);
    assert.deepEqual(result.cells,result.rows);
});
