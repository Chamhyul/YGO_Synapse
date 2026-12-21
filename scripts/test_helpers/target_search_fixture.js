const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { uiLanguage } = require('../../public/i18n/locales');

const source = fs.readFileSync(path.join(__dirname, '../../public/script.js'), 'utf8');

class Element {
    constructor(tagName, ownerDocument = null) {
        this.tagName = tagName.toUpperCase();
        this.ownerDocument = ownerDocument;
        this.children = [];
        this.attributes = {};
        this.className = '';
        this.ownText = '';
        this.isConnected = true;
        this.classList = {
            contains: name => this.className.split(' ').includes(name),
            add: (...names) => { this.className = [...new Set([...this.className.split(' '), ...names])].join(' ').trim(); },
        };
    }
    set textContent(value) { this.ownText = String(value); this.children = []; }
    get textContent() { return this.ownText + this.children.map(child => child.textContent).join(''); }
    set innerHTML(value) {
        if (this.ownerDocument?.activeElement && this.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body;
        this.children = []; this.ownText = value;
    }
    appendChild(child) {
        if (child.tagName === '#FRAGMENT') this.append(...child.children);
        else this.children.push(child);
        return child;
    }
    append(...children) { children.forEach(child => this.appendChild(child)); }
    prepend(child) { this.children.unshift(child); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    contains(node) { return node === this || this.children.some(child => child.contains(node)); }
    focus(options) { this.ownerDocument.activeElement = this; this.focusOptions = options; }
    querySelectorAll(selector) {
        const [tag, ...classes] = selector.split('.');
        const result = [];
        const visit = node => {
            for (const child of node.children) {
                if ((!tag || child.tagName === tag.toUpperCase()) &&
                    classes.every(name => child.className.split(' ').includes(name))) result.push(child);
                visit(child);
            }
        };
        visit(this);
        return result;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function fixture() {
    const document = { activeElement: null };
    const area = new Element('div', document);
    document.body = new Element('body', document);
    document.createElement = tag => new Element(tag, document);
    document.createDocumentFragment = () => new Element('#fragment', document);
    document.getElementById = () => area;
    document.querySelectorAll = () => [];
    const context = vm.createContext({
        document,
        searchSequence: 0, lastSearchState: null, region: 'ko',
        UIStore: { get currentRegion() { return context.region; }, get uiLanguage() { return uiLanguage(context.region); } },
        normalizeStr: value => String(value).replace(/\s+/g, '').toLowerCase(),
        YgoI18n: {
            value: () => undefined,
            label(key) {
                const language = uiLanguage(context.region);
                return language === 'ko' ? key : require('../../public/i18n/messages/' + language + '/interface.json')[key] ?? key;
            }
        },
        findCidByNameOrNo: () => '100', getInventoryRowsByCidOrName: () => [],
        ClientCache: { registerCid() {} },
        SearchIllustrations: { mount() {} }, M: { Tooltip: { init() {} } },
        renderOwnedCardsToContainer() {}, updateSearchHash() {}, console,
    });
    const load = (from, to) => vm.runInContext(source.slice(source.indexOf(from), source.indexOf(to)), context);
    load('const DECODE_ATTR =', 'function findCidByNameOrNo(');
    load('function updateMemoryDecodedElements(', 'function getInventoryRowsByCidOrName(');
    vm.runInContext(fs.readFileSync(require.resolve('../../public/help-button.js'), 'utf8'), context);
    load('async function renderTargetByCid(', 'function renderOwnedCardsToContainer(');
    return {
        area, context, document,
        render: (meta, number = null) => context.renderTargetSearchResult('기본 이름', [], number, area, '100', Promise.resolve(meta)),
        stats: () => area.querySelector('.search-card__table--monster').querySelectorAll('tr')[1].children.map(cell =>
            cell.querySelector('.search-card__label-desktop')?.textContent ?? cell.textContent),
    };
}

module.exports = { fixture, source };
