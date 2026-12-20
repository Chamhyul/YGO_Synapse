'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');

// 공개 원본만 읽는 격리 서버. API·인증·사용자 데이터 없이 팔레트 자체를 검사한다.
const root = path.resolve(__dirname, '../public');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml' };
test('현재 팔레트의 토큰·모바일 견본·결과 표시와 기존 간격', async t => {
    const server = http.createServer((req, res) => {
        const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        const file = path.resolve(root, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
        if (!file.startsWith(`${root}${path.sep}`)) { res.writeHead(403).end(); return; }
        fs.readFile(file, (error, data) => {
            res.writeHead(error ? 404 : 200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
            res.end(error ? '' : data);
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = [], forbidden = [], missing = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => { if (response.status() >= 400) missing.push(response.url()); });
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === origin && !/^\/(api\/|__\/|script\.js$|backend\/)/.test(url.pathname)) return route.continue();
        if (url.protocol === 'data:') return route.continue();
        forbidden.push(url.pathname); return route.abort();
    });
    const artifacts = process.env.TEST_ARTIFACT_DIR;
    if (artifacts) fs.mkdirSync(artifacts, { recursive: true });
    try {
        for (const [width, device] of [[1200, 'desktop'], [600, 'desktop'], [390, 'desktop'], [390, 'mobile']]) {
            await page.setViewportSize({ width, height: 900 });
            for (const theme of ['light', 'dark']) for (const category of ['tokens', 'combinations', 'geometry', 'examples', 'measurements']) {
                await t.test(`${width}px ${device} ${theme} ${category}`, async () => {
                    await page.goto(`${origin}/palette/specimen.html?${new URLSearchParams({ theme, device, category, revision: 'palette-check' })}`);
                    await page.locator('[data-palette-group], [data-palette-example]').first().waitFor();
                    await page.evaluate(() => document.fonts.ready);
                    assert.equal(await page.locator('link[rel="stylesheet"]').evaluateAll(nodes => nodes.every(n => n.sheet && new URL(n.href).searchParams.get('palette-revision') === 'palette-check')), true);
                    if (category === 'tokens') {
                        for (const name of ['--theme-005', '--text-004']) assert.equal(await page.locator('[data-palette-code]').filter({ hasText: name }).count(), 1);
                        assert.equal(await page.locator('[data-palette-swatch="text"]').evaluateAll(nodes => nodes.every(n => n.scrollHeight <= n.clientHeight + 1)), true);
                        if (artifacts && width === 1200 && theme === 'light') await page.locator('[data-palette-group]').filter({ has: page.getByRole('heading', { name: '글자', exact: true }) }).screenshot({ path: path.join(artifacts, 'palette-tokens.png') });
                    }
                    if (category === 'combinations') {
                        const surfaces = await page.locator('[data-palette-backdrop-sample]').evaluateAll(nodes =>
                            nodes.map(node => [...node.classList].find(name => /^color-(surface|backdrop)-/.test(name))));
                        assert.deepEqual(surfaces, [
                            'color-surface-000', 'color-surface-001', 'color-surface-002',
                            'color-surface-003', 'color-surface-black', 'color-backdrop-navi',
                        ]);
                        assert.equal(await page.locator('[data-palette-inspection]').evaluateAll(nodes => nodes.every(n => getComputedStyle(n).display === 'block')), true);
                        assert.match(await page.locator('[data-palette-card]').filter({ has: page.locator('.color-backdrop-navi') }).innerText(), /color-mix/);
                    }
                    if (category === 'geometry') assert.deepEqual(await page.locator('[data-palette-stack] > div').evaluateAll(nodes => nodes.slice(1).map(n => n.getBoundingClientRect().top - n.previousElementSibling.getBoundingClientRect().bottom)), [0, 0]);
                    if (category === 'measurements') {
                        assert.equal(await page.locator('.ui-button--sign-in[data-measure]').count(), 1);
                        assert.equal(await page.locator('.theme-toggle[data-measure]').count(), 1);
                        assert.equal(await page.locator('[data-palette-measure-result]').evaluateAll(nodes => nodes.every(n => getComputedStyle(n).display === 'block')), true);
                    }
                    if (category === 'examples') {
                        assert.equal(await page.locator('.catalog-search-summary .help-trigger-icon').count(), 1);
                        assert.equal(await page.locator('.search-detail-help span').innerText(), '사용법');
                        const filters = page.locator('[data-palette-stage="catalog"] .catalog-search-filters');
                        await filters.waitFor({ state: 'visible' });
                        assert.equal(await filters.locator('.catalog-search-chip').count(), 3);
                        assert.equal(await page.locator('.catalog-search-toolbar').evaluate(n => getComputedStyle(n).marginBottom), '16px');
                        assert.equal(await page.locator('.home-resources__panel').evaluate(n => n.getBoundingClientRect().top - n.previousElementSibling.getBoundingClientRect().bottom), 16);
                        assert.equal(await page.locator('.account-card').first().evaluate(n => getComputedStyle(n).marginBottom), width > 600 ? '35px' : '25px');
                        const themeButton = page.locator('.theme-toggle');
                        assert.equal(await themeButton.getAttribute('aria-pressed'), String(theme === 'dark'));
                        await themeButton.click();
                        assert.equal(await themeButton.getAttribute('aria-pressed'), String(theme !== 'dark'));
                        assert.equal(await page.locator('html').evaluate(n => n.classList.contains('dark-mode')), theme === 'dark');
                        const input = page.getByRole(device === 'mobile' ? 'searchbox' : 'textbox', { name: '로컬 예제 카드 검색' });
                        assert.equal(await page.locator('[data-palette-search-list] .item-delete-btn').count(), 3);
                        await input.fill('드래곤');
                        if (device === 'mobile') {
                            assert.equal(await page.locator('.mobile-search__toolbar').evaluate(n => getComputedStyle(n).transform), 'matrix(1, 0, 0, 1, 0, 0)');
                            // 제품의 200ms 접힘·visibility 지연 전환이 끝난 뒤 판정한다.
                            await page.locator('.mobile-search__photo').waitFor({ state: 'hidden' });
                            assert.equal(await page.locator('[data-palette-search-list] .item-delete-btn').count(), 0);
                        }
                        await page.getByRole('button', { name: '예제 검색어 지우기', exact: true }).click();
                        assert.equal(await input.inputValue(), '');
                        const results = page.locator('[data-palette-stage="management-results"]');
                        assert.match(await results.innerText(), /보관 위치 미선택/);
                        await results.getByRole('button', { name: '상세', exact: true }).click();
                        assert.equal(await results.locator('table').isVisible(), true);
                        assert.equal(await results.locator('.ui-result-list').isVisible(), false);
                        assert.equal(await results.locator('tbody tr').count(), 2);
                        assert.equal(await results.locator('th').count(), 7);
                        if (artifacts && width === 390 && device === 'mobile' && theme === 'light') {
                            await page.locator('[data-palette-example="search-input"]').screenshot({ path: path.join(artifacts, 'palette-mobile-search.png') });
                            await results.screenshot({ path: path.join(artifacts, 'palette-results.png') });
                        }
                    }
                });
            }
        }
        await t.test('뷰어 탭 전환과 CSS 다시 읽기', async () => {
            await page.goto(`${origin}/palette/`);
            await page.frameLocator('#light-frame').locator('[data-palette-group]').first().waitFor();
            await page.getByRole('button', { name: '실제 사용 조합', exact: true }).click();
            await page.frameLocator('#light-frame').locator('[data-palette-stage="management-results"]').waitFor();
            const old = await page.locator('#light-frame').getAttribute('src');
            await page.getByRole('button', { name: '현재 CSS 다시 읽기' }).click();
            await page.waitForFunction(oldSrc => document.querySelector('#light-frame').getAttribute('src') !== oldSrc, old);
            await page.frameLocator('#light-frame').locator('[data-palette-stage="management-results"]').waitFor();
            assert.equal(await page.frameLocator('#light-frame').locator('link[rel="stylesheet"]').evaluateAll(nodes => nodes.every(n => new URL(n.href).searchParams.has('palette-revision'))), true);
        });
        assert.deepEqual(errors, []);
        assert.deepEqual(forbidden, []);
        assert.deepEqual(missing, []);
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
});
