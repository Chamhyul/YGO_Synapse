'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, devices } = require('playwright');

test('카드 상세는 좌우 그림자를 유지하고 긴 일러스트 목록만 가로로 스크롤한다', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ reducedMotion: 'reduce' });
        const root = path.resolve(__dirname, '../public');
        const html = require('node:fs').readFileSync(path.join(root, 'index.html'), 'utf8');
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== 'https://app.test') return route.abort();
            if (url.pathname === '/') return route.fulfill({
                contentType: 'text/html', body: html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''),
            });
            if (!/\.(css|woff2?|png)$/.test(url.pathname)) return route.abort();
            return route.fulfill({ path: path.join(root, url.pathname) });
        });
        await page.goto('https://app.test');
        await page.addScriptTag({ path: path.join(root, 'search-illustrations.js') });
        await page.evaluate(async () => {
            const section = document.getElementById('app-page-search');
            document.body.classList.add('mode-compact');
            section.inert = false;
            section.classList.add('active');
            section.querySelector('#result-area').innerHTML =
                '<div class="search-results__pane"><article class="search-card shadow-medium"><header class="search-card__name"></header></article></div>';
            window.IllustrationImages = {
                galleryEntries: async () => Array.from({ length: 31 }, (_, i) => [i + 1, new Set(['한국'])]),
                label: String, preload: async () => ({ url: '/apple-touch-icon.png' }),
            };
            await SearchIllustrations.mount(section.querySelector('.search-card'), '4007', {});
            section.querySelector('.search-art-toggle').click();
        });
        await page.waitForSelector('.search-art-picture img', { timeout: 3000 });
        for (const width of [1280, 768, 390, 1280]) {
            await page.setViewportSize({ width, height: 850 });
            const result = await page.evaluate(() => {
                document.documentElement.classList.toggle('is-mobile-device', innerWidth === 390);
                const section = document.getElementById('app-page-search');
                const card = section.querySelector('.search-card');
                const strip = card.querySelector('.search-art-thumbs');
                strip.scrollLeft = strip.scrollWidth;
                return {
                    fits: card.offsetWidth === section.clientWidth && section.scrollWidth === section.clientWidth,
                    shadow: getComputedStyle(card).boxShadow !== 'none' &&
                        [section.parentElement, section, section.firstElementChild].every(el => getComputedStyle(el).overflowX === 'visible'),
                    end: strip.scrollLeft > 0 && strip.scrollLeft + strip.clientWidth === strip.scrollWidth,
                };
            });
            assert.deepEqual(result, { fits: true, shadow: true, end: true }, width + 'px');
            const region = page.getByRole('button', { name: '발매 지역', exact: true });
            assert.equal(await region.innerText(), '발매 지역');
            assert.equal(await region.locator('svg').count(), 1);
            assert.ok(await region.evaluate(el => el.scrollWidth <= el.clientWidth));
            for (const part of ['span', 'svg']) {
                await region.locator(part).click({ timeout: 3000 });
                assert.equal(await region.getAttribute('aria-expanded'), 'true');
                assert.equal(await page.locator('.search-art-popup').innerText(), '한국');
                await page.keyboard.press('Escape');
                assert.equal(await region.getAttribute('aria-expanded'), 'false');
            }
            const thumbs = page.locator('.search-art-thumb');
            for (const thumb of [thumbs.last(), thumbs.first()]) {
                await thumb.click({ timeout: 3000 });
                assert.equal(await thumb.getAttribute('aria-pressed'), 'true');
                assert.equal(await page.evaluate(() => window.scrollX), 0);
            }
            const toggle = page.locator('.search-art-toggle');
            await toggle.click({ timeout: 3000 });
            assert.equal(await page.locator('.search-card-details').evaluate(el => !el.hidden), true);
            assert.equal(await thumbs.first().isVisible(), false);
            await toggle.click({ timeout: 3000 });
        }
    } finally {
        await browser.close();
    }
});

async function withMobileStyles(run) {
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
        await run(page);
    } finally {
        await browser.close();
    }
}

test('모바일 광고의 숨김과 즉시 이동·등록 버튼의 전환을 유지한다', () => withMobileStyles(async page => {
    const property = (selector, name) => page.locator(selector).evaluate(
        (node, name) => getComputedStyle(node).getPropertyValue(name), name
    );
    const ad = page.locator('#mobile-anchor-ad');
    assert.equal(await ad.evaluate(node => node.hidden), true);
    assert.equal(await property('#mobile-anchor-ad', 'display'), 'none');
    await ad.evaluate(node => { node.hidden = false; });
    assert.equal(await property('#mobile-anchor-ad', 'display'), 'flex');
    await page.locator('#mobile-search-overlay').evaluate(node => {
        node.hidden = false;
        node.classList.add('active');
    });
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
}));

test('모바일 검색과 카드 입력이 입력 셸의 가시 영역 안에 배치된다', () => withMobileStyles(async page => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const frames = await page.evaluate(() => {
        const root = document.documentElement;
        root.classList.add('nav-hidden');
        root.style.setProperty('--overlay-viewport-top', '20px');
        const shells = document.querySelectorAll('.ui-input-shell');
        return [510, 260, 850].map(height => {
            root.style.setProperty('--overlay-viewport-height', height + 'px');
            return Array.from(shells, shell => {
                shell.hidden = false;
                shell.classList.add('active');
                const content = shell.querySelector('.mobile-search__content');
                const rect = content.getBoundingClientRect();
                return [shell.id, shell.getBoundingClientRect().top, rect.bottom, rect.height];
            });
        });
    });
    for (const [index, height] of [510, 260, 850].entries()) {
        const frame = frames[index];
        assert.deepEqual(frame.map(row => row[0]), ['mobile-search-overlay', 'location-input-overlay',
            'mobile-sheet-input-overlay']);
        for (const [id, top, bottom] of frame) {
            assert.equal(top, 20, id);
            assert.equal(bottom, height + 20, id);
        }
    }
}));

