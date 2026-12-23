'use strict';

// 쿼리·사용자별 응답은 저장하지 않는다. 같은 출처의 익명 공통 문서 한 개만 교체한다.
const cacheName = 'synapse-page-shell-v1';
const shell = new URL('/index.html', self.location.origin).href;
const paths = new Set(['/', '/manage', '/inventory', '/settings', '/search']);
const demoPaths = new Set([...paths].map(path => path === '/' ? '/demo' : '/demo' + path));
const params = new Set(['tab', 'view', 'region', 'q', 'mode', 'cid', 'number', 'target', 'photo']);
const maxAge = 5 * 60 * 1000;
function appPage(url) {
    return url.origin === self.location.origin && (paths.has(url.pathname) || demoPaths.has(url.pathname))
        && [...url.searchParams.keys()].every(name => params.has(name));
}

function fresh(response) {
    const age = Date.now() - Number(response?.headers.get('X-Synapse-Saved'));
    return age >= 0 && age < maxAge;
}

async function prepare(build, reload) {
    const cache = await caches.open(cacheName);
    const previous = await cache.match(shell);
    if (!reload && fresh(previous) && previous.headers.get('X-Synapse-Build') === build) return;
    // 새 문서가 확인된 뒤에는 네트워크 오류가 나더라도 이전 버전을 돌려주지 않는다.
    if (previous) await cache.delete(shell);
    const response = await fetch(shell, {
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', priority: 'low'
    });
    if (response.status !== 200 || !/^text\/html\b/i.test(response.headers.get('Content-Type'))) return;
    const text = await response.text();
    if (!text.includes('data-page-build="' + build + '"') || !text.includes('id="app-markup-end"')) return;
    const headers = new Headers(response.headers);
    // text()로 이미 풀린 본문에 전송 압축이나 길이를 다시 적용하지 않는다.
    for (const name of ['Content-Encoding', 'Content-Length', 'Transfer-Encoding', 'ETag']) headers.delete(name);
    headers.set('X-Synapse-Build', build);
    headers.set('X-Synapse-Saved', String(Date.now()));
    await cache.put(shell, new Response(text, { headers }));
}

let preparing = Promise.resolve();
self.addEventListener('message', event => {
    const { type, build, reload } = event.data || {};
    if (type !== 'prepare-page' || !event.source?.url || !appPage(new URL(event.source.url))
        || !/^(local|[0-9a-f]{24})$/.test(build)) return;
    preparing = preparing.then(() => prepare(build, reload)).catch(() => {});
    event.waitUntil(preparing);
});

self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.mode !== 'navigate' || request.destination !== 'document' || request.method !== 'GET'
        || request.cache !== 'default' || request.isReloadNavigation || request.isHistoryNavigation
        || !request.referrer || request.headers.has('Authorization')) return;
    const url = new URL(request.url);
    const from = new URL(request.referrer);
    if (!appPage(url) || !appPage(from) || from.pathname === url.pathname) return;
    if (demoPaths.has(url.pathname) !== demoPaths.has(from.pathname)) return;
    event.respondWith(caches.match(shell, { cacheName }).catch(() => null)
        .then(response => fresh(response) ? response : fetch(request)));
});
