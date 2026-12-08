'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { chromium } = require('playwright');

const origin = 'https://synapse.test';
const publicRoot = path.resolve(__dirname, '../public');

test('공개 원본으로 첫 화면을 열 때 Google Identity Services와 SheetJS를 요청하지 않는다', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ serviceWorkers: 'block' });
        const libraryRequests = [];
        const errors = [];
        let environmentRequests = 0;
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if ((url.hostname === 'accounts.google.com' && url.pathname === '/gsi/client')
                || (route.request().resourceType() === 'script' && url.hostname === 'cdn.sheetjs.com')) {
                libraryRequests.push(url.href);
            }
            if (url.origin !== origin) return route.abort();
            if (url.pathname === '/api/v2/environment') {
                environmentRequests++;
                return route.fulfill({ json: { environment: 'demo', authMode: 'demo' } });
            }
            const asset = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
            const file = path.resolve(publicRoot, `.${asset}`);
            if (!file.startsWith(`${publicRoot}${path.sep}`) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
                return route.fulfill({ status: 404 });
            }
            return route.fulfill({ path: file });
        });
        await page.goto(origin);
        await page.waitForFunction(() => window.isAuthInitialized && !document.body.classList.contains('no-transition'), undefined, { timeout: 5000 });
        assert.equal(environmentRequests, 1);
        assert.deepEqual(libraryRequests, []);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
});
