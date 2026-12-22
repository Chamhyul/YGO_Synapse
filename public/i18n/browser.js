'use strict';

globalThis.YgoI18n = (() => {
    const cache = new Map();
    const attributes = ['aria-label', 'placeholder', 'title'];
    const selector = ['[data-i18n]', ...attributes.map(name => '[data-i18n-' + name + ']')].join(',');
    let current, revision = 0, messages = {};

    // 한국어 원문을 키로 쓴다. 보간 값(사용자 입력, 카드명 등)은 조회하지 않는다.
    function label(source) {
        return Object.hasOwn(messages, source) ? messages[source] : source;
    }

    function text(parts, ...values) {
        const key = parts.reduce((s, part, i) => s + '{' + (i - 1) + '}' + part);
        return label(key).replace(/\{(\d+)\}/g, (_, index) => String(values[index]));
    }

    // 앱이 계정·카드·공지 데이터를 넣기 전에 최초 HTML의 문구 노드만 연결한다.
    // 자식 요소나 폼 값은 교체하지 않고, 이후 렌더러가 덮어쓴 속성도 건드리지 않는다.
    function bindMarkup(root) {
        const bindings = [];
        const skip = 'script, style, noscript, [data-i18n], [role="option"][data-region], .home-resources__language, [translate="no"]';
        const sourceAttributes = [...attributes, 'alt', 'label'];
        function bind(node, attr, source) {
            if (!/[가-힣]/.test(source)) return;
            const key = source.trim().replace(/\s+/g, ' ');
            let previous = source;
            bindings.push(() => {
                const value = attr ? node.getAttribute(attr) : node.data;
                if (value !== previous) return;
                const next = Object.hasOwn(messages, key) ? source.replace(source.trim(), () => messages[key]) : source;
                if (previous === next) return;
                if (attr) node.setAttribute(attr, next);
                else node.data = next;
                previous = next;
            });
        }
        function visit(node) {
            if (node.nodeType === Node.TEXT_NODE) return bind(node, null, node.data);
            if (node.nodeType === Node.ELEMENT_NODE) {
                if (node.matches(skip)) return;
                if (node.matches('meta[name="description"]:not([data-i18n])')) bind(node, 'content', node.content);
                for (const attr of sourceAttributes) {
                    if (node.hasAttribute(attr) && !node.hasAttribute('data-i18n-' + attr)) bind(node, attr, node.getAttribute(attr));
                }
                if (node.matches('template:not([data-unconnected-service], [data-i18n-on-clone])')) visit(node.content);
            }
            for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
        }
        visit(root);
        return () => bindings.forEach(apply => apply());
    }
    const renderMarkup = bindMarkup(document);

    function load(locale, group) {
        const path = globalThis.PageRoutes?.messagePath(locale, group) ??
            '/i18n/messages/' + locale + '/' + group + '.json?v=8';
        if (!cache.has(path)) {
            const pending = fetch(path, { signal: AbortSignal.timeout(10000) }).then(response => {
                if (!response.ok) throw new Error(path);
                return response.json();
            }).then(data => {
                if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(path);
                if (group === 'faq') {
                    for (const panel of ['faq', 'tips']) {
                        for (let i = 1; i <= 6; i++) {
                            for (const field of ['title', 'body']) {
                                const value = data[panel + '.' + i + '.' + field];
                                if (typeof value !== 'string' || !value.trim()) throw new Error(path);
                            }
                        }
                    }
                }
                return data;
            }).catch(error => {
                cache.delete(path);
                throw error;
            });
            cache.set(path, pending);
        }
        return cache.get(path);
    }

    // 선택한 언어와 한국어 대체 문구만 읽는다.
    async function prepare(region) {
        const id = ++revision;
        const [locale, label] = YgoLocales.regions[region];
        const language = YgoLocales.uiLanguage(region);
        try {
            const groups = language === 'ko' ? ['ko'] : [language, 'ko'];
            const [faq, ui, ...catalogs] = await Promise.all([load(locale, 'faq'), loadInterface(language),
                ...groups.flatMap(lang => [load(lang, 'common'), load(lang, 'home')])]);
            if (id !== revision) return null;
            const terms = { game: YgoLocales.gameForRegion(region) };
            const resources = createTranslator(locale, [faq], terms);
            return {
                region, locale, label, ui, translator: createTranslator(language, catalogs, terms),
                faq: Object.fromEntries(Object.keys(faq).map(key => [key, resources.t(key)]))
            };
        } catch {
            if (id === revision) globalThis.showToast?.(current?.t('errors.language') ?? '언어를 불러오지 못했습니다. 다시 시도해 주세요.', 'toast-error');
            return null;
        }
    }

    function value(node, key, attr) {
        node.setAttribute(attr ? 'data-i18n-' + attr : 'data-i18n', key);
        return current?.t(key);
    }

    function loadInterface(language) {
        return language === 'ko' ? {} : load(language, 'interface');
    }

    function apply({ translator, locale, label, ui }) {
        messages = ui;
        renderMarkup();
        current = translator;
        document.documentElement.lang = translator.locale;
        const region = document.getElementById('region-text');
        region.textContent = label;
        region.lang = locale;
        const nodes = [...document.querySelectorAll(selector)];
        for (const template of document.querySelectorAll('template')) {
            nodes.push(...template.content.querySelectorAll(selector));
        }
        for (const node of nodes) {
            const key = node.dataset.i18n;
            if (key) {
                const value = current.t(key);
                if (node.textContent !== value) node.textContent = value;
            }
            for (const attr of attributes) {
                const key = node.getAttribute('data-i18n-' + attr);
                if (!key) continue;
                const value = current.t(key);
                if (node.getAttribute(attr) !== value) node.setAttribute(attr, value);
            }
        }
        for (const node of document.querySelectorAll('[data-i18n-number]')) {
            if (node.getAttribute('aria-busy') !== 'true' && node.textContent !== '—') {
                node.textContent = current.number(Number(node.dataset.i18nNumber));
            }
        }
    }

    // 번역문에는 링크 위치와 텍스트만 허용한다. 주소·아이콘은 앱에서 제공한다.
    const links = {
        youtube: 'https://www.youtube.com/@참혈',
        membership: 'https://discord.gg/HpUqACb4bW',
        discord: 'https://discord.gg/gF4vhyFTd4'
    };
    function inline(text) {
        const content = document.createDocumentFragment();
        let offset = 0;
        for (const match of text.matchAll(/\[(youtube|membership|discord|strong)\](.*?)\[\/\1\]/g)) {
            const [, type, label] = match;
            const tag = document.createElement(type === 'strong' ? 'strong' : 'a');
            if (type !== 'strong') {
                tag.href = links[type];
                tag.target = '_blank';
                tag.rel = 'noopener';
                tag.className = 'ui-link color-text-theme color-highlight-theme';
                const icon = document.createElement('i');
                icon.className = 'fa-brands fa-' + (type === 'youtube' ? 'youtube' : 'discord');
                icon.setAttribute('aria-hidden', 'true');
                tag.append(icon, ' ');
            }
            tag.append(label);
            content.append(text.slice(offset, match.index), tag);
            offset = match.index + match[0].length;
        }
        content.append(text.slice(offset));
        return content;
    }

    // 독립 페이지에는 앱 상태나 로그인 초기화가 필요 없다.
    let standalone;
    if (document.currentScript?.hasAttribute('data-standalone')) {
        let saved;
        try { saved = localStorage.getItem('yugioh_region_setting'); } catch {}
        const region = YgoLocales.resolve(saved, navigator.languages);
        document.documentElement.dataset.region = region;
        const language = YgoLocales.uiLanguage(region);
        // 소개 페이지의 미리보기는 앱과 같은 짧은 탭 이름을 사용한다.
        const commonNodes = document.querySelectorAll('[data-i18n]');
        standalone = Promise.all([
            loadInterface(language),
            commonNodes.length ? load(language, 'common') : null
        ]).then(([ui, common]) => {
            messages = ui;
            if (common) current = createTranslator(language, [common]);
            document.documentElement.lang = language;
            renderMarkup();
            for (const node of commonNodes) {
                const value = common[node.dataset.i18n];
                if (typeof value === 'string') node.textContent = value;
            }
            return region;
        }).catch(() => 'ko');
    }

    return { prepare, apply, value, inline, label, text, bindMarkup, standalone, t: (key, args) => current?.t(key, args),
        cardCount: value => current?.t('common.cardCount', { count: Number(value) }) ?? value + '장',
        quantity: value => 'x' + (current?.number(value) ?? value),
        number: value => current?.number(value) ?? String(value) };
})();
