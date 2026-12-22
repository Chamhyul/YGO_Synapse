'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { brotliCompressSync, constants, gunzipSync } = require('node:zlib');
const { prepare } = require('./prepare-card-suggestion-hosting.cjs');
const pageAssets = require('../transition/api/page-assets.cjs');

const project = 'ygo-synapse';
const host = 'https://ygo-synapse.web.app';
const origin = 'https://firebasehosting.googleapis.com/v1beta1';
const indexAsset = /^\/_card-suggestions\/[a-f0-9]{24}\/[a-z0-9][a-z0-9.-]*$/;
const indexHeader = /^\/_card-suggestions\/[a-f0-9]{24}\/(?:\*\*|startup-index(?:-part-\*)?)$/;
const marker = /<script id="published-card-suggestion-index" type="application\/json">([^<]+)<\/script>/;
const versionPath = /^sites\/ygo-synapse\/versions\/[a-f0-9]+$/;

async function json(client, url) {
    return (await client.request({ url, timeout: 20000 })).data;
}

async function liveHosting(client) {
    const channel = await json(client, origin + '/sites/' + project + '/channels/live');
    const versionName = channel.release?.version?.name;
    assert(versionPath.test(versionName), '운영 Hosting 버전을 확인할 수 없습니다.');
    const url = origin + '/' + versionName;
    const version = await json(client, url);
    const files = [];
    let query = '?pageSize=1000';
    do {
        const page = await json(client, url + '/files' + query);
        files.push(...page.files);
        query = page.nextPageToken ? '?pageToken=' + encodeURIComponent(page.nextPageToken) : '';
    } while (query);
    return { versionName, config: version.config, files };
}

async function checkCloudRun(client, config, liveConfig) {
    const route = config.rewrites.find(rewrite => rewrite.source === '/api/v2/**')?.run;
    const published = liveConfig.rewrites.find(rewrite => rewrite.glob === '/api/v2/**')?.run;
    assert(route?.pinTag && published?.tag && route.serviceId === published.serviceId && route.region === published.region,
        'Hosting의 운영 카드 API 연결을 확인해 주세요.');
    const url = 'https://' + route.region + '-run.googleapis.com/apis/serving.knative.dev/v1/namespaces/'
        + project + '/services/' + route.serviceId;
    const { status } = await json(client, url);
    const pinned = status.traffic.find(target => target.tag === published.tag)?.revisionName;
    assert(pinned && pinned === status.latestReadyRevisionName,
        'Hosting이 현재와 다른 Cloud Run 리비전을 연결하게 됩니다.');
    const serving = status.traffic.filter(target => target.percent > 0);
    assert(serving.length === 1 && serving[0].percent === 100 && serving[0].revisionName === pinned,
        'Hosting과 Cloud Run 운영 트래픽이 같은 리비전을 사용하지 않습니다.');
    return pinned;
}

async function readPublic(name, fetchPublic, versionName) {
    assert(name === '/index.html' || indexAsset.test(name) || pageAssets.pageAsset.test(name)
        || pageAssets.extraManifest.test(name),
        '운영 공개 자산 경로가 올바르지 않습니다.');
    const url = new URL(name, host);
    if (versionName) url.searchParams.set('hosting-version', versionName.split('/').at(-1));
    const response = await fetchPublic(url, { signal: AbortSignal.timeout(30000), redirect: 'error' });
    assert(response.ok, '운영 공개 자산을 읽을 수 없습니다. ' + name + ' (HTTP ' + response.status + ')');
    if (name !== '/index.html') {
        assert(!response.headers.get('content-type')?.includes('text/html'), '공개 자산 대신 HTML을 받았습니다. ' + name);
    }
    return Buffer.from(await response.arrayBuffer());
}

function readIndex(html) {
    const published = JSON.parse(html.match(marker)?.[1] ?? 'null');
    assert(/^\/_card-suggestions\/[a-f0-9]{24}\/$/.test(published?.directory)
        && published.manifest?.version === 4, '운영 카드 추천 색인 설정을 확인할 수 없습니다.');
    return published;
}

async function downloadLegacy(files, output, fetchPublic) {
    const downloads = new Map();
    await Promise.all(files.filter(file => indexAsset.test(file.path)).map(async file => {
        if (!downloads.has(file.hash)) downloads.set(file.hash, readPublic(file.path, fetchPublic));
        const content = await downloads.get(file.hash);
        const destination = path.join(output, file.path.slice(1));
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(destination, content);
    }));
}

