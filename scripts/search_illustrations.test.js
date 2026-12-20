const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function galleryFixture() {
    class Element {
        constructor(tagName) {
            this.tagName = tagName; this.children = []; this.parentNode = null;
            this.attributes = {}; this.dataset = {}; this.style = {}; this.className = '';
            this.hidden = false; this.isConnected = true; this.scrollLeft = 0;
            this.offsetLeft = 0; this.offsetWidth = 64; this.clientWidth = 220; this.events = {};
        }
        setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'class') this.className = value; }
        getAttribute(name) { return this.attributes[name]; }
        set textContent(value) { this.text = value; this.children = []; }
        get textContent() { return this.text || this.children.map(node => node.textContent).join(''); }
        append(...nodes) {
            for (const node of nodes) {
                if (node.parentNode) node.parentNode.children = node.parentNode.children.filter(child => child !== node);
                node.parentNode = this; this.children.push(node);
            }
        }
        prepend(node) { this.append(node); this.children.unshift(this.children.pop()); }
        replaceChildren(...nodes) { this.children = []; this.text = ''; this.append(...nodes); }
        set innerHTML(html) {
            this.replaceChildren();
            const stack = [this];
            for (const token of html.matchAll(/<\/?([\w-]+)([^>]*)>|([^<]+)/g)) {
                if (token[3]) { stack[stack.length - 1].text = (stack[stack.length - 1].text || '') + token[3]; continue; }
                if (token[0].startsWith('</')) { stack.pop(); continue; }
                const node = new Element(token[1]);
                for (const attr of token[2].matchAll(/([\w-]+)="([^"]*)"/g)) node.setAttribute(attr[1], attr[2]);
                node.hidden = /\bhidden\b/.test(token[2]);
                stack[stack.length - 1].append(node);
                if (!token[0].endsWith('/>') && token[1] !== 'img') stack.push(node);
            }
        }
        querySelectorAll(selector) {
            const matches = node => selector.startsWith('.') ? node.className.split(' ').includes(selector.slice(1)) : node.tagName === selector;
            return this.children.flatMap(node => [...(matches(node) ? [node] : []), ...node.querySelectorAll(selector)]);
        }
        querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
        addEventListener(name, handler) { this.events[name] = handler; }
        contains(node) { return node === this || this.children.some(child => child.contains(node)); }
        getBoundingClientRect() { return { height: 360 }; }
        focus() { this.focused = true; }
    }
    const document = { createElement: tag => new Element(tag) };
    const firstArt = 'image:1:base', secondArt = 'image:3:base';
    let regions = [], overframe = false;
    const window = { matchMedia: () => ({ matches: true }), IllustrationImages: {
        galleryEntries: async () => [[firstArt, new Set(['한국'])], [secondArt, new Set(regions)]],
        galleryLabel: (_cid, id) => id === firstArt ? '기본' : '3rd',
        preload: async (_cid, id) => ({ url: `/api/v2/artwork-sources/${id === firstArt ? '1' : '3'}.webp`, overframe:overframe && id === secondArt }),
        createOverframeChip: require('../public/illustration-images.js').createOverframeChip,
    } };
    const context = vm.createContext({ document, window, fetch: () => {}, console, setTimeout, clearTimeout });
    vm.runInContext(fs.readFileSync(require.resolve('../public/search-illustrations'), 'utf8'), context);
    const box = new Element('article');
    const fillDetails = () => {
        const name = new Element('header'); name.className = 'search-card__name';
        const info = new Element('div'); info.className = 'search-card__info';
        box.replaceChildren(name, info);
    };
    fillDetails();
    return { box, fillDetails, firstArt, secondArt, mount(releasedRegions = [], markOverframe = false) {
        regions = releasedRegions;
        overframe = markOverframe;
        return window.SearchIllustrations.mount(box, '100');
    } };
}

