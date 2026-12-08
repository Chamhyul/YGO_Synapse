'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { chromium, devices } = require('playwright');

const origin = 'https://synapse.test';
const publicRoot = path.resolve(__dirname, '../public');

async function openPublicApp(page, onRequest = () => {}) {
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        onRequest(url, route.request().resourceType());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/api/v2/environment') {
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
}

test('공개 원본으로 첫 화면을 열 때 Google Identity Services와 SheetJS를 요청하지 않는다', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ serviceWorkers: 'block' });
        const libraryRequests = [];
        const errors = [];
        let environmentRequests = 0;
        page.on('pageerror', error => errors.push(error.message));
        await openPublicApp(page, (url, resourceType) => {
            if ((url.hostname === 'accounts.google.com' && url.pathname === '/gsi/client')
                || (resourceType === 'script' && url.hostname === 'cdn.sheetjs.com')) {
                libraryRequests.push(url.href);
            }
            if (url.origin === origin && url.pathname === '/api/v2/environment') environmentRequests++;
        });
        assert.equal(environmentRequests, 1);
        assert.deepEqual(libraryRequests, []);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
});

test('설정 계정 카드는 로그인 상태에 따라 안내와 연결 버튼을 갱신한다', async t => {
    const browser = await chromium.launch();
    try {
        for (const [name, options, theme] of [
            ['데스크톱 라이트', { viewport: { width: 1280, height: 800 } }, 'light'],
            ['모바일 다크', devices['iPhone 13'], 'dark'],
        ]) {
            await t.test(name, async () => {
                const page = await browser.newPage({ ...options, serviceWorkers: 'block' });
                try {
                    await openPublicApp(page);
                    await page.evaluate(theme => applyTheme(theme), theme);
                    const navigation = options.isMobile ? 'mobile' : 'sidebar';
                    await page.locator(`.app-navi-item--${navigation}[data-mode="settings"]`).click();
                    const card = page.getByRole('region', { name: '계정 정보' });
                    const guide = card.getByRole('heading', { name: '로그인이 필요합니다' });
                    const signIn = card.getByRole('button', { name: '로그인하기' });
                    const google = page.locator('#google-link-btn');
                    const twitter = page.locator('#twitter-link-btn');
                    await guide.waitFor({ state: 'visible' });
                    assert.equal(await card.getByRole('button', { name: '로그아웃' }).count(), 0);
                    const avatar = card.locator('.user-avatar-area');
                    const guestAvatar = await avatar.boundingBox();
                    const disabledBackground = await avatar.evaluate(node => getComputedStyle(node).backgroundColor);
                    for (const button of [google, twitter]) {
                        assert.equal(await button.isVisible(), true);
                        assert.equal(await button.isDisabled(), true);
                        assert.equal(await button.evaluate(node => getComputedStyle(node).backgroundColor), disabledBackground);
                    }

                    await signIn.click();
                    await page.getByRole('dialog', { name: '로그인' }).waitFor({ state: 'visible' });
                    await page.evaluate(() => {
                        getAppModal(document.getElementById('auth-modal')).close();
                        UserStore.user = { uid: 'fixture', providerData: [{ providerId: 'google.com' }] };
                        updateUserInfoCard(UserStore.user, { Nickname: '테스트 사용자' });
                        renderLinkedAccounts(UserStore.user);
                    });
                    await card.getByText('테스트 사용자', { exact: true }).waitFor({ state: 'visible' });
                    const signedInAvatar = await avatar.boundingBox();
                    assert.equal(signedInAvatar.x, guestAvatar.x);
                    assert.equal(signedInAvatar.width, guestAvatar.width);
                    assert.equal(await signIn.count(), 0);
                    assert.equal(await twitter.isDisabled(), true);
                    assert.equal(await twitter.evaluate(node => getComputedStyle(node).backgroundColor), disabledBackground);
                    await page.locator('#google-link-container').hover();
                    await google.waitFor({ state: 'visible' });
                    assert.equal(await google.isDisabled(), true);
                    assert.equal(await google.evaluate(node => getComputedStyle(node).backgroundColor), disabledBackground);
                    assert.equal(await page.locator('#settings-delete-account').isDisabled(), true);

                    await page.evaluate(() => {
                        window.AppBackend = { ...AppBackend, capabilities: { ...AppBackend.capabilities, accountLinking: true } };
                        renderLinkedAccounts(UserStore.user);
                    });
                    assert.equal(await twitter.isEnabled(), true);
                    assert.equal(await google.isDisabled(), true);
                    await page.evaluate(() => {
                        UserStore.user.providerData.push({ providerId: 'twitter.com' });
                        renderLinkedAccounts(UserStore.user);
                    });
                    assert.equal(await google.isEnabled(), true);
                    assert.equal(await google.textContent(), '연결 끊기');

                    await page.evaluate(() => applyServiceAuthState(null));
                    await guide.waitFor({ state: 'visible' });
                    assert.equal(await card.getByText('테스트 사용자', { exact: true }).count(), 0);
                    await page.locator('#google-link-container .link-status-label').waitFor({ state: 'hidden' });
                    for (const button of [google, twitter]) {
                        assert.equal(await button.isVisible(), true);
                        assert.equal(await button.isDisabled(), true);
                        assert.equal(await button.textContent(), '연결');
                    }
                } finally {
                    await page.close();
                }
            });
        }
    } finally {
        await browser.close();
    }
});
