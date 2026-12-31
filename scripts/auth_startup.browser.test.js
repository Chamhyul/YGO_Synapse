'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { chromium, devices } = require('playwright');
const { logoutFromSettings } = require('./fixtures/settings-logout.cjs');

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
    // 아래 접근성 이름과 레이아웃은 한국어 UI를 기준으로 검사한다.
    await page.addInitScript(() => localStorage.setItem('yugioh_region_setting', 'ko'));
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

test('설정이 펼쳐질 때 본문 밖에서 시작한 터치로 새로 드러난 버튼을 누르지 않는다', async t => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ ...devices['iPhone 13'], serviceWorkers: 'block' });
    const cdp = await page.context().newCDPSession(page);
    await openPublicApp(page);
    await page.evaluate(() => {
        window.signIns = [];
        window.AppBackend = { ...AppBackend, signIn: provider => signIns.push(provider) };
        document.addEventListener('transitionrun', event => {
            if (event.target.id !== 'app-page-settings' || event.propertyName !== 'grid-template-rows') return;
            window.motion = document.getAnimations().filter(a => a.transitionProperty);
            for (const a of motion) { a.pause(); a.currentTime = 0; }
        });
    });
    await page.locator('.app-navi-item--mobile[data-mode="settings"]').click();
    await page.waitForFunction(() => window.motion, null, { timeout: 3000 });
    const google = page.locator('#settings-google-login-btn');
    const point = await google.evaluate(node => {
        const rect = node.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        return { x, y, exposed: node.contains(document.elementFromPoint(x, y)) };
    });
    assert.equal(point.exposed, false);
    const { x, y } = point;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.evaluate(() => motion.forEach(a => a.finish()));
    await page.waitForFunction(({ x, y }) => document.querySelector('#settings-google-login-btn')
        .contains(document.elementFromPoint(x, y)), { x, y }, { timeout: 3000 });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.deepEqual(await page.evaluate(() => signIns), []);
    await page.touchscreen.tap(x, y);
    assert.deepEqual(await page.evaluate(() => signIns), ['google']);
});

test('홈에서 설정 진입 직후에도 전환과 버튼 이동이 끝나면 한 번만 로그아웃한다', async t => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 2048, height: 1142 }, serviceWorkers: 'block' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await openPublicApp(page);
    const signIn = () => page.evaluate(() => {
        UserStore.user = { uid: 'fixture', providerData: [{ providerId: 'google.com' }] };
        UserStore.inventorySyncStatus = 'ready';
        updateUserInfoCard(UserStore.user, { Nickname: '테스트 사용자' });
        renderLinkedAccounts(UserStore.user);
    });
    await signIn();
    await page.evaluate(() => {
        const button = document.querySelector('#app-page-settings button[onclick="signOutCurrentUser()"]');
        window.logoutClicks = [];
        button.addEventListener('click', () => {
            logoutClicks.push([getComputedStyle(button.closest('#app-page-settings')).opacity,
                window.logoutMotion?.playState === 'running']);
        }, true);
    });
    const header = page.locator('#auth-capsule-btn');
    await header.click();
    await logoutFromSettings(page);
    assert.deepEqual(await page.evaluate(() => logoutClicks), [['1', false]]);

    await signIn();
    await page.getByRole('link', { name: 'home 홈', exact: true }).click();
    await page.locator('#app-page-home.active').waitFor();
    await header.click();
    await page.locator('#app-page-settings.active').waitFor();
    // 전환이 끝나지 않으면 클릭하지 않고, 로그아웃 결과 대기와 구분해 실패한다.
    const hold = await page.addStyleTag({ content: '#app-page-settings.active { transition: none; opacity: 0.9; }' });
    await assert.rejects(logoutFromSettings(page, 400), /안정되지 않았습니다/);
    assert.equal(await page.evaluate(() => logoutClicks.length), 1);
    await hold.evaluate(node => node.remove());
    await page.evaluate(() => {
        const button = document.querySelector('#app-page-settings button[onclick="signOutCurrentUser()"]');
        window.logoutMotion = button.animate([{ transform: 'translateY(80px)' }, { transform: 'none' }], 750);
    });
    await logoutFromSettings(page);
    assert.deepEqual(await page.evaluate(() => logoutClicks), [['1', false], ['1', false]]);
    assert.deepEqual(errors, []);
});

