/* 문서 주소와 기존 화면 모드의 변환을 한 곳에서 관리한다. */
(() => {
    'use strict';
    const tabs = ['add', 'move', 'discard', 'location'];
    const views = ['dashboard', 'list'];
    const pages = ['/', '/manage', '/inventory', '/settings', '/search'];
    const demo = 'demo' in document.documentElement.dataset;
    const prefix = demo ? '/demo' : '';
    const pagePath = (url = location) => demo && (url.pathname === prefix || url.pathname.startsWith(prefix + '/'))
        ? url.pathname.slice(prefix.length) || '/' : url.pathname;
    const html = document.documentElement;
    const current = () => new URL(location.href);
    const region = () => {
        const value = current().searchParams.get('region');
        return Object.hasOwn(YgoLocales.regions, value) ? value : null;
    };
    const path = url => url.pathname + url.search + url.hash;
    const modal = hash => hash === '#terms' || hash === '#privacy';
    function searchParams(input, legacy) {
        const values = new URLSearchParams();
        const number = input.get(legacy ? 'code' : 'number');
        if (input.get('photo') === '1') values.set('photo', '1');
        else if (input.get('cid') || number) {
            if (input.get('cid')) values.set('cid', input.get('cid'));
            if (number) values.set(legacy ? 'number' : 'code', number);
        } else if (input.get('target')) values.set('target', input.get('target'));
        else if (input.has('q') || input.has('key')) {
            const mode = input.get('mode') || input.get('m');
            const name = ['name', '1'].includes(mode), num = ['number', '2'].includes(mode);
            if (legacy) {
                values.set('q', input.get('key') ?? input.get('q'));
                if (name || num) values.set('mode', name ? 'name' : 'number');
            } else {
                values.set('m', name ? '1' : num ? '2' : '0');
                values.set('key', input.get('q') ?? input.get('key'));
            }
        }
        return values;
    }
    function href(hash) {
        const source = new URL(hash || '#home', location.href).hash.slice(1);
        const [mode, sub] = source.split('?')[0].split('/');
        const url = new URL('/', location.origin);
        if (mode === 'search') {
            url.pathname = '/search';
            url.search = searchParams(new URLSearchParams(source.slice(mode.length + 1)), true);
        } else if (mode === 'inventory') {
            url.pathname = '/inventory';
            url.searchParams.set('view', views.includes(sub) ? sub : 'dashboard');
        } else if (mode === 'manage' || tabs.includes(mode)) {
            url.pathname = '/manage';
            url.searchParams.set('tab', mode === 'manage' ? (tabs.includes(sub) ? sub : 'add') : mode);
            if (mode === 'location' && sub) url.hash = '#location/' + sub;
        } else if (mode === 'settings') url.pathname = '/settings';
        if (region()) url.searchParams.set('region', region());
        return prefix + (demo && url.pathname === '/' ? url.search + url.hash : path(url));
    }
    function read(url = current()) {
        const pathname = pagePath(url);
        const p = url.searchParams;
        if (pathname === '/manage') {
            const tab = p.get('tab');
            if (tab === 'location' && url.hash.startsWith('#location/')) return url.hash;
            return '#' + (tabs.includes(tab) ? tab : 'add');
        }
        if (pathname === '/inventory') return '#inventory/' + (views.includes(p.get('view')) ? p.get('view') : 'dashboard');
        if (pathname === '/settings') return '#settings';
        if (pathname !== '/search') return '';
        const query = searchParams(p, false);
        return query.size ? '#search?' + query : '#search';
    }
    function normalize() {
        const url = current();
        if (url.searchParams.has('state') && (url.searchParams.has('code') || url.searchParams.has('error'))) return;
        if (pagePath(url) === '/index.html' || url.pathname === '/demo/') url.pathname = prefix || '/';
        if (url.pathname.endsWith('/') && pages.includes(pagePath(url).slice(0, -1))) url.pathname = url.pathname.slice(0, -1);
        if (/^#(?:home|search|manage|inventory|add|move|discard|location|settings)(?:[/?]|$)/.test(url.hash)) {
            const next = new URL(href(url.hash), location.origin);
            if (url.searchParams.get('from') === 'legacy') next.searchParams.set('from', 'legacy');
            if (path(next) !== path(current())) history.replaceState(history.state, '', path(next));
        } else if (path(url) !== path(current())) history.replaceState(history.state, '', path(url));
    }
    normalize();

    function initialRegion() {
        const requested = region();
        if (requested) return requested;
        let saved;
        try { saved = localStorage.getItem('yugioh_region_setting'); } catch {}
        return YgoLocales.resolve(saved, navigator.languages);
    }

    // HTML을 읽는 동안 현재 UI 사전과 한국어 대체 문구만 요청한다.
    // 사전의 검증·적용은 기존 YgoI18n.prepare가 담당한다.
    const dictionaries = JSON.parse(document.getElementById('page-dictionaries')?.textContent || '{}');
    const messagePath = (locale, group) => dictionaries[locale + '/' + group] ||
        '/i18n/messages/' + locale + '/' + group + '.json?v=8';
    function preloadLanguage(code) {
        const language = YgoLocales.uiLanguage(code);
        const preload = (locale, group) => {
            const link = document.createElement('link');
            link.rel = 'preload';
            link.as = 'fetch';
            link.crossOrigin = 'anonymous';
            link.href = messagePath(locale, group);
            document.head.append(link);
        };
        preload(language, 'faq');
        if (language !== 'ko') preload(language, 'interface');
        for (const locale of new Set([language, 'ko'])) {
            preload(locale, 'common');
            preload(locale, 'home');
        }
    }
    preloadLanguage(initialRegion());
    html.dataset.entering = '';
    let previous = path(current());
    function remember() { previous = path(current()); }
    // 탭 이름 외에는 사용자 데이터나 검색·입력 내용을 저장하지 않는다.
    function restoreTabs() {
        try {
            const tab = sessionStorage.getItem('synapse.tab.manage');
            const view = sessionStorage.getItem('synapse.tab.inventory');
            if (tabs.includes(tab)) UIStore.lastManageMode = tab;
            if (views.includes(view)) UIStore.inventoryMode = view;
        } catch { /* 저장소를 막은 환경은 기본 탭으로 연다. */ }
    }
    function saveTab(mode) {
        try {
            if (tabs.includes(mode)) sessionStorage.setItem('synapse.tab.manage', mode);
            if (mode === 'inventory') sessionStorage.setItem('synapse.tab.inventory', UIStore.inventoryMode);
        } catch { /* 현재 문서의 탭 선택은 유지한다. */ }
        updateLinks();
    }
    function listen(restore, openModal) {
        if (modal(location.hash)) openModal();
        function sync() {
            normalize();
            if (previous === path(current())) return;
            remember();
            if (modal(location.hash)) openModal();
            else restore(false);
        }
        window.addEventListener('popstate', sync);
        window.addEventListener('hashchange', sync);
    }
    const supports = 'onpageswap' in window && 'onpagereveal' in window && 'CSSViewTransitionRule' in window;
    if (supports) html.dataset.documentPages = '';
    // 일반 메뉴와 검색은 문서를 유지한다. 화면별 스크립트는 최초 진입 때만 실행한다.
    const pending = new Map();
    const loaded = new Set();
    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.async = false;
            script.src = src;
            script.onload = () => { loaded.add(src); resolve(); };
            script.onerror = () => { script.remove(); reject(new Error('화면 모듈 로드 실패')); };
            document.head.append(script);
        });
    }
    function preparePage(mode) {
        const page = tabs.includes(mode) ? 'manage' : mode;
        const tasks = [];
        for (const template of document.querySelectorAll('template[data-page-scripts]')) {
            if (supports && !template.dataset.pageScripts.split(' ').includes(page)) continue;
            for (const source of template.content.querySelectorAll('script[src]')) {
                const src = new URL(source.getAttribute('src'), document.baseURI).href;
                if (loaded.has(src)) continue;
                if (!pending.has(src)) {
                    // 일시적인 연결 실패 시 누락된 파일만 한 번 다시 요청한다.
                    const task = loadScript(src).catch(() => loadScript(src));
                    pending.set(src, task.finally(() => pending.delete(src)));
                }
                tasks.push(pending.get(src));
            }
        }
        return tasks.length ? Promise.all(tasks) : null;
    }
    // 첫 표시가 끝난 뒤 같은 탭에서 이 버전의 화면 도구만 한 번 받는다.
    // 실행 여부는 preparePage가 계속 관리한다. 사전 요청 실패는 실제 진입을 막지 않는다.
    async function warmPageScripts() {
        if (document.hidden) return;
        const network = navigator.connection;
        if (network?.saveData || ['slow-2g', '2g'].includes(network?.effectiveType)) return;
        const urls = new Set();
        for (const template of document.querySelectorAll('template[data-page-scripts]')) {
            for (const source of template.content.querySelectorAll('script[src]')) {
                const url = new URL(source.getAttribute('src'), document.baseURI);
                if (url.origin === location.origin) urls.add(url.href);
            }
        }
        const key = 'synapse.tab.pageScripts';
        const version = [...urls].join('\n');
        try {
            if (sessionStorage.getItem(key) === version) return;
        } catch { return; }
        try {
            await Promise.all([...urls].map(async src => {
                if (loaded.has(src) || pending.has(src)) return;
                const response = await fetch(src, { priority: 'low', mode: 'same-origin' });
                if (!response.ok) throw new Error('화면 도구 사전 요청 실패');
                await response.arrayBuffer();
            }));
            sessionStorage.setItem(key, version);
        } catch { /* 오프라인·저장소 제한 시에도 화면 진입 시 정상 로드를 시도한다. */ }
    }
    // 새 탭·새로고침·직접 진입은 원본 문서를 사용하고 최초 표시를 막지 않는다.
    async function prepareDocumentCache() {
        if (!navigator.serviceWorker || !html.dataset.pageBuild || !pages.includes(pagePath())
            || window.YgoDiscordPopup?.isCallback || document.hidden) return;
        try {
            if (!navigator.serviceWorker.controller) {
                await navigator.serviceWorker.register('/page-worker.js', { updateViaCache: 'none' });
            }
            const registration = await navigator.serviceWorker.ready;
            const reload = performance.getEntriesByType('navigation')[0]?.type === 'reload'
                || (html.dataset.pageBuild === 'local' && !document.referrer);
            registration.active?.postMessage({ type: 'prepare-page', build: html.dataset.pageBuild, reload });
        } catch { /* 등록이 제한된 브라우저에서는 기존 문서 이동을 유지한다. */ }
    }
    function write(hash, replace = false) {
        const to = href(hash);
        if (path(current()) !== to) history[replace ? 'replaceState' : 'pushState'](null, '', to);
        remember();
        updateLinks();
    }
    function modeHash(mode, sub) {
        if (mode === 'manage') mode = UIStore.lastManageMode;
        return mode === 'home' ? '' : mode === 'inventory' ? '#inventory/' + (sub || UIStore.inventoryMode) : '#' + mode;
    }
    function updateLinks() {
        for (const link of document.querySelectorAll('a[data-page]')) link.href = href(modeHash(link.dataset.page));
    }
    document.addEventListener('click', event => {
        const link = event.target.closest('a[data-page]');
        if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')
            || link.origin !== location.origin || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (html.hasAttribute('data-entering') || managementSaves.size) return;
        switchToMode(link.dataset.page);
    });
    function ready() {
        remember();
        updateLinks();
        html.removeAttribute('data-entering');
        restoreScroll();
        // 첫 레이아웃을 확정한 뒤에만 앱 내부 효과를 허용한다.
        void document.body.offsetHeight;
        requestAnimationFrame(() => {
            html.removeAttribute('data-instant');
            if (supports) requestAnimationFrame(() => {
                void warmPageScripts();
                void prepareDocumentCache();
            });
        });
    }
    html.dataset.instant = '';
    function selectRegion() {
        if (region()) {
            const url = current();
            url.searchParams.delete('region');
            history.replaceState(history.state, '', path(url));
            remember();
            updateLinks();
        }
    }
    function skipTransition(transition) {
        // 의도적으로 생략한 전환은 ready가 AbortError로 끝난다.
        transition.ready.catch(error => {
            if (error.name !== 'AbortError') throw error;
        });
        transition.skipTransition();
    }
    window.addEventListener('pageswap', event => {
        if (!event.viewTransition) return;
        // 일반 방문 기록은 즉시 복원하고, 저장된 검색 화면 복귀만 새로 이동할 때처럼 펼친다.
        const destination = event.activation?.entry?.url;
        const searchReturn = event.activation?.navigationType === 'traverse' && destination &&
            pagePath(new URL(destination)) === '/search';
        if (!searchReturn || matchMedia('(prefers-reduced-motion: reduce)').matches) {
            skipTransition(event.viewTransition);
        }
    });
    function animateShell(transition) {
        const from = window.navigation?.activation?.from?.url || document.referrer;
        if (!from) return;
        const previousPage = new URL(from);
        if (previousPage.origin !== location.origin || !pages.includes(pagePath(previousPage))) return;
        const fromMode = pagePath(previousPage).slice(1) || 'home';
        const toMode = pagePath().slice(1) || 'home';
        if (fromMode === toMode) return;
        const items = document.querySelectorAll('.app-navi-item');
        for (const item of items) {
            if (item.dataset.mode === fromMode) item.dataset.navMotion = 'out';
            if (item.dataset.mode === toMode) item.dataset.navMotion = 'in';
        }
        transition.finished.finally(() => {
            for (const item of items) delete item.dataset.navMotion;
        });
        if (html.classList.contains('is-mobile-device')) return;
        const wasHome = pagePath(previousPage) === '/';
        const isHome = pagePath() === '/';
        if (wasHome === isHome) return;
        html.dataset.searchMotion = isHome ? 'expand' : 'compact';
        // 이전 문서의 실제 위치와 높이를 출발점으로 쓴다. 새 문서 쪽은 브라우저의
        // 실시간 레이아웃을 따라가므로 언어·창 너비에 따른 높이도 반영된다.
        transition.ready.then(() => {
            const group = getComputedStyle(html, '::view-transition-group(page-body)');
            if (!group.transform || group.transform === 'none' || !parseFloat(group.height)) return;
            html.style.setProperty('--body-start-position', group.transform);
            html.style.setProperty('--body-start-height', group.height);
            html.dataset.bodyMotion = '';
        }, () => {});
        transition.finished.finally(() => {
            delete html.dataset.searchMotion;
            delete html.dataset.bodyMotion;
            html.style.removeProperty('--body-start-position');
            html.style.removeProperty('--body-start-height');
        });
    }
    // 새 본문이 펼쳐진 높이만큼 이전 화면의 시작점을 내린다.
    // 검색·번역·보유 정보가 늦게 도착해도 두 화면의 경계가 벌어지지 않게 한다.
    function followIncomingHeight(transition) {
        const stack = document.getElementById('app-page-stack');
        if (!stack) return;
        const measure = () => {
            // 캡처 대상 전체의 여백까지 포함해야 펼침 경계와 퇴장 시작점이 일치한다.
            const height = stack.getBoundingClientRect().height;
            html.style.setProperty('--page-incoming-height', height + 'px');
        };
        const observer = new ResizeObserver(measure);
        observer.observe(stack);
        measure();
        transition.finished.finally(() => {
            observer.disconnect();
            html.style.removeProperty('--page-incoming-height');
        });
    }
    // 별도 타이머 없이 현재 프레임의 본문 끝에 푸터를 배치한다.
    function followFooter(transition) {
        const content = document.querySelector('.app-page-content');
        if (!content) return;
        let frame;
        const align = () => {
            const group = getComputedStyle(html, '::view-transition-group(page-body)');
            if (!group.transform || group.transform === 'none') return;
            const bottom = new DOMMatrixReadOnly(group.transform).m42 + parseFloat(group.height);
            if (!Number.isFinite(bottom)) return;
            const offset = bottom - content.getBoundingClientRect().bottom;
            content.style.setProperty('--page-footer-offset', offset + 'px');
            frame = requestAnimationFrame(align);
        };
        transition.ready.then(() => {
            html.dataset.footerMotion = '';
            align();
        }, () => {});
        transition.finished.finally(() => {
            cancelAnimationFrame(frame);
            content.style.removeProperty('--page-footer-offset');
            delete html.dataset.footerMotion;
        });
    }
    window.addEventListener('pagereveal', event => {
        if (!event.viewTransition) return;
        const transition = event.viewTransition;
        const navigationType = performance.getEntriesByType('navigation')[0]?.type;
        const searchReturn = pagePath() === '/search' && history.state?.searchNavigation &&
            (navigationType === 'back_forward' || window.navigation?.activation?.navigationType === 'traverse');
        if (!searchReturn || html.hasAttribute('data-recheck-session') || sessionHint() ||
            matchMedia('(prefers-reduced-motion: reduce)').matches) {
            skipTransition(transition);
            return;
        }
        // 첫 진입 뒤 같은 문서에서 목록과 상세를 여러 번 오갈 수 있다.
        html.toggleAttribute('data-detail', /[?&](cid|code|target)=/.test(read()));
        if (html.hasAttribute('data-entering')) {
            const timer = setTimeout(() => skipTransition(transition), 3000);
            transition.finished.finally(() => clearTimeout(timer));
        }
        animateShell(transition);
        followIncomingHeight(transition);
        followFooter(transition);
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted) {
            // 계정이 바뀌었을 수 있는 문서는 캐시된 보유 데이터 대신 인증부터 다시 확인한다.
            if (!demo && (html.hasAttribute('data-recheck-session') || sessionHint())) {
                location.reload();
                return;
            }
            restoreTabs();
            updateLinks();
        }
    });
    function sessionHint() {
        try { return localStorage.getItem('ygo_synapse_session_hint') === '1'; }
        catch { return false; }
    }
    // 긴 검색 결과가 비동기로 다시 만들어지는 경우 브라우저의 첫 복원 시점에는 높이가 부족하다.
    window.addEventListener('pagehide', event => {
        if (!demo && event.persisted && (sessionHint() || (typeof UserStore !== 'undefined' && UserStore.user))) {
            html.dataset.recheckSession = '';
        }
        if (!window.scrollY && !history.state?.pageScroll) return;
        history.replaceState({ ...history.state, pageScroll: window.scrollY }, '');
    });
    function restoreScroll() {
        const y = history.state?.pageScroll;
        if (!y || performance.getEntriesByType('navigation')[0]?.type !== 'back_forward') return;
        const controller = new AbortController();
        const observer = new ResizeObserver(() => {
            if (document.documentElement.scrollHeight < y + innerHeight) return;
            scrollTo(0, y);
            controller.abort();
        });
        const timer = setTimeout(() => controller.abort(), 5000);
        controller.signal.addEventListener('abort', () => { observer.disconnect(); clearTimeout(timer); });
        for (const type of ['pointerdown', 'wheel', 'keydown', 'pagehide']) {
            window.addEventListener(type, () => controller.abort(), { signal: controller.signal, once: true });
        }
        observer.observe(document.body);
    }
    window.PageRoutes = { pagePath, preparePage, restoreTabs, saveTab, listen, remember, href, read, region, initialRegion, messagePath, write, ready, normalize, selectRegion, modeHash, modal, demo };
})();
