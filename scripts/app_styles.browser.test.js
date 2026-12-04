'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, devices } = require('playwright');

test('모바일 광고의 숨김과 즉시 이동·등록 버튼의 전환을 유지한다', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ ...devices['Pixel 7'], javaScriptEnabled: false });
        const origin = 'https://app.test';
        const root = path.resolve(__dirname, '../public');
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === '/') return route.fulfill({ path: path.join(root, 'index.html') });
            if (!/\.(?:css|woff2?)$/.test(url.pathname)) return route.abort();
            return route.fulfill({ path: path.join(root, url.pathname) });
        });
        await page.goto(origin);
        await page.evaluate(() => document.documentElement.classList.add('is-mobile-device'));
        const property = (selector, name) => page.locator(selector).evaluate(
            (node, name) => getComputedStyle(node).getPropertyValue(name), name
        );
        const ad = page.locator('#mobile-anchor-ad');
        assert.equal(await ad.evaluate(node => node.hidden), true);
        assert.equal(await property('#mobile-anchor-ad', 'display'), 'none');
        await ad.evaluate(node => { node.hidden = false; });
        assert.equal(await property('#mobile-anchor-ad', 'display'), 'flex');
        await page.locator('#mobile-search-overlay').evaluate(node => node.classList.add('active'));
        assert.equal(await property('#mobile-anchor-ad', 'display'), 'none');

        const addButton = '.manage-registration-add__input-row > .add-page-row-btn';
        const quantity = '.manage-registration-add__quantity';
        assert.equal(await property('#app-search-masthead', 'transition-property'), 'none');
        assert.match(await property(addButton, 'transition-duration'), /\b0\.2s\b/);
        assert.equal(await property(quantity, 'transition-property'), 'none');
        await page.locator('.desktop-add-dashed-card-container.manage-registration-add')
            .evaluate(node => node.classList.add('is-expanded'));
        assert.equal(await property(quantity, 'transition-property'), 'grid-template-columns, opacity, visibility');
        assert.equal(await property(quantity, 'transition-delay'), '0s, 0s, 0.2s');
        await page.evaluate(() => document.body.classList.remove('no-transition'));
        assert.match(await property('#app-search-masthead', 'transition-duration'), /\b0\.4s\b/);
    } finally {
        await browser.close();
    }
});
