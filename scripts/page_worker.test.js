'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const code = fs.readFileSync('public/page-worker.js', 'utf8');
const origin = 'https://localhost';
const shell = origin + '/index.html';
const build = 'a'.repeat(24);

test('공통 문서 빌드 번호는 HTML·번역·화면 파일을 반영하고 같은 입력에서는 유지된다', async () => {
    const { buildPageAssets } = require('../transition/api/page-assets.cjs');
    const html = fs.readFileSync('public/index.html', 'utf8');
    const version = async content => {
        const page = await buildPageAssets(content, 'public');
        return page.html.match(/data-page-build="([0-9a-f]{24})"/)[1];
    };
    const first = await version(html);
    assert.equal(first, await version(html));
    assert.notEqual(first, await version(html.replace('id="app-markup-end"', 'id="app-markup-end" data-test')));
});

test('별도 문서와 고정 스크립트·스타일만 재검증하고 해시 주소에는 적용하지 않는다', () => {
    const { matchesGlob } = require('node:path').posix;
    const { headers } = require('../firebase.json').hosting;
    const policies = path => headers.filter(rule => matchesGlob(path, rule.source))
        .flatMap(rule => rule.headers.filter(h => h.key === 'Cache-Control').map(h => h.value));
    const paths = fs.readdirSync('public', { recursive: true }).map(name => '/' + name.replaceAll('\\', '/'))
        .filter(path => /\.(?:js|mjs|css|html)$/.test(path) && !path.startsWith('/vendor/ui/') && path !== '/index.html');
    for (const name of [...paths, '/landing', '/landing/', '/demo', '/demo/', '/demo/manage', '/demo/inventory', '/demo/search', '/demo/settings', '/palette', '/palette/']) {
        const values = policies(name);
        assert.equal(values.length, 1, name);
        assert.match(values[0], /\bno-cache\b/, name);
        assert.match(values[0], /\bmust-revalidate\b/, name);
    }
    for (const name of ['/_page/123/styles/base.css', '/_page/123/script.js', '/_card-suggestions/123/worker.js',
        '/vendor/ui/123.css']) assert.deepEqual(policies(name), [], name);
});

function fixture() {
    const listeners = {}, requests = [];
    let saved, now = Date.now(), markup = build;
    const self = { location: { origin }, addEventListener(type, handler) { listeners[type] = handler; } };
    const cache = {
        async match(key) { assert.equal(key, shell); return saved?.clone(); },
        async put(key, value) { assert.equal(key, shell); saved = value; },
        async delete(key) { assert.equal(key, shell); saved = null; }
    };
    const fetch = async (key, options) => {
        if (typeof key !== 'string') return 'network';
        requests.push(key);
        assert.equal(options.credentials, 'omit');
        assert.equal(options.redirect, 'error');
        return new Response('<html data-page-build="' + markup + '"><span id="app-markup-end"></span></html>', {
            headers: { 'Content-Type': 'text/html', 'Content-Encoding': 'br', 'Content-Security-Policy': "default-src 'self'" }
        });
    };
    vm.runInNewContext(code, { self, Date: { now: () => now }, URL, Headers, Response, fetch,
        caches: { open: async () => cache, match: cache.match } });
    return {
        requests,
        expire() { now += 301000; },
        markup(next) { markup = next; },
        prepare(version = build, reload = false, source = '/') {
            let pending;
            listeners.message({ source: { url: origin + source }, data: { type: 'prepare-page', build: version, reload },
                waitUntil(value) { pending = value; } });
            return pending;
        },
        visit(path, overrides = {}) {
            let result;
            listeners.fetch({ request: { mode: 'navigate', method: 'GET', destination: 'document',
                url: origin + path, referrer: origin + '/', cache: 'default', headers: new Headers(), ...overrides },
                respondWith(value) { result = value; } });
            return result;
        }
    };
}

test('다른 경로와 쿼리는 같은 익명 문서 한 개만 재사용하고 CSP를 보존한다', async () => {
    const app = fixture();
    await Promise.all([app.prepare(), app.prepare()]);
    for (const path of ['/manage?tab=add', '/inventory?view=list', '/settings', '/search?q=test&mode=name']) {
        const response = await app.visit(path);
        assert.equal(response.headers.get('X-Synapse-Build'), build);
        assert.equal(response.headers.get('Content-Security-Policy'), "default-src 'self'");
        assert.equal(response.headers.has('Content-Encoding'), false);
        assert.ok((await response.text()).includes('app-markup-end'));
    }
    assert.deepEqual(app.requests, [shell]);
});

test('로그인·API·데모 경계·외부 진입·새로고침·방문 기록에는 캐시로 응답하지 않는다', async () => {
    const app = fixture();
    await app.prepare(build, false, '/demo');
    assert.deepEqual(app.requests, [shell]);
    const demo = await app.visit('/demo/manage?tab=move', { referrer: origin + '/demo' });
    assert.equal(demo.headers.get('X-Synapse-Build'), build);
    assert.equal(app.visit('/demo/manage'), undefined);
    await app.prepare();
    for (const path of ['/admin', '/demo', '/?portfolio-demo', '/landing/', '/api/v2/environment',
        '/__/auth/handler', '/settings?code=example&state=test', '/manage?foo=1']) {
        assert.equal(app.visit(path), undefined, path);
    }
    for (const override of [{ referrer: '' }, { referrer: 'https://example.org/' }, { referrer: origin + '/demo' },
        { method: 'POST' }, { cache: 'reload' }, { isReloadNavigation: true }, { isHistoryNavigation: true },
        { headers: new Headers({ Authorization: 'synthetic' }) }, { destination: 'image' }]) {
        assert.equal(app.visit('/manage', override), undefined);
    }
});

test('누락·만료·빌드 불일치 시 원본으로 돌아가고 새 문서만 저장한다', async () => {
    const app = fixture();
    assert.equal(await app.visit('/settings'), 'network');
    await app.prepare();
    app.expire();
    assert.equal(await app.visit('/settings'), 'network');
    await app.prepare();
    const updated = 'b'.repeat(24);
    await app.prepare(updated);
    assert.equal(await app.visit('/settings'), 'network');
    app.markup(updated);
    await app.prepare(updated);
    assert.equal((await app.visit('/settings')).headers.get('X-Synapse-Build'), updated);
    await app.prepare(updated, true);
    assert.equal(app.requests.length, 5);
});