test('OF 칩은 선택한 오버프레임 일러스트와 그 썸네일에만 표시한다', async () => {
    const f = galleryFixture();
    await f.mount(['일본'], true);
    const picture = f.box.querySelector('.search-art-picture');
    assert.equal(picture.querySelector('.artwork-overframe-chip'), null);
    await f.box.querySelector('.search-art-next').onclick();
    assert.equal(picture.querySelector('.artwork-overframe-chip').textContent, 'OF');
    const [ordinary, overframe] = f.box.querySelectorAll('.search-art-thumb');
    assert.equal(ordinary.querySelector('.artwork-overframe-chip'), null);
    assert.equal(overframe.getAttribute('aria-label'), '일러스트 2 / 2 오버프레임');
    await f.box.querySelector('.search-art-prev').onclick();
    assert.equal(picture.querySelector('.artwork-overframe-chip'), null);
});

test('늦은 카드 정보로 다시 마운트해도 열린 일러스트 모드와 선택 이미지를 유지한다', async () => {
    const f = galleryFixture();
    await f.mount();
    await f.box.querySelector('.search-art-toggle').onclick();
    await f.box.querySelector('.search-art-next').onclick();
    assert.equal(f.box.dataset.artworkOpen, 'true');
    assert.equal(f.box.dataset.selectedArtwork, f.secondArt);
    f.fillDetails();
    const ready = f.mount(['한국']);
    assert.equal(f.box.querySelector('.search-art-gallery').hidden, false);
    assert.equal(f.box.querySelector('.search-card-details').hidden, true);
    assert.equal(f.box.querySelector('.search-art-toggle').getAttribute('aria-pressed'), 'true');
    await ready;
    await new Promise(resolve => setImmediate(resolve));
    const selected = f.box.querySelectorAll('.search-art-thumb').find(button => button.getAttribute('aria-pressed') === 'true');
    assert.equal(selected.dataset.artworkId, f.secondArt);
    assert.equal(f.box.querySelector('.search-art-picture').querySelector('img').src, '/api/v2/artwork-sources/3.webp');
    assert.equal(f.box.querySelector('.search-art-popup').textContent, '한국');
    await f.box.querySelector('.search-art-toggle').onclick();
    assert.equal(f.box.querySelector('.search-card-details').hidden, false);
    assert.equal(f.box.querySelector('.search-art-gallery').hidden, true);
});

test('발매 지역은 마우스가 돌아오면 열린 상태를 유지하고 벗어나면 닫힌다', async () => {
    const f = galleryFixture();
    await f.mount();
    const region = f.box.querySelector('.search-art-region');
    const button = region.querySelector('button');
    const popup = region.querySelector('.search-art-popup');
    region.onpointerenter({ pointerType: 'touch' });
    assert.equal(popup.hidden, true);
    button.onclick();
    region.onmouseleave();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(popup.hidden, false);
    button.onclick();
    region.onpointerenter({ pointerType: 'mouse' });
    region.onmouseleave();
    region.onpointerenter({ pointerType: 'mouse' });
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(popup.hidden, false);
    region.onmouseleave();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(popup.hidden, true);
    assert.equal(button.getAttribute('aria-expanded'), 'false');
});

test('순환 이동과 발매지역 팝업은 재사용 버튼 조합을 적용한 뒤에도 동작한다', async () => {
    const f = galleryFixture();
    await f.mount(['일본']);
    await f.box.querySelector('.search-art-prev').onclick();
    assert.equal(f.box.dataset.selectedArtwork, f.secondArt);
    const region = f.box.querySelector('.search-art-region');
    const button = region.querySelector('button');
    assert.equal(button.textContent, '발매 지역');
    assert.ok(button.querySelector('svg'));
    button.onclick();
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(f.box.querySelector('.search-art-popup').hidden, false);
    assert.equal(f.box.querySelector('.search-art-popup').textContent, '일본');
    await f.box.querySelector('.search-art-next').onclick();
    assert.equal(f.box.dataset.selectedArtwork, f.firstArt);
    assert.equal(f.box.querySelector('.search-art-popup').hidden, true);
});