test('설정 계정 카드는 로그인 상태에 따라 안내와 연결 버튼을 갱신한다', async t => {
    const browser = await chromium.launch();
    try {
        for (const [name, options, theme] of [
            ['데스크톱 라이트', { viewport: { width: 1280, height: 800 } }, 'light'],
            ['560px 데스크톱 다크', { viewport: { width: 560, height: 800 } }, 'dark'],
            ['모바일 다크', devices['iPhone 13'], 'dark'],
            ['320px 모바일 라이트', { ...devices['iPhone 13'], viewport: { width: 320, height: 680 } }, 'light'],
        ]) {
            await t.test(name, async () => {
                const page = await browser.newPage({ ...options, serviceWorkers: 'block' });
                try {
                    await openPublicApp(page);
                    await page.evaluate(theme => applyTheme(theme), theme);
                    const navigation = options.isMobile ? 'mobile' : 'sidebar';
                    await page.locator(`.app-navi-item--${navigation}[data-mode="settings"]`).click();
                    const settingsPage = page.locator('#app-page-settings');
                    const settingsIntro = settingsPage.getByText('계정 연결 및 데이터를 관리합니다.', { exact: true });
                    const card = page.getByRole('region', { name: '계정 정보' });
                    const title = card.getByRole('heading', { name: '로그인이 필요합니다' });
                    const notice = card.getByText('계정 연결 및 데이터 관리는 로그인 후 이용할 수 있습니다.');
                    const googleSignIn = card.getByRole('button', { name: 'Google 로그인' });
                    const xSignIn = card.getByRole('button', { name: 'X 로그인' });
                    const google = page.locator('#google-link-btn');
                    const twitter = page.locator('#twitter-link-btn');
                    const dataControls = page.locator('#settings-data-controls');
                    const signedInSections = [page.locator('#settings-provider-links'), dataControls];
                    const importData = dataControls.getByRole('button', { name: '가져오기' });
                    const exportData = dataControls.getByRole('button', { name: '내보내기' });
                    const clearData = dataControls.getByRole('button', { name: '데이터 삭제' });
                    const deleteAccount = dataControls.getByRole('button', { name: '계정 삭제' });
                    await title.waitFor({ state: 'visible' });
                    assert.equal(await settingsIntro.isVisible(), true);
                    assert.equal(await title.evaluate(node => getComputedStyle(node).textAlign), 'left');
                    assert.equal(await notice.evaluate(node => getComputedStyle(node).textAlign), 'left');
                    if (options.isMobile && options.viewport.width === 320) {
                        const lineOffsets = await notice.evaluate(node => {
                            const range = document.createRange();
                            range.selectNodeContents(node);
                            const left = node.getBoundingClientRect().left;
                            return [...range.getClientRects()].map(line => line.left - left);
                        });
                        assert.ok(lineOffsets.length > 1);
                        assert.ok(lineOffsets.every(offset => Math.abs(offset) < 1));
                    }
                    for (const [text, ratio] of [[title, 1.25], [notice, 1.5]]) {
                        const lineHeight = await text.evaluate(node => {
                            const style = getComputedStyle(node);
                            return parseFloat(style.lineHeight) / parseFloat(style.fontSize);
                        });
                        assert.ok(Math.abs(lineHeight - ratio) < 0.02);
                    }
                    const { guestCardBox, paddingRight, boxes } = await card.evaluate(node => ({
                        guestCardBox: node.getBoundingClientRect().toJSON(),
                        paddingRight: parseFloat(getComputedStyle(node).paddingRight),
                        boxes: ['.user-avatar-area', '.account-card__title', '.account-card__guide',
                            '#settings-google-login-btn', '#settings-twitter-login-btn',
                        ].map(selector => node.querySelector(selector).getBoundingClientRect().toJSON()),
                    }));
                    const [guestAvatar, titleBox, noticeBox, googleBox, xBox] = boxes;
                    const { height: guestHeight } = guestCardBox;
                    const contentRight = guestCardBox.right - paddingRight;
                    const guestButtonBottomInset = guestCardBox.bottom - googleBox.bottom;
                    assert.ok(Math.abs(noticeBox.right - contentRight) < 1);
                    assert.ok(Math.abs(titleBox.left - noticeBox.left) < 1);
                    assert.ok(Math.abs(noticeBox.top - titleBox.bottom - 4) < 1);
                    assert.ok(Math.abs(googleBox.width - xBox.width) < 1);
                    assert.equal(googleBox.height, xBox.height);
                    assert.equal(googleBox.y, xBox.y);
                    assert.ok(googleBox.x + googleBox.width < xBox.x);
                    const buttonAnchorLeft = options.isMobile ? guestAvatar.left : noticeBox.left;
                    const buttonAnchorBottom = options.isMobile ? Math.max(guestAvatar.bottom, noticeBox.bottom) : noticeBox.bottom;
                    assert.ok(googleBox.top - buttonAnchorBottom >= 15.9);
                    assert.ok(Math.abs(buttonAnchorLeft - googleBox.left) < 1);
                    assert.ok(Math.abs(xBox.right - noticeBox.right) < 1);
                    assert.equal(await card.getByRole('button', { name: '로그아웃' }).count(), 0);
                    assert.equal(await card.locator('[data-account="signed-in"]').isVisible(), false);
                    const avatar = card.locator('.user-avatar-area');
                    const avatarSize = await avatar.evaluate(node => {
                        const enlarged = node.getBoundingClientRect();
                        node.style.transform = 'none';
                        const base = node.getBoundingClientRect();
                        node.style.removeProperty('transform');
                        return {
                            scale: enlarged.width / base.width,
                            leftDelta: enlarged.left - base.left,
                            centerDelta: enlarged.top + enlarged.height / 2 - (base.top + base.height / 2),
                        };
                    });
                    assert.ok(Math.abs(avatarSize.scale - (options.isMobile ? 1 : 1.3)) < 0.01);
                    assert.ok(Math.abs(avatarSize.leftDelta) < 1);
                    assert.ok(Math.abs(avatarSize.centerDelta) < 1);
                    assert.ok(noticeBox.left > guestAvatar.right);
                    if (options.isMobile) assert.ok(noticeBox.left - guestAvatar.right >= 19.9);
                    const disabledBackground = await avatar.evaluate(node => getComputedStyle(node).backgroundColor);
                    for (const section of signedInSections) {
                        assert.equal(await section.isVisible(), false);
                    }
                    assert.deepEqual((await settingsPage.locator('button:visible').allTextContents()).map(text => text.trim()),
                        ['Google 로그인', 'X 로그인']);

                    await page.evaluate(() => {
                        window.settingsSignIns = [];
                        window.AppBackend = {
                            ...AppBackend,
                            signIn(provider) {
                                settingsSignIns.push([provider, navigator.userActivation.isActive]);
                                loginInProgress = true;
                                toggleLoginBtn();
                            },
                        };
                    });
                    for (const button of [googleSignIn, xSignIn]) {
                        await button.click();
                        assert.equal(await googleSignIn.isDisabled(), true);
                        assert.equal(await xSignIn.isDisabled(), true);
                        await page.evaluate(() => { loginInProgress = false; toggleLoginBtn(); });
                    }
                    assert.deepEqual(await page.evaluate(() => settingsSignIns), [['google', true], ['twitter', true]]);
                    assert.equal(await page.locator('#auth-modal').isVisible(), false);

                    const accountLayout = (node, loading) => {
                        const details = node.querySelector(loading ? '.account-placeholder' : '[data-account="signed-in"]');
                        const rect = node.getBoundingClientRect();
                        const parts = details.querySelectorAll('.account-card__nickname, .account-card__joined, .account-card__membership, .account-card__action-button');
                        return [rect.height, node.querySelector('.user-avatar-area').getBoundingClientRect().top - rect.top,
                            ...Array.from(parts, part => {
                                const box = part.getBoundingClientRect();
                                return [rect.right - box.right, box.top - rect.top, box.height];
                            })];
                    };
                    await page.evaluate(() => renderSessionLoading(true));
                    assert.equal(await title.isVisible(), false);
                    assert.equal(await googleSignIn.isVisible(), false);
                    const loadingLayout = await card.evaluate(accountLayout, true);
                    assert.equal(loadingLayout.length, 7);
                    assert.equal(await card.locator('.account-placeholder .account-card__icon-button--edit').count(), 0);
                    assert.equal(await card.locator('[data-account="nickname-edit-button"]').isVisible(), false);
                    await page.evaluate(() => renderSessionLoading(false));
                    assert.equal(await title.isVisible(), true);
                    await page.evaluate(() => {
                        UserStore.user = { uid: 'fixture', providerData: [{ providerId: 'google.com' }] };
                        UserStore.inventorySyncStatus = 'ready';
                        updateUserInfoCard(UserStore.user, { Nickname: '테스트 사용자' });
                        renderLinkedAccounts(UserStore.user);
                    });
                    await card.getByText('테스트 사용자', { exact: true }).waitFor({ state: 'visible' });
                    for (const section of signedInSections) {
                        assert.equal(await section.isVisible(), true);
                    }
                    assert.deepEqual(loadingLayout, await card.evaluate(accountLayout, false));
                    const signedInAvatar = await card.evaluate(node => {
                        const image = node.querySelector('.user-avatar-area').getBoundingClientRect();
                        return { width: image.width, leftInset: image.left - node.getBoundingClientRect().left };
                    });
                    assert.equal(await card.evaluate(node => getComputedStyle(node).display), 'flex');
                    assert.ok(Math.abs((await card.boundingBox()).height - guestHeight) < 1);
                    const signedInButtonBottomInset = await card.evaluate(node => node.getBoundingClientRect().bottom
                        - node.querySelector('.account-card__actions').getBoundingClientRect().bottom);
                    assert.ok(Math.abs(signedInButtonBottomInset - guestButtonBottomInset) < 1);
                    for (const name of ['멤버십 확인', '로그아웃']) {
                        const buttonBox = await card.getByRole('button', { name }).boundingBox();
                        assert.ok(Math.abs(buttonBox.height - googleBox.height) < 1);
                    }
                    assert.ok(Math.abs(signedInAvatar.leftInset - (guestAvatar.left - guestCardBox.left)) < 1);
                    assert.equal(signedInAvatar.width, guestAvatar.width);
                    if (options.isMobile) {
                        const signedInGap = await card.evaluate(node => {
                            const image = node.querySelector('.user-avatar-area').getBoundingClientRect();
                            const details = node.querySelector('[data-account="signed-in"]').getBoundingClientRect();
                            return details.left - image.right;
                        });
                        assert.ok(Math.abs(signedInGap - 20) < 1);
                    }
                    assert.equal(await googleSignIn.count(), 0);
                    assert.equal(await xSignIn.count(), 0);
                    assert.equal(await twitter.isDisabled(), true);
                    assert.equal(await twitter.evaluate(node => getComputedStyle(node).backgroundColor), disabledBackground);
                    await page.locator('#google-link-container').hover();
                    await google.waitFor({ state: 'visible' });
                    assert.equal(await google.isDisabled(), true);
                    assert.equal(await google.evaluate(node => getComputedStyle(node).backgroundColor), disabledBackground);
                    for (const button of [importData, exportData, clearData]) {
                        assert.equal(await button.isEnabled(), true);
                    }
                    assert.equal(await deleteAccount.isDisabled(), true);
                    for (const status of ['loading', 'error']) {
                        await page.evaluate(status => setInventorySyncStatus(status), status);
                        assert.equal(await importData.isEnabled(), true);
                        assert.equal(await exportData.isDisabled(), true);
                        assert.equal(await clearData.isDisabled(), true);
                    }
                    await page.evaluate(() => setInventorySyncStatus('ready'));
                    assert.equal(await exportData.isEnabled(), true);
                    assert.equal(await clearData.isEnabled(), true);

                    await page.evaluate(() => {
                        window.AppBackend = { ...AppBackend, capabilities: { ...AppBackend.capabilities, accountLinking: true, accountDeletion: true } };
                        renderLinkedAccounts(UserStore.user);
                    });
                    assert.equal(await twitter.isEnabled(), true);
                    assert.equal(await deleteAccount.isEnabled(), true);
                    assert.equal(await google.isDisabled(), true);
                    await page.evaluate(() => {
                        UserStore.user.providerData.push({ providerId: 'twitter.com' });
                        renderLinkedAccounts(UserStore.user);
                    });
                    assert.equal(await google.isEnabled(), true);
                    assert.equal(await google.textContent(), '연결 끊기');

                    await page.evaluate(() => applyServiceAuthState(null));
                    await title.waitFor({ state: 'visible' });
                    assert.equal(await settingsIntro.isVisible(), true);
                    assert.ok(Math.abs((await card.boundingBox()).height - guestHeight) < 1);
                    assert.equal(await googleSignIn.isEnabled(), true);
                    assert.equal(await xSignIn.isEnabled(), true);
                    assert.equal(await card.getByText('테스트 사용자', { exact: true }).count(), 0);
                    for (const section of signedInSections) {
                        assert.equal(await section.isVisible(), false);
                    }
                    assert.deepEqual((await settingsPage.locator('button:visible').allTextContents()).map(text => text.trim()),
                        ['Google 로그인', 'X 로그인']);
                } finally {
                    await page.close();
                }
            });
        }
    } finally {
        await browser.close();
    }
});
