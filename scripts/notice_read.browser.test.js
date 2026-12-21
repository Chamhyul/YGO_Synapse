'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isolatedBrowserTest } = require('./fixtures/browser-test.cjs');
const test = isolatedBrowserTest({ headless: true, args: ['--no-sandbox'] });

async function openPreview(browser, width, mobile) {
    const page = await browser.newPage({
        locale: 'ko-KR', viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile,
        ...(mobile ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' } : {})
    });
    page.setDefaultTimeout(5000);
    const root = path.resolve('public');
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        const file = path.join(root, url.pathname === '/demo' ? 'index.html' : url.pathname);
        if (url.origin !== 'https://localhost' || !file.startsWith(root + path.sep)
            || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
        return route.fulfill({ path: file });
    });
    await page.goto('https://localhost/demo#settings');
    await page.waitForFunction(() => window.AppBackend?.inventoryState.phase === 'ready');
    await page.evaluate(() => {
        document.querySelector('.onboarding-btn-skip')?.click();
        localStorage.removeItem(getReadNoticesStorageKey());
        noticeLoadState = 'ready';
        applyNotices(Array.from({length: 9}, (_, i) => ({
            id: '2026.12.20T12:0' + (9 - i), isPinned: i === 0 ? 1 : 0,
            title: i === 1 ? '여러 줄로 표시되는 긴 공지 제목 '.repeat(3) : '공지 ' + i, content: '본문 ' + i
        })));
        document.getElementById('inquiry-badge').hidden = false;
    });
    await page.click('#noti-btn');
    return page;
}

for (const [width, mobile] of [[390, true], [1280, false]]) {
    test('미리보기 왼쪽 전부 확인은 보이지 않는 공지까지 처리하고 문의 배지를 유지한다 ' + width, async browser => {
        const page = await openPreview(browser, width, mobile);
        const all = page.locator('#noti-popup [data-notice-read-all]');
        const more = page.getByRole('button', {name: '더 보기', exact: true}).and(page.locator('#noti-popup button'));
        await more.waitFor();
        const [footer, left, right] = await page.locator('#noti-popup footer').evaluate(el =>
            [el, ...el.children].map(node => node.getBoundingClientRect().toJSON()));
        assert.ok(Math.abs(left.x - footer.x) < 1);
        assert.ok(Math.abs(right.x + right.width - footer.x - footer.width) < 1);
        assert.ok(Math.abs(left.y - right.y) < 1);
        assert.equal(await page.locator('#noti-popup .is-new').count(), 5);
        if (mobile) await all.tap(); else await all.click();
        assert.equal(await page.locator('#noti-popup .is-new').count(), 0);
        assert.equal(await page.evaluate(() => getReadNoticeIds().length), 8);
        assert.ok(await all.isDisabled());
        assert.ok(await page.isHidden('#noti-badge'));
        assert.ok(await page.isVisible('#inquiry-badge'));
        if (mobile) await more.tap(); else await more.click();
        const panel = page.locator(mobile ? '#notice-list-modal' : '#notice-modal');
        await panel.waitFor();
        assert.ok(await panel.locator('[data-notice-read-all]').isDisabled());
        assert.equal(await panel.locator('.notice-list-unread:visible').count(), 0);
        await panel.locator('header .modal-close').click();
        await panel.waitFor({state: 'hidden'});
        await page.evaluate(() => applyNotices([
            {id: '2026.12.20T12:10', title: '새 공지', content: '새 본문'}, ...notices
        ]));
        assert.ok(await page.isVisible('#noti-badge'));
        await page.click('#noti-btn');
        await all.waitFor();
        assert.ok(await all.isEnabled());
        assert.equal(await page.locator('#noti-popup .is-new').count(), 1);
    });
}

for (const [width, mobile] of [[390, true], [720, false], [1280, false]]) {
    test('공지 목록의 붉은 점과 전체 확인 버튼 ' + width, async browser => {
        const page = await openPreview(browser, width, mobile);
        assert.ok(await page.isVisible('#noti-popup [data-notice-read-all]'));
        await page.click('#noti-popup footer button:last-child');
        const panel = page.locator(mobile ? '#notice-list-modal' : '#notice-modal');
        if (!mobile && width <= 768) await panel.locator('[data-notice-more]').click();
        const all = panel.getByRole('button', {name: '전부 확인'});
        await all.waitFor();
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const close = await panel.locator('header .modal-close').boundingBox();
        const icon = await all.locator('i').boundingBox();
        assert.ok(icon.width <= 25 && icon.x + icon.width < close.x);
        const dots = panel.locator('.notice-list-unread:visible');
        assert.equal(await dots.count(), mobile ? 8 : 7);
        assert.doesNotMatch(await panel.locator('nav').innerText(), /NEW/);
        assert.ok(await dots.first().evaluate(dot => {
            const rect = dot.getBoundingClientRect(), title = dot.parentElement.getBoundingClientRect();
            return rect.width === 8 && rect.right === title.right && rect.top === title.top
                && getComputedStyle(dot).backgroundColor !== 'rgba(0, 0, 0, 0)';
        }));
        const selected = await page.evaluate(() => currentNoticeIndex);
        await all.click();
        assert.equal(await dots.count(), 0);
        assert.equal(await page.evaluate(() => currentNoticeIndex), selected);
        assert.equal(await page.evaluate(() => getReadNoticeIds().length), 8);
        assert.ok(await all.isDisabled());
        assert.ok(await page.isHidden('#noti-badge'));
        await panel.locator('header .modal-close').click();
        await panel.waitFor({state: 'hidden'});
    });
}