// 열려 있는 탭은 배포 후에도 이전 HTML의 지연 모듈과 번역 사전을 요청한다.
// 현재 운영 문서와 부가 목록에서 참조한 한 세대만 이월한다.
async function preservePageAssets(live, html, current, output, fetchPublic) {
    const published = new Set(live.files.map(file => file.path));
    const previous = new Set(Array.from(html.matchAll(/"(\/_page\/[^"]+)"/g), match => match[1]));
    const manifests = [...published].filter(name => pageAssets.extraManifest.test(name));
    assert(manifests.length <= 1, '운영 화면의 부가 파일 목록이 여러 개입니다.');
    if (manifests.length) {
        const [name] = manifests;
        const raw = await readPublic(name, fetchPublic, live.versionName);
        assert.equal(pageAssets.contentHash(raw), pageAssets.extraManifest.exec(name)[1], '부가 파일 목록 내용이 주소와 다릅니다.');
        const entries = JSON.parse(raw);
        assert(Array.isArray(entries) && entries.every(key => typeof key === 'string'
            && pageAssets.pageAsset.test(key) && published.has(key)), '운영 부가 파일 목록을 확인해 주세요.');
        for (const key of entries) previous.add(key);
    }
    const pending = [...previous].filter(name => !current.has(name));
    for (let i = 0; i < pending.length; i += 6) {
        await Promise.all(pending.slice(i, i + 6).map(async name => {
            const match = pageAssets.pageAsset.exec(name);
            assert(match && published.has(name), '운영 HTML과 화면 파일 목록이 일치하지 않습니다.');
            const body = await readPublic(name, fetchPublic, live.versionName);
            assert.equal(pageAssets.contentHash(body), match[1], '운영 화면 파일 내용이 주소와 다릅니다. ' + name);
            const target = path.join(output, name.slice(1));
            await fs.mkdir(path.dirname(target), { recursive: true });
            await fs.writeFile(target, body);
        }));
    }
    return pending.length;
}

async function rebuildIndex(published, source, output) {
    const { directory, manifest } = published;
    const current = path.join(output, directory.slice(1));
    const names = [manifest.hot, manifest.prefix, manifest.index, manifest.indexBinary, manifest.indexColumns, 'priority.bin'];
    const snapshot = await fs.mkdtemp(path.join(os.tmpdir(), 'ygo-hosting-index-'));
    try {
        for (const name of names) {
            assert(indexAsset.test(directory + name), '색인 매니페스트의 파일명이 올바르지 않습니다.');
            const target = name === 'priority.bin' ? 'priority-gzip.txt' : name;
            await fs.copyFile(path.join(current, name), path.join(snapshot, target));
        }
        const columns = await fs.readFile(path.join(snapshot, manifest.indexColumns));
        const brotli = brotliCompressSync(gunzipSync(columns), {
            params: { [constants.BROTLI_PARAM_QUALITY]: 3 },
        });
        await fs.writeFile(path.join(snapshot, manifest.indexColumns.replace('index-columns-', 'index-columns-br-')), brotli);
        await fs.writeFile(path.join(snapshot, 'manifest.json'), JSON.stringify(manifest));
        return prepare(snapshot, source, output);
    } finally {
        await fs.rm(snapshot, { recursive: true, force: true });
    }
}

// 공개 주소만 스테이징 사본에서 전환한다. Firebase·추천 색인 원본과 인증 호스트 목록은 유지한다.
const primary = 'https://ygosynapse.com';
const primaryFiles = ['index.html', 'landing/index.html', 'robots.txt', 'sitemap.xml'];
function primaryContent(name, source) {
    assert(primaryFiles.includes(name) && source.includes(host + '/'), '대표 주소 대상 파일을 확인해 주세요.');
    let content = source.replaceAll(host + '/', primary + '/');
    if (name === 'landing/index.html') {
        const canonical = '<link rel="canonical" href="' + primary + '/landing/">';
        assert(content.includes(canonical));
        content = content.replace(canonical, canonical + '\n  <meta property="og:url" content="' + primary + '/landing/">')
            .replace(/(\/landing\/landing\.js\?v=[^"]+)/, '$1-primary');
    }
    return content;
}

async function prepareHosting({ root, live, configuration, fetchPublic = fetch, primaryDomain = false, suggestionIndex }) {
    const site = configuration.hosting;
    const source = path.join(root, site.public);
    const relativeOutput = '.firebase/production-hosting';
    const output = path.join(root, relativeOutput);
    const liveHtml = (await readPublic('/index.html', fetchPublic, live.versionName)).toString('utf8');
    const published = readIndex(liveHtml);
    const usePrimary = primaryDomain || liveHtml.includes('<link rel="canonical" href="' + primary + '/">');
    assert(live.files.some(file => file.path === published.directory + 'worker.js'),
        '운영 HTML과 Hosting 파일 목록이 서로 다른 카드 추천 색인을 사용합니다.');
    // 카탈로그 교체 때만 새 색인을 지정한다. 이전 페이지에 필요한 파일과 헤더는 계속 보존한다.
    if (suggestionIndex !== undefined) {
        assert(suggestionIndex.trim(), '새 카드 추천 색인 폴더를 지정해 주세요.');
        const manifest = JSON.parse(await fs.readFile(path.join(suggestionIndex, 'manifest.json'), 'utf8'));
        for (const field of ['names', 'numbers']) {
            assert(manifest.counts?.[field] > 0, '새 카드 추천 색인에 이름 또는 번호가 없습니다.');
            if (published.manifest.dated?.[field] > 0) {
                assert(manifest.dated?.[field] > 0, '새 카드 추천 색인의 발매일 자료가 빠졌습니다.');
            }
        }
    }
    await fs.rm(output, { recursive: true, force: true });
    await fs.cp(source, output, { recursive: true });
    await downloadLegacy(live.files, output, fetchPublic);
    const next = suggestionIndex === undefined
        ? await rebuildIndex(published, source, output)
        : prepare(suggestionIndex, source, output);
    if (usePrimary) {
        for (const name of primaryFiles) {
            const target = path.join(output, name);
            await fs.writeFile(target, primaryContent(name, await fs.readFile(target, 'utf8')));
        }
    }
    const current = await pageAssets.stagePageAssets(output);
    const preservedPageAssets = await preservePageAssets(live, liveHtml, current, output, fetchPublic);
    const headers = live.config.headers.filter(entry => indexHeader.test(entry.glob)
        && !entry.glob.startsWith(next.directory));
    const generated = [...headers, ...next.headers].map(({ glob, headers }) => ({
        source: glob, headers: Object.entries(headers).map(([key, value]) => ({ key, value })),
    }));
    for (const source of [pageAssets.prefix + '**', '/vendor/ui/*.{woff,woff2,ttf,css,js}']) {
        generated.push({ source, headers: [{ key: 'Cache-Control', value: pageAssets.immutable }] });
    }
    const result = { ...configuration, hosting: { ...site, public: relativeOutput, headers: [...site.headers, ...generated] } };
    await fs.writeFile(path.join(root, 'firebase.production.generated.json'), JSON.stringify(result, null, 2) + '\n');
    return { directory: next.directory, preserved: live.files.filter(file => indexAsset.test(file.path)).length,
        preservedPageAssets };
}

async function main() {
    const { values } = parseArgs({ options: {
        'primary-domain': { type: 'boolean' },
        'verify-baseline': { type: 'boolean' },
        'suggestion-index': { type: 'string' },
    } });
    assert(!values['verify-baseline'] || values['suggestion-index'] === undefined,
        '운영 상태 검증 시에는 색인을 다시 지정할 수 없습니다.');
    const { GoogleAuth } = require('../functions/node_modules/google-auth-library');
    const client = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient();
    const root = process.cwd();
    const configuration = JSON.parse(await fs.readFile(path.join(root, 'firebase.json'), 'utf8'));
    const stagingRecord = path.join(root, '.firebase/production-hosting-baseline.json');
    const live = await liveHosting(client);
    const revision = await checkCloudRun(client, configuration.hosting, live.config);
    if (values['verify-baseline']) {
        const baseline = JSON.parse(await fs.readFile(stagingRecord, 'utf8'));
        assert.equal(live.versionName, baseline.versionName, '배포 준비 중 운영 Hosting이 바뀌었습니다.');
        assert.equal(revision, baseline.revision, '배포 준비 중 운영 Cloud Run 연결이 바뀌었습니다.');
        return;
    }
    const result = await prepareHosting({ root, live, configuration,
        primaryDomain: values['primary-domain'], suggestionIndex: values['suggestion-index'] });
    await fs.writeFile(stagingRecord, JSON.stringify({ versionName: live.versionName, revision }));
    console.log(JSON.stringify({ ...result, version: live.versionName, revision }));
}

if (require.main === module) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { checkCloudRun, prepareHosting, primaryContent, primaryFiles };