test('모바일 검색 배경은 키보드가 입력 영역을 줄여도 화면 전체를 덮는다', () => withMobileStyles(async page => {
    const covered = await page.evaluate(() => {
        const shell = document.getElementById('mobile-search-overlay');
        shell.hidden = false;
        shell.classList.add('active');
        const backdrop = shell.querySelector('.mobile-search__backdrop');
        const root = document.documentElement;
        root.style.setProperty('--overlay-viewport-top', '20px');
        root.style.setProperty('--overlay-viewport-height', '260px');
        const rect = backdrop.getBoundingClientRect();
        return rect.top === 0 && rect.bottom === innerHeight
            && document.elementFromPoint(20, innerHeight - 1) === backdrop
            && getComputedStyle(backdrop).backgroundColor === getComputedStyle(shell.querySelector('.mobile-search__content')).backgroundColor;
    });
    assert.ok(covered);
}));

test('보관 위치별 카드 종류 제목과 밑줄 없는 위치 관리 버튼의 세로 중심이 일치한다', () => withMobileStyles(async page => {
    const heading = page.locator('.manage-location-heading');
    const result = await heading.evaluate(row => {
        const title = row.querySelector('h3').getBoundingClientRect();
        const link = row.querySelector('a[href="/manage?tab=location"]');
        const button = link.getBoundingClientRect();
        return {
            visible: title.height > 0 && button.height > 0,
            aligned: Math.abs(title.y + title.height / 2 - button.y - button.height / 2) < 0.5,
            decoration: getComputedStyle(link).textDecorationLine,
        };
    });
    assert.deepEqual(result, { visible: true, aligned: true, decoration: 'none' });
}));

test('수량 휠 스크롤 타임라인은 양 끝과 중앙을 정렬하고 직접 입력 중 중앙만 숨긴다', () => withMobileStyles(async page => {
    await page.evaluate(() => {
        const shell = document.getElementById('mobile-sheet-qty-overlay');
        shell.hidden = false;
        shell.classList.add('active');
        const picker = document.getElementById('qty-picker-scroll-area');
        picker.classList.add('qty-timeline');
        for (let i = 1; i <= 99; i++) {
            const row = document.createElement('div');
            row.className = 'qty-picker-item';
            row.dataset.val = String(i);
            row.appendChild(document.createElement('span')).textContent = String(i);
            picker.appendChild(row);
        }
    });
    for (const value of [1, 99, 40]) {
        await page.evaluate(value => {
            const picker = document.getElementById('qty-picker-scroll-area');
            const row = picker.children[value - 1];
            picker.scrollTop = (value - 1) * row.clientHeight;
        }, value);
        await page.waitForTimeout(100);
        const result = await page.evaluate(value => {
            const picker = document.getElementById('qty-picker-scroll-area');
            const row = picker.children[value - 1];
            const bounds = picker.getBoundingClientRect();
            const digit = row.firstChild.getBoundingClientRect();
            const neighbor = row.nextElementSibling || row.previousElementSibling;
            const opacity = item => [
                Math.round(Number(getComputedStyle(item.firstChild).opacity)),
                Math.round(Number(getComputedStyle(item, '::after').opacity)),
            ];
            return [
                Math.round(digit.top + digit.height / 2 - bounds.top - bounds.height / 2),
                Math.round(digit.height),
                Math.round(neighbor.firstChild.getBoundingClientRect().height),
                opacity(row), opacity(neighbor),
                getComputedStyle(row, '::after').content,
                getComputedStyle(row.firstChild).transform === getComputedStyle(row, '::after').transform,
            ];
        }, value);
        assert.deepEqual(result, [0, 66, 56, [0, 1], [1, 0], JSON.stringify(String(value)), true]);
    }
    assert.deepEqual(await page.evaluate(() => {
        const picker = document.getElementById('qty-picker-scroll-area');
        picker.children[39].classList.add('qty-picker-selected');
        picker.classList.add('is-direct-entry');
        return [38, 39, 40].flatMap(i => [
            getComputedStyle(picker.children[i].firstChild).visibility,
            getComputedStyle(picker.children[i], '::after').visibility,
        ]);
    }), ['visible', 'visible', 'hidden', 'hidden', 'visible', 'visible']);
}));

test('수량 시트 배경은 패널 높이와 별개로 화면 하단까지 이어진다', () => withMobileStyles(async page => {
    const result = await page.evaluate(() => {
        const shell = document.getElementById('mobile-sheet-qty-overlay');
        shell.hidden = false;
        shell.inert = false;
        shell.classList.add('active');
        document.documentElement.style.setProperty('--overlay-viewport-height', '485px');
        const panel = shell.querySelector('.qty-overlay-content');
        panel.style.transition = 'none';
        panel.style.setProperty('--qty-y', (485 - innerHeight) + 'px');
        const fill = getComputedStyle(panel, '::after');
        const rect = panel.getBoundingClientRect();
        document.documentElement.style.setProperty('--overlay-viewport-height', '260px');
        return {
            fixed: shell.getBoundingClientRect().height === innerHeight,
            bottom: rect.bottom,
            compact: panel.getBoundingClientRect().height,
            panelHeight: rect.height,
            sameColor: fill.backgroundColor === getComputedStyle(panel).backgroundColor,
            reachesBottom: document.elementsFromPoint(20, innerHeight - 1).includes(panel),
        };
    });
    assert.deepEqual(result, { fixed: true, bottom: 485, compact: 236, panelHeight: 312, sameColor: true, reachesBottom: true });
}));
