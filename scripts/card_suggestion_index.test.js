'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { brotliCompressSync, brotliDecompressSync, constants, gzipSync, gunzipSync } = require('node:zlib');
const { build } = require('./build-card-suggestion-index.cjs');
const { prepare } = require('./prepare-card-suggestion-hosting.cjs');
const { checkCloudRun, prepareHosting } = require('./prepare-production-hosting.cjs');
const { createLocalPreview } = require('../transition/api/local-preview.cjs');
const { normalize, rankSuggestions, applySearchCounts, prioritySuggestions } = require('../public/card-name-autocomplete.js');
const YgoCardSuggestionIndexData = require('../public/card-suggestion-index-data.js');
const { searchPackedIndex, prepareSearchCountCandidates } = YgoCardSuggestionIndexData;
const { countsByWindow } = require('../public/card-suggestion-usage.js');

const names = [
    ['푸른 눈의 백룡', 58], ['진 푸른 눈의 백룡', 6], ['푸른 눈', 2], ['푸른 눈', 11],
    ['푸른 눈', 2], ['푸른 눈으뜸', 12], ['푸른 눈으로', 14], ['별을 품은 카드', 15],
    ['달과 바다', 21], ['달괄', 22], ['달고', 23], ['마른 낙엽', 25], ['화산, "분화"', 31],
    ['KR0', 3], ['KR0 빛', 9], ['DKR0', 5], ['竜の王', 13], ['絵𠮷竜', 43],
    ['가나다'.normalize('NFD'), 62], ['가나다', 63],
    ['블랙 매지션', 64], ['블랙 맺음', 65], ['초 블랙 매지션', 66], ['A 매지션', 67],
    ['블랙 매지션 걸', 68], ['블랙 매지션 드래곤', 69],
    ...Array.from({ length: 12 }, (_, i) => [`가나 카드 ${i}`, 100 + i]),
];
const numbers = [
    ['KR0', 3], ['KR0', 8], ['KR0', 8], ['KR001', 11], ['KR002', 13], ['KR 012', 17],
    ['A-KR001', 19], ['Z-KR055', 23], ['0', 29], ['001', 31], ['Q-0', 37], ['PP01-JP008', 41],
    ['Q?[0]', 35], ['KR123', 39], ['不明1号', 47], ['∴竜-2', 53],
];

function writeCsv(file, rows) {
    const records = rows.map(([value, cid]) => `"${value.replaceAll('"', '""')}",${cid}`);
    fs.writeFileSync(file, ['value,cid', ...records, ''].join('\r\n'));
}

test('Hosting은 후보와 정렬 자료를 보존한 작은 전체 열 색인을 제공한다', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-suggestion-hosting-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const snapshot = path.join(directory, 'snapshot');
    const output = path.join(directory, 'hosting');
    const web = path.join(__dirname, '../public');
    writeCsv(path.join(directory, 'names.csv'), names);
    writeCsv(path.join(directory, 'numbers.csv'), numbers);
    const manifest = build(directory, snapshot);
    const first = prepare(snapshot, web, output);
    const asset = name => fs.readFileSync(path.join(output, first.directory.slice(1), name));
    assert.deepEqual(asset('priority.bin'), fs.readFileSync(path.join(snapshot, 'priority-gzip.txt')));
    assert.deepEqual(asset('priority.json'), gunzipSync(asset('priority.bin')));
    const original = gunzipSync(fs.readFileSync(path.join(snapshot, manifest.indexColumns)));
    const compact = asset('startup-index');
    assert.ok(compact.length < original.length);
    const metadata = JSON.parse(compact.toString('utf8', 4, 4 + compact.readUInt32LE(0)));
    assert.equal(metadata.names.prefixStride, 8);
    assert.equal(metadata.numbers.prefixStride, 32);
    const decoded = YgoCardSuggestionIndexData.unpackBinaryIndex(compact, manifest.counts, true);
    const baseline = YgoCardSuggestionIndexData.unpackBinaryIndex(original, manifest.counts, true);
    for (const field of ['names', 'numbers']) {
        for (let row = 0; row < baseline[field].length; row++) {
            assert.deepEqual(decoded[field].at(row), baseline[field].at(row));
        }
    }
    for (const field of ['namePostings', 'nameJamoPostings', 'numberPostings']) {
        assert.equal(decoded[field].keyCount, Object.keys(baseline[field].keys).length);
    }
    assert.equal(decoded.namePostings.keyWidth, 4);
    const queries = [...names, ...numbers].map(([value]) => value);
    queries.push('블랙 맺', '블랙 매짓', '말', 'ㅏ', 'ㄱㄴ', '𠮷竜', 'KR', '일치하지 않는 카드');
    for (const query of queries) {
        for (const field of [undefined, 'name', 'no']) {
            assert.deepEqual(searchPackedIndex(query, field, 5, decoded), searchPackedIndex(query, field, 5, baseline));
        }
    }
    assert.equal(first.headers[1].headers['Content-Encoding'], undefined);
    assert.equal(first.headers[1].headers['X-Ygo-Suggestion-Index'], manifest.indexColumns);
    const html = fs.readFileSync(path.join(output, 'index.html'), 'utf8');
    assert.ok(html.includes(first.directory));
    assert.ok(html.includes('"priorityJson":true'));
    const manifestFile = path.join(snapshot, 'manifest.json');
    const savedManifest = JSON.parse(fs.readFileSync(manifestFile));
    fs.writeFileSync(manifestFile, JSON.stringify({ ...savedManifest, generatedAt: '2026-12-10' }));
    assert.equal(prepare(snapshot, web, output).directory, first.directory);

    const root = path.join(directory, 'production');
    fs.cpSync(web, path.join(root, 'public'), { recursive: true });
    const oldDirectory = '/_card-suggestions/' + 'a'.repeat(24) + '/';
    const cache = { 'Cache-Control': 'public, max-age=31536000, immutable' };
    const live = {
        config: { headers: [{ glob: oldDirectory + '**', headers: cache }, ...first.headers] },
        files: [...first.files.filter(name => name.startsWith(first.directory)), oldDirectory + 'worker.js']
            .map(name => ({ path: name, hash: name })),
    };
    const fetchPublic = async url => new Response(url.pathname.startsWith(oldDirectory)
        ? 'previous worker' : fs.readFileSync(path.join(output, url.pathname.slice(1))));
    const configuration = { hosting: { public: 'public', headers: [] } };
    const staged = await prepareHosting({ root, live, configuration, fetchPublic });
    const config = JSON.parse(fs.readFileSync(path.join(root, 'firebase.production.generated.json')));
    const published = path.join(root, config.hosting.public);
    assert.equal(staged.directory, first.directory);
    assert.equal(fs.readFileSync(path.join(published, oldDirectory.slice(1), 'worker.js'), 'utf8'), 'previous worker');
    const publishedHtml = fs.readFileSync(path.join(published, 'index.html'), 'utf8');
    const script = publishedHtml.match(/src="(\/_page\/[a-f0-9]{24}\/script\.js)"/)[1];
    assert.ok(publishedHtml.includes('href="' + script + '"'));
    assert.deepEqual(fs.readFileSync(path.join(published, script)), fs.readFileSync(path.join(web, 'script.js')));
    assert.equal(publishedHtml.match(/<script id="published-card-suggestion-index".*?<\/script>/)[0],
        html.match(/<script id="published-card-suggestion-index".*?<\/script>/)[0]);
    assert.ok(config.hosting.headers.some(entry => entry.source === '/_page/**' &&
        entry.headers.some(header => header.key === 'Cache-Control' && header.value.includes('immutable'))));
    assert.ok(config.hosting.headers.some(header => header.source === oldDirectory + '**'));
    assert.ok(config.hosting.headers.some(header => header.source === first.directory + 'startup-index'));

    assert.equal(staged.preservedPageAssets, 0, '기존 SPA에는 해시 화면 파일이 없다.');
    await t.test('열린 탭의 직전 화면 파일만 보존하고 누락·변조된 자산은 배포하지 않는다', async () => {
        const previous = new Map();
        const changed = ['management-locations.js', 'styles/layout.css', 'i18n/messages/zh-Hans/home.json'];
        for (const name of changed) {
            const url = [...publishedHtml.matchAll(/"(\/_page\/[a-f0-9]{24}\/[^"]+)"/g)]
                .map(match => match[1]).find(url => url.endsWith('/' + name));
            assert.ok(url, name);
            previous.set(url, fs.readFileSync(path.join(published, url)));
        }
        // 이 테스트만 별도의 배포 원본을 사용한다.
        const release = path.join(directory, 'page-update');
        const source = path.join(release, 'public');
        fs.cpSync(web, source, { recursive: true });
        for (const name of changed) fs.appendFileSync(path.join(source, name), '\n');
        const files = [...live.files, ...[...previous.keys()].map(path => ({ path }))];
        const requests = [];
        const prepareRelease = (content = publishedHtml, read = name => new Response(previous.get(name))) =>
            prepareHosting({ root: release, configuration, live: { ...live, files, versionName: 'sites/ygo-synapse/versions/abc' },
                fetchPublic: async url => {
                    if (url.pathname === '/index.html') return new Response(content);
                    if (!url.pathname.startsWith('/_page/')) return fetchPublic(url);
                    assert.equal(url.searchParams.get('hosting-version'), 'abc');
                    requests.push(url.pathname);
                    return read(url.pathname);
                } });
        const result = await prepareRelease();
        assert.equal(result.preservedPageAssets, previous.size);
        assert.deepEqual(requests.sort(), [...previous.keys()].sort());
        const destination = path.join(release, config.hosting.public);
        const currentHtml = fs.readFileSync(path.join(destination, 'index.html'), 'utf8');
        for (const [name, bytes] of previous) {
            assert.deepEqual(fs.readFileSync(path.join(destination, name)), bytes);
            assert.ok(!currentHtml.includes(name));
        }
        // 직전 HTML에서 사라진 더 오래된 파일은 다음 배포에 누적하지 않는다.
        const repeated = await prepareRelease(currentHtml);
        assert.equal(repeated.preservedPageAssets, 0);
        for (const name of previous.keys()) assert.ok(!fs.existsSync(path.join(destination, name)));
        await assert.rejects(prepareRelease(publishedHtml, () => new Response('wrong')), /내용이 주소와 다릅니다/);
        await assert.rejects(prepareRelease(publishedHtml, () => new Response('', { status: 404 })), /HTTP 404/);
        await assert.rejects(prepareRelease(publishedHtml + '"/_page/../../private/file.js"'), /파일 목록/);
    });

    await t.test('별도 페이지와 지연 파일은 하위 파일 변경을 반영하고 직전 배포의 의존성도 복구한다', async () => {
        const { pageAsset, extraManifest, contentHash } = require('../transition/api/page-assets.cjs');
        const get = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');
        const files = fs.readdirSync(published, { recursive: true }).map(name => '/' + name.split(path.sep).join('/'))
            .filter(name => pageAsset.test(name) || extraManifest.test(name));
        const manifest = files.find(key => extraManifest.test(key));
        const extra = JSON.parse(get(published, manifest));
        const current = new Set([...extra, ...Array.from(publishedHtml.matchAll(/"(\/_page\/[^"]+)"/g), m => m[1])]);
        assert.deepEqual(current, new Set(files.filter(name => pageAsset.test(name))));
        for (const file of current) {
            assert.equal(contentHash(fs.readFileSync(path.join(published, file))), pageAsset.exec(file)[1], file);
        }
        const asset = name => {
            const url = files.find(key => key.endsWith('/' + name));
            assert.ok(url, name);
            return url;
        };
        for (const [parent, name] of [
            ['index.html', 'card-suggestion-usage.js'], ['index.html', 'card-suggestion-index.js'],
            ['landing/index.html', 'styles/layout.css'], ['landing/index.html', 'landing/landing.js'],
            ['notice.html', 'i18n/browser.js'], ['discord-popup.html', 'discord-popup.js'],
            ['palette/specimen.js', 'palette/examples.js'], ['demo/session.js', 'demo/cards.json'],
            ['onboarding.js', 'demo/session.js'], ['backend/supabase.js', 'demo/session.js'],
            ['photo-card-search.js', 'photo-card-worker.js'], ['photo-card-worker.js', 'vendor/opencv.js'],
            ['photo-card-model-worker.js', 'vendor/ort.min.js'], ['landing/search.js', 'card-suggestion-index.js'],
        ]) {
            assert.ok(get(published, parent.endsWith('.html') ? parent : asset(parent)).includes(asset(name)), parent);
        }
        const root = path.join(directory, 'extra-update');
        fs.cpSync(web, path.join(root, 'public'), { recursive: true });
        for (const name of ['demo/cards.json', 'landing/landing.js']) fs.appendFileSync(path.join(root, 'public', name), '\n');
        const update = (read = name => fs.readFileSync(path.join(published, name))) => prepareHosting({
            root, configuration, live: { ...live, files: [...live.files, ...files.map(path => ({ path }))] },
            fetchPublic: url => url.pathname === '/index.html' || url.pathname.startsWith('/_page/')
                ? new Response(read(url.pathname)) : fetchPublic(url),
        });
        const next = await update();
        const dest = path.join(root, config.hosting.public);
        assert.equal(next.preservedPageAssets, 5);
        for (const name of ['demo/cards.json', 'demo/session.js', 'onboarding.js', 'backend/supabase.js', 'landing/landing.js']) {
            assert.equal(get(dest, asset(name)), get(published, asset(name)));
        }
        assert.ok(!get(dest, 'landing/index.html').includes(asset('landing/landing.js')));
        assert.ok(!get(dest, 'index.html').includes(asset('onboarding.js')));
        assert.ok(get(dest, 'index.html').includes(script));
        assert.ok(!fs.existsSync(path.join(dest, manifest)));
        await assert.rejects(update(name => name === manifest ? '[]' : get(published, name)), /부가 파일 목록 내용/);
    });

    const replacement = path.join(directory, 'replacement');
    writeCsv(path.join(directory, 'names.csv'), [...names, ['특별 배포판', -1]]);
    writeCsv(path.join(directory, 'numbers.csv'), [...numbers, ['TEST-EN001', -1]]);
    fs.writeFileSync(path.join(directory, 'release_names.csv'), 'cid,releaseDate\n-1,2025-01-01\n');
    fs.writeFileSync(path.join(directory, 'release_numbers.csv'), 'value,cid,releaseDate\nTEST-EN001,-1,2025-01-01\n');
    const next = build(directory, replacement);
    const options = { root, live, configuration, fetchPublic };
    await assert.rejects(prepareHosting({ ...options, suggestionIndex: '' }), /색인 폴더/);
    const updated = await prepareHosting({ ...options, suggestionIndex: replacement });
    assert.notEqual(updated.directory, first.directory);
    const assetPath = (folder, file) => path.join(published, folder.slice(1), file);
    assert.deepEqual(fs.readFileSync(assetPath(first.directory, 'worker.js')), asset('worker.js'));
    const nextHtml = fs.readFileSync(path.join(published, 'index.html'), 'utf8');
    assert.ok(nextHtml.includes(updated.directory));
    const updatedConfig = JSON.parse(fs.readFileSync(path.join(root, 'firebase.production.generated.json')));
    for (const folder of [first.directory, updated.directory]) {
        assert.ok(updatedConfig.hosting.headers.some(header => header.source === folder + 'startup-index'));
    }
    const updatedIndex = YgoCardSuggestionIndexData.unpackBinaryIndex(
        fs.readFileSync(assetPath(updated.directory, 'startup-index')), next.counts, true);
    for (const field of ['names', 'numbers']) {
        const rows = Array.from({ length: updatedIndex[field].length }, (_, i) => updatedIndex[field].at(i));
        assert.equal(rows.find(row => row[2] === -1)?.[3], 20250101);
    }
    const updatedLive = { ...live, files: [...live.files, { path: updated.directory + 'worker.js' }] };
    await assert.rejects(prepareHosting({ ...options, live: updatedLive,
        fetchPublic: async () => new Response(nextHtml), suggestionIndex: snapshot }), /발매일/);
});

test('운영 Hosting이 0% Cloud Run 후보 리비전으로 바뀌는 배포를 차단한다', async () => {
    const service = { serviceId: 'ygo-supabase-production', region: 'asia-northeast3' };
    const configuration = { rewrites: [{ source: '/api/v2/**', run: { ...service, pinTag: true } }] };
    const live = { rewrites: [{ glob: '/api/v2/**', run: { ...service, tag: 'artwork' } }] };
    const status = {
        latestReadyRevisionName: 'artwork-revision',
        traffic: [
            { revisionName: 'artwork-revision', tag: 'artwork' },
            { revisionName: 'artwork-revision', percent: 100 },
        ],
    };
    const client = { request: async () => ({ data: { status } }) };
    assert.equal(await checkCloudRun(client, configuration, live), 'artwork-revision');
    status.latestReadyRevisionName = 'new-candidate';
    await assert.rejects(checkCloudRun(client, configuration, live), /다른 Cloud Run 리비전/);
});

test('같은 색인을 다시 생성해도 기존 압축 파일과 보고 크기를 보존한다', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-suggestion-rebuild-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const destination = path.join(directory, 'index');
    writeCsv(path.join(directory, 'names.csv'), [['블랙 매지션', 64]]);
    writeCsv(path.join(directory, 'numbers.csv'), [['KR0', 64]]);
    const initial = build(directory, destination);
    const binary = path.join(destination, initial.indexBinary);
    const columns = path.join(destination, initial.indexColumns);
    const brotli = path.join(destination, initial.indexColumns.replace(/^index-columns-/, 'index-columns-br-'));
    const binaryBytes = gzipSync(gunzipSync(fs.readFileSync(binary)), { level: 0 });
    const columnData = gunzipSync(fs.readFileSync(columns));
    const columnBytes = gzipSync(columnData, { level: 0 });
    const brotliBytes = brotliCompressSync(columnData, { params: { [constants.BROTLI_PARAM_QUALITY]: 0 } });
    fs.writeFileSync(binary, binaryBytes);
    fs.writeFileSync(columns, columnBytes);
    fs.writeFileSync(brotli, brotliBytes);

    const rebuilt = build(directory, destination);
    assert.equal(rebuilt.bytes.indexBinary, binaryBytes.length);
    assert.equal(rebuilt.bytes.indexColumns, columnBytes.length);
    assert.equal(rebuilt.bytes.indexColumnsBrotli, brotliBytes.length);
    assert.deepEqual(fs.readFileSync(binary), binaryBytes);
    assert.deepEqual(fs.readFileSync(columns), columnBytes);
    assert.deepEqual(fs.readFileSync(brotli), brotliBytes);

    fs.unlinkSync(columns);
    const missingGzip = build(directory, destination);
    assert.deepEqual(gunzipSync(fs.readFileSync(columns)), columnData);
    assert.deepEqual(fs.readFileSync(brotli), brotliBytes);
    assert.equal(missingGzip.bytes.indexColumnsBrotli, brotliBytes.length);

    fs.writeFileSync(columns, columnBytes);
    fs.unlinkSync(brotli);
    const missingBrotli = build(directory, destination);
    assert.deepEqual(brotliDecompressSync(fs.readFileSync(brotli)), columnData);
    assert.deepEqual(fs.readFileSync(columns), columnBytes);
    assert.equal(missingBrotli.bytes.indexColumns, columnBytes.length);
});

test('5005 공개 자소 대체 조회는 사전 후보와 전체 색인을 같은 매칭으로 검색한다', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-suggestion-http-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const publicRoot = path.join(directory, 'public');
    const snapshot = path.join(publicRoot, '_local-card-suggestions');
    const matchingAssets = ['card-name-autocomplete.js', 'card-suggestion-index-data.js',
        'vendor/ui/1c892e8a26f8b37e51cd118e4cc61d864de6e4fc1f1df5d3386bdfe5277a0b7f.js'];
    for (const asset of matchingAssets) {
        const destination = path.join(publicRoot, asset);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(path.join(__dirname, '../public', asset), destination);
    }
    fs.writeFileSync(path.join(publicRoot, 'index.html'), '<html lang="ko" data-backend="supabase"></html>');
    writeCsv(path.join(directory, 'names.csv'), [
        ['블랙 매지션', 64], ['블랙 매지션 걸', 68], ['사이버 드래곤 노바', 80],
    ]);
    writeCsv(path.join(directory, 'numbers.csv'), numbers);
    build(directory, snapshot);
    const remoteRequests = [];
    const local = createLocalPreview({
        webRoot: publicRoot,
        fetchImpl: async url => {
            remoteRequests.push(url);
            return Response.json({ success: true, cards: [] });
        },
        logAutocompleteTiming() {},
    });
    await new Promise(resolve => local.server.listen(0, '127.0.0.1', resolve));
    t.after(() => local.close());
    const origin = `http://127.0.0.1:${local.server.address().port}`;
    const home = await fetch(origin);
    assert.match(await home.text(), /data-local-card-candidates="1"/);

    const suggest = (q, extra = {}) => fetch(`${origin}/api/v2/search?` + new URLSearchParams({
        q, mode: 'autocomplete', view: 'candidates', source: 'local', limit: '5', ...extra,
    }));
    for (const query of ['블랙 맺', '블랙 매짓']) {
        const response = await suggest(query);
        assert.equal(response.status, 200);
        assert.equal((await response.json()).suggestions[0].value, '블랙 매지션');
    }
    const priority = JSON.parse(gunzipSync(fs.readFileSync(path.join(snapshot, 'priority-gzip.txt'))));
    assert.equal(Object.hasOwn(priority.queries, '사이버드래곤놉'), false);
    const full = await suggest('사이버 드래곤 놉', { field: 'name', limit: '8' });
    assert.deepEqual((await full.json()).suggestions[0], { type: 'name', value: '사이버 드래곤 노바', cid: '80' });
    assert.equal(remoteRequests.length, 0);

    const invalid = await suggest('블랙 맺', { field: 'number' });
    assert.equal(invalid.status, 400);
    fs.unlinkSync(path.join(snapshot, 'manifest.json'));
    const missing = await suggest('블랙 맺');
    assert.deepEqual(await missing.json(), { success: true, suggestions: null });
    const unchanged = await fetch(origin + '/api/v2/search?q=KR0&mode=autocomplete');
    assert.equal(unchanged.status, 200);
    assert.equal(remoteRequests.length, 1);
});

function canonicalCandidates(rows, type, byCid) {
    const cidsByValue = new Map();
    for (const [value, cid] of rows) {
        if (!cidsByValue.has(value)) cidsByValue.set(value, new Set());
        cidsByValue.get(value).add(cid);
    }
    return [...cidsByValue].flatMap(([value, cids]) => {
        if (!byCid && cids.size > 1) return [{ type, value }];
        return [...cids].map(cid => ({ type, value, cid: String(cid) }));
    });
}

async function readColumns(destination, manifest, expectedBytes) {
    assert.equal(manifest.indexColumns, manifest.index.replace(/^index-/, 'index-columns-v2-'));
    const file = fs.readFileSync(path.join(destination, manifest.indexColumns));
    assert.equal(file.length, expectedBytes);
    const worker = fs.readFileSync(path.join(__dirname, '../public/card-suggestion-worker.js'), 'utf8');
    const read = vm.runInNewContext(worker + '\nreadBinaryIndex', {
        Response, DecompressionStream, TextDecoder, YgoCardSuggestionIndexData, self: { addEventListener() {} },
    });
    return read(new Response(file), manifest.counts, true);
}

test('음수 CID를 단일 후보와 여러 수록판에서 보존하고 양수 CID 및 날짜와 함께 조회한다', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-signed-cids-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const destination = path.join(directory, 'index');
    const hosting = path.join(directory, 'hosting');
    writeCsv(path.join(directory, 'names.csv'), [
        ['특별 카드', -1], ['경계값 카드', -2147483648], ['공통 카드', 2147483647], ['공통 카드', -2],
    ]);
    writeCsv(path.join(directory, 'numbers.csv'), [
        ['SP-001', -1], ['SP-002', -2147483648], ['SP-003', 2147483647], ['SP-003', -2],
    ]);
    fs.writeFileSync(path.join(directory, 'release_names.csv'),
        'cid,releaseDate\n-1,2026-06-01\n-2,2010-03-01\n2147483647,2022-01-01\n');
    fs.writeFileSync(path.join(directory, 'release_numbers.csv'),
        'value,cid,releaseDate\nSP-001,-1,2026-06-01\nSP-003,-2,2010-03-01\n');
    fs.writeFileSync(path.join(directory, 'card_types.csv'),
        'cid,cardType\n-1,Monster\n-2147483648,Trap\n2147483647,Spell\n');
    const manifest = build(directory, destination);
    const columns = await readColumns(destination, manifest, manifest.bytes.indexColumns);
    const published = prepare(destination, path.join(__dirname, '../public'), hosting);
    const asset = file => fs.readFileSync(path.join(hosting, published.directory, file));
    const compact = YgoCardSuggestionIndexData.unpackBinaryIndex(asset('startup-index'), manifest.counts, true);
    const binary = YgoCardSuggestionIndexData.unpackBinaryIndex(gunzipSync(asset(manifest.indexBinary)), manifest.counts, false);
    const priority = JSON.parse(asset('priority.json'));
    assert.equal(prioritySuggestions(priority, '특', undefined, 5)[0].cid, '-1');
    const page = {
        addEventListener() {},
        YgoCardNameAutocomplete: require('../public/card-name-autocomplete.js'),
        YgoCardSuggestionStartup: { manifest: Promise.resolve(manifest), priority: Promise.resolve(priority) },
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/card-suggestion-index.js'), 'utf8'), page);
    await new Promise(resolve => setImmediate(resolve));
    const { cardType } = page.YgoCardSuggestionIndex;
    assert.equal(cardType('-1'), 'Monster');
    assert.equal(cardType(-2147483648), 'Trap');
    assert.equal(cardType('2147483647'), 'Spell');
    assert.equal(cardType('-2'), undefined);
    delete priority.cardTypes;
    assert.equal(cardType('-1'), undefined);
    for (const index of [binary, columns, compact]) {
        assert.deepEqual(searchPackedIndex('특별', undefined, 5, index),
            [{type:'name', value:'특별 카드', cid:'-1', releaseDate:20260601}]);
        assert.deepEqual(searchPackedIndex('SP-001', 'no', 5, index),
            [{type:'number', value:'SP-001', cid:'-1', releaseDate:20260601}]);
        assert.equal(searchPackedIndex('경계값', undefined, 5, index)[0].cid, '-2147483648');
        assert.equal(searchPackedIndex('SP-002', undefined, 5, index)[0].cid, '-2147483648');
        assert.equal(searchPackedIndex('공통', undefined, 5, index)[0].cid, undefined);
        assert.equal(searchPackedIndex('SP-003', 'no', 5, index)[0].cid, undefined);
        assert.deepEqual(searchPackedIndex('공통', 'name', 5, index).map(row => [row.cid,row.releaseDate]),
            [['2147483647',20220101], ['-2',20100301]]);
        const counted = prepareSearchCountCandidates(index, [['특별카드',[1,0]], ['sp-001',[2,0]]]);
        assert.equal(counted.groupedNames[0].cid, '-1');
        assert.equal(counted.numbers[0].cid, '-1');
    }
});

test('추천 색인과 발매일 CSV는 0·비표준 표기·정수 범위 밖의 CID를 거부한다', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-invalid-cids-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    for (const cid of ['0','-0','01','-01','+1','-2147483649','2147483648']) {
        writeCsv(path.join(directory, 'names.csv'), [['테스트',cid]]);
        assert.throws(() => build(directory, directory), /CID 형식/);
        fs.writeFileSync(path.join(directory, 'release_names.csv'), 'cid,releaseDate\n' + cid + ',2025-01-01\n');
        assert.throws(() => build(directory, directory), /발매일 원본/);
        fs.unlinkSync(path.join(directory, 'release_names.csv'));
    }
});

test('카드 추천 사전의 압축 자산과 조회 결과는 공통 전체 매칭과 일치한다', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-suggestion-index-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const destination = path.join(directory, 'index');
    writeCsv(path.join(directory, 'names.csv'), names);
    writeCsv(path.join(directory, 'numbers.csv'), numbers);
    const report = build(directory, destination);
    const manifest = JSON.parse(fs.readFileSync(path.join(destination, 'manifest.json'), 'utf8'));
    const decoded = new Map();
    function read(label, kind) {
        if (!decoded.has(label)) {
            const encoded = fs.readFileSync(path.join(destination, label), 'utf8');
            const bytes = Buffer.from(encoded, 'base64');
            const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 20);
            assert.equal(label, `${kind}-${digest}.txt`);
            decoded.set(label, JSON.parse(gunzipSync(bytes).toString('utf8')));
        }
        return decoded.get(label);
    }

    const hot = read(manifest.hot, 'hot');
    const prefix = read(manifest.prefix, 'prefix');
    const legacyPriority = Buffer.from(fs.readFileSync(path.join(destination, 'priority.txt'), 'utf8'), 'base64');
    const priorityBytes = fs.readFileSync(path.join(destination, 'priority-gzip.txt'));
    assert.deepEqual(priorityBytes, legacyPriority);
    assert.equal(report.bytes.priorityGzip, priorityBytes.length);
    const priority = JSON.parse(gunzipSync(priorityBytes));
    const index = read(manifest.index, 'index');
    const columns = await readColumns(destination, manifest, report.bytes.indexColumns);
    assert.equal(manifest.indexBinary, manifest.index.replace(/^index-/, 'index-binary-'));
    const encodedIndex = fs.readFileSync(path.join(destination, manifest.indexBinary));
    assert.equal(report.bytes.indexBinary, encodedIndex.length);
    const binary = gunzipSync(encodedIndex);
    let offset = 4 + binary.readUInt32LE(0);
    const metadata = JSON.parse(binary.toString('utf8', 4, offset));
    for (const table of [metadata.namePostings, metadata.nameJamoPostings, metadata.numberPostings]) {
        const { length } = table;
        table.bytes = binary.toString('base64', offset, offset + length);
        delete table.length;
        offset += length;
    }
    assert.equal(offset, binary.length);
    assert.deepEqual(metadata, index);
    const columnName = manifest.indexColumns;
    const brotli = fs.readFileSync(path.join(destination, columnName.replace('index-columns-', 'index-columns-br-')));
    assert.equal(brotli.length, report.bytes.indexColumnsBrotli);
    assert.deepEqual(brotliDecompressSync(brotli), gunzipSync(fs.readFileSync(path.join(destination, columnName))));
    for (const key of ['names', 'numbers']) {
        const rows = Array.from({ length: columns[key].length }, (_, row) => columns[key].at(row));
        assert.deepEqual(JSON.parse(JSON.stringify(rows)), index[key]);
    }
    index.namePostings.bytes = Buffer.from(index.namePostings.bytes, 'base64');
    index.nameJamoPostings.bytes = Buffer.from(index.nameJamoPostings.bytes, 'base64');
    index.numberPostings.bytes = Buffer.from(index.numberPostings.bytes, 'base64');
    for (const key of ['namePostings', 'nameJamoPostings', 'numberPostings']) {
        assert.deepEqual(Buffer.from(columns[key].bytes), index[key].bytes);
    }
    const fields = [undefined, 'name', 'no'];
    const noCandidates = canonicalCandidates(numbers, 'number', false);
    const expectedCandidates = [
        canonicalCandidates(names, 'name', false).concat(noCandidates),
        canonicalCandidates(names, 'name', true),
        noCandidates,
    ];
    assert.equal(manifest.version, 4);
    assert.equal(manifest.priority, 1);
    assert.equal(priority.hot, manifest.hot);
    assert.equal(priority.prefix, manifest.prefix);
    assert.equal(Object.keys(priority.queries).length, manifest.counts.hot + manifest.counts.prefix);
    assert.deepEqual(manifest.counts, {
        names: new Set(names.map(([value]) => value)).size,
        numbers: noCandidates.length,
        hot: Object.keys(hot).length,
        prefix: Object.keys(prefix.queries).length,
    });
    assert.deepEqual(report.counts, manifest.counts);
    assert.deepEqual(hot.kr0[1][0], { type: 'name', value: 'KR0', cid: '3' });
    assert.deepEqual(hot.kr0[2][0], { type: 'number', value: 'KR0' });
    assert.deepEqual(hot['0'][2][0], { type: 'number', value: '0', cid: '29' });
    assert.deepEqual(searchPackedIndex('블랙 매짓', 'name', 5, index).map(row => row.value),
        ['블랙 매지션', '블랙 매지션 걸', '블랙 매지션 드래곤', '초 블랙 매지션']);
    assert.ok(searchPackedIndex('블랙 맺', 'name', 5, index).some(row => row.value === '블랙 매지션'));
    assert.ok(searchPackedIndex('짓', 'name', 5, index).some(row => row.value === '블랙 매지션'));
    assert.ok(searchPackedIndex('a맺', 'name', 5, index).some(row => row.value === 'A 매지션'));

    const queries = new Set([
        'ㅍㄹ ㄴㅇ', '푸른 눈으', '푸른 누', '푸른눈의백료', 'ㄱㄴ', '달고', '고', '화산, "분"', '가 나'.normalize('NFD'),
        '푸른 눈', '블랙 맺', '블랙 매짓', 'a맺', '짓', 'ㅐ', ' KR 0 ', '^[', '없는 카드', 'ヲ', 'foo', '9', '99', 'kr0', '0', '𠮷',
    ]);
    for (const [value] of names.concat(numbers)) {
        const chars = [...normalize(value)];
        for (let start = 0; start < chars.length; start++) {
            for (let end = start + 1; end <= chars.length; end++) {
                queries.add(chars.slice(start, end).join(''));
            }
        }
    }
    // 겹모음 별칭을 포함한 모든 즉시 결과도 셈에 넣습니다.
    for (const query of Object.keys(hot)) queries.add(query);
    assert.ok(Object.hasOwn(prefix.queries, '블랙맺'));
    assert.ok(Object.hasOwn(prefix.queries, '블랙매짓'));
    for (const query of Object.keys(prefix.queries)) queries.add(query);
    for (const input of queries) {
        const query = normalize(input);
        const checkFullIndex = [...query].length > 1;
        for (const [i, field] of fields.entries()) {
            const hotCandidates = hot[query]?.[i];
            for (const limit of [2, 5, 8, 10]) {
                const expected = rankSuggestions(input, expectedCandidates[i], limit);
                if (hotCandidates) {
                    assert.deepEqual(hotCandidates.slice(0, limit), expected,
                        `우선 후보: ${field ?? '통합'} / ${input} / ${limit}`);
                }
                if (checkFullIndex || !hotCandidates) {
                    assert.deepEqual(searchPackedIndex(query, field, limit, index), expected,
                        `압축 색인: ${field ?? '통합'} / ${input} / ${limit}`);
                }
                if (Object.hasOwn(priority.queries, query)) {
                    assert.deepEqual(prioritySuggestions(priority, query, field, limit), expected,
                        `압축 우선 후보: ${field ?? '통합'} / ${input} / ${limit}`);
                }
                if (Object.hasOwn(prefix.queries, query)) {
                    assert.deepEqual(prefix.lists[prefix.queries[query]][i].slice(0, limit), expected,
                        `이어 입력 사전: ${field ?? '통합'} / ${input} / ${limit}`);
                }
                if (checkFullIndex) {
                    assert.deepEqual(searchPackedIndex(query, field, limit, columns), expected,
                        `열 색인: ${field ?? '통합'} / ${input} / ${limit}`);
                }
            }
        }
    }
});

test('완전 일치를 보존하고 높은 검색 가점은 후보 상한 밖의 중간 일치를 올린다', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-suggestion-priority-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const destination = path.join(directory, 'index');
    writeCsv(path.join(directory, 'names.csv'), [
        ...Array.from({ length: 140 }, (_, i) => [String(i).padStart(3, '0') + ' 카드', 200 + i]),
        ...Array.from({ length: 140 }, (_, i) => [`블랙 매장지사 ${i}`, 600 + i]), ['블랙 매지션', 900],
        ['푸른', 1], ['푸른 갑', 2], ['푸른 을', 3], ['푸른 병', 4], ['진 푸른 덱', 5],
    ]);
    writeCsv(path.join(directory, 'numbers.csv'), [['KR0', 1], ['KR001', 2], ['KR002', 3], ['KR009', 4]]);
    fs.writeFileSync(path.join(directory, 'release_names.csv'),
        'cid,releaseDate\n1,2002-01-01\n2,2010-01-01\n3,2025-01-01\n4,2020-01-01\n5,2026-01-01\n');
    fs.writeFileSync(path.join(directory, 'release_numbers.csv'),
        'value,cid,releaseDate\nKR0,1,2002-01-01\nKR001,2,2010-01-01\nKR002,3,2025-01-01\nKR009,4,2020-01-01\n');
    const manifest = build(directory, destination);
    const columns = await readColumns(destination, manifest, manifest.bytes.indexColumns);
    const read = label => JSON.parse(gunzipSync(Buffer.from(fs.readFileSync(path.join(destination, label), 'utf8'), 'base64')));
    const hot = read(manifest.hot);
    const index = read(manifest.index);
    index.namePostings.bytes = Buffer.from(index.namePostings.bytes, 'base64');
    index.nameJamoPostings.bytes = Buffer.from(index.nameJamoPostings.bytes, 'base64');
    index.numberPostings.bytes = Buffer.from(index.numberPostings.bytes, 'base64');
    for (const key of ['names', 'numbers']) {
        const rows = Array.from({ length: columns[key].length }, (_, row) => columns[key].at(row));
        assert.deepEqual(JSON.parse(JSON.stringify(rows)), index[key]);
    }
    assert.deepEqual(manifest.dated, { names: 5, numbers: 4 });
    const termValues = rows => rows.map(row => row.value);
    assert.deepEqual(termValues(searchPackedIndex('블랙 매짓', 'name', 2, index)), ['블랙 매지션']);
    const base = searchPackedIndex('푸른', 'name', 2, index);
    assert.deepEqual(termValues(base), ['푸른', '푸른 을']);
    const preferred = prepareSearchCountCandidates(index, [
        ['푸른갑', [7, 0]], ['푸른을', [7, 0]], ['푸른병', [9, 0]], ['진푸른덱', [10, 10]],
        ['kr001', [5, 0]], ['등록되지않은검색어', [500, 500]],
    ]);
    assert.deepEqual(termValues(applySearchCounts('푸른', 'name', 2, base, preferred)), ['푸른', '푸른 병']);
    assert.deepEqual(termValues(applySearchCounts('푸른', 'name', 4, base, preferred)), ['푸른', '푸른 병', '푸른 을', '푸른 갑']);
    const numbers = hot.kr0[2].slice(0, 2);
    assert.deepEqual(termValues(numbers), ['KR0', 'KR002']);
    assert.deepEqual(termValues(applySearchCounts('kr0', 'no', 2, numbers, preferred)), ['KR0', 'KR001']);

    const strongMiddle = prepareSearchCountCandidates(index, [['진푸른덱', [10, 10]]]);
    assert.deepEqual(termValues(applySearchCounts('푸른', 'name', 2, base, strongMiddle)), ['푸른', '진 푸른 덱']);
    assert.equal(strongMiddle.registeredNames[0].searchBoost, 18);
    assert.equal(strongMiddle.boosts.name.get('진푸른덱'), 18);
    assert.equal(preferred.boosts.name.has('등록되지않은검색어'), false);
    assert.equal(preferred.boosts.number.get('kr001'), preferred.numbers[0].searchBoost);
});

test('기간별 확정 검색 횟수는 오늘 포함 7일과 이전 83일만 집계한다', () => {
    assert.deepEqual(countsByWindow({ 101: 90, 100: 3, 94: 4, 93: 5, 11: 7, 10: 80 }, 100), [7, 12]);
    assert.deepEqual(countsByWindow({ 100: 2, 94: 4, 93: 5, 11: 7 }, 101), [2, 9]);
});

test('분리된 우선 후보와 이어 입력 파일이 전체 색인 준비를 막지 않는다', { timeout: 5000 }, async () => {
    const hotBody = Promise.withResolvers();
    const prefixBody = Promise.withResolvers();
    const downloadsStarted = Promise.withResolvers();
    const ready = Promise.withResolvers();
    const hot = Promise.withResolvers();
    const prefixes = Promise.withResolvers();
    const requests = [];
    const messages = [];
    const name = type => type + '-' + '0'.repeat(20) + '.txt';
    const manifest = { version: 4, hot: name('hot'), index: name('index'), prefix: name('prefix'),
        counts: { names: 1, numbers: 1, hot: 1, prefix: 1 } };
    const postings = { keys: {}, bytes: '' };
    const packed = { names: [['블랙 매지션', '블랙매지션', 1]], numbers: [['KR0', 'kr0', 1]],
        namePostings: postings, nameJamoPostings: postings, numberPostings: postings };
    const compressed = value => new Response(gzipSync(JSON.stringify(value)).toString('base64'));
    const worker = fs.readFileSync(path.join(__dirname, '../public/card-suggestion-worker.js'), 'utf8');
    let receive;
    vm.runInNewContext(worker, {
        Response, DecompressionStream, atob, self: { addEventListener(_, handler) { receive = handler; } }, importScripts() {},
        YgoCardNameAutocomplete: { applySearchCounts },
        YgoCardSuggestionIndexData,
        fetch(url, options) {
            const file = url.split('/').at(-1);
            requests.push([file, options.priority]);
            if (file === manifest.hot) return hotBody.promise;
            if (file === manifest.index) return Promise.resolve(compressed(packed));
            downloadsStarted.resolve();
            return prefixBody.promise;
        },
        postMessage({ type }) {
            messages.push(type);
            if (type === 'ready') ready.resolve();
            if (type === 'hot') hot.resolve();
            if (type === 'prefixes') prefixes.resolve();
        },
    });
    receive({ data: { type: 'init', manifest, entries: [], countRevision: 0 } });
    receive({ data: { type: 'priority-fallback', manifest } });
    await downloadsStarted.promise;
    assert.deepEqual(requests, [[manifest.index, 'low'], [manifest.hot, 'high'], [manifest.prefix, 'high']]);
    await ready.promise;
    assert.deepEqual(messages, ['ready']);
    hotBody.resolve(compressed({ '0': [[], [], []] }));
    await hot.promise;
    assert.deepEqual(messages, ['ready', 'hot']);
    prefixBody.resolve(compressed({ queries: { 블랙맺: 0 }, lists: [[[], [], []]] }));
    await prefixes.promise;
    assert.deepEqual(messages, ['ready', 'hot', 'prefixes']);
});

test('동일 버전의 우선 후보는 전체 색인 전에 대체 경로로 전달한다', { timeout: 5000 }, async () => {
    const first = Promise.withResolvers();
    const ready = Promise.withResolvers();
    const full = Promise.withResolvers();
    const requests = [];
    const name = type => type + '-' + '0'.repeat(20) + '.txt';
    const manifest = { version: 4, priority: 1, hot: name('hot'), prefix: name('prefix'), index: name('index'),
        counts: { names: 1, numbers: 1, hot: 1, prefix: 1 } };
    const snapshot = { version: 1, hot: manifest.hot, prefix: manifest.prefix, rows: [], groups: [], lists: [],
        queries: { '0': 0, 블랙맺: 0 } };
    const postings = { keys: {}, bytes: '' };
    const packed = { names: [['블랙 매지션', '블랙매지션', 1]], numbers: [['KR0', 'kr0', 1]],
        namePostings: postings, nameJamoPostings: postings, numberPostings: postings };
    const compressed = value => new Response(gzipSync(JSON.stringify(value)).toString('base64'));
    const worker = fs.readFileSync(path.join(__dirname, '../public/card-suggestion-worker.js'), 'utf8');
    let receive;
    vm.runInNewContext(worker, {
        Response, DecompressionStream, atob, self: { addEventListener(_, handler) { receive = handler; } },
        importScripts() {},
        YgoCardNameAutocomplete: require('../public/card-name-autocomplete.js'),
        YgoCardSuggestionIndexData,
        fetch(url) {
            const file = url.split('/').at(-1);
            requests.push(file);
            if (file === 'priority.txt') return Promise.resolve(compressed(snapshot));
            assert.equal(file, manifest.index);
            return full.promise;
        },
        postMessage({ type }) {
            if (type === 'priority') first.resolve();
            if (type === 'ready') ready.resolve();
        },
    });
    receive({ data: { type: 'init', manifest, entries: [], countRevision: 0 } });
    receive({ data: { type: 'priority-fallback', manifest } });
    await first.promise;
    assert.deepEqual(requests, [manifest.index, 'priority.txt']);
    full.resolve(compressed(packed));
    await ready.promise;
});

test('일치하는 미리 받은 색인만 읽고 본문 실패는 같은 버전의 직접 요청으로 복구한다', { timeout: 5000 }, async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-suggestion-prefetch-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const destination = path.join(directory, 'index');
    writeCsv(path.join(directory, 'names.csv'), [['블랙 매지션', 64]]);
    writeCsv(path.join(directory, 'numbers.csv'), [['KR0', 64]]);
    const manifest = build(directory, destination);
    const columns = fs.readFileSync(path.join(destination, manifest.indexColumns));
    const worker = fs.readFileSync(path.join(__dirname, '../public/card-suggestion-worker.js'), 'utf8');
    const matching = require('../public/card-name-autocomplete.js');

    const cases = [
        { published: false, failedBody: false },
        { published: false, failedBody: true },
        { published: true, failedBody: false },
        { published: true, failedBody: true },
    ];
    for (const { published, failedBody } of cases) {
        const ready = Promise.withResolvers();
        const result = Promise.withResolvers();
        const reading = Promise.withResolvers();
        const requests = [];
        const native = new Response(gunzipSync(columns), { headers: { 'X-Ygo-Suggestion-Index': manifest.indexColumns } });
        const readBody = native.arrayBuffer.bind(native);
        let nativeReads = 0;
        native.arrayBuffer = () => {
            nativeReads++;
            reading.resolve();
            return failedBody ? Promise.reject(new Error('선요청 본문 수신 실패')) : readBody();
        };
        let receive;
        vm.runInNewContext(worker, {
            Response, DecompressionStream, TextDecoder, YgoCardNameAutocomplete: matching, YgoCardSuggestionIndexData,
            loadBundledCardMatching: published ? () => {} : undefined,
            self: { addEventListener(_, handler) { receive = handler; } }, importScripts() {},
            async fetch(url) {
                const file = url.split('/').at(-1);
                requests.push(file);
                if (file === 'startup-index') return native;
                assert.equal(file, manifest.indexColumns);
                return new Response(columns);
            },
            postMessage({ type, suggestions }) {
                if (type === 'ready') ready.resolve();
                if (type === 'result') result.resolve(suggestions);
            },
        });
        receive({ data: { type: 'prefetch' } });
        assert.deepEqual(requests, ['startup-index']);
        if (published) await reading.promise;
        assert.equal(nativeReads, Number(published));
        receive({ data: { type: 'init', manifest, entries: [], countRevision: 0 } });
        await ready.promise;
        receive({ data: { id: 1, input: 'KR0', field: 'no', limit: 5 } });
        assert.equal((await result.promise)?.[0].value, 'KR0');
        assert.equal(nativeReads, 1);
        assert.deepEqual(requests, failedBody ? ['startup-index', manifest.indexColumns] : ['startup-index']);
    }
});

test('게시 워커는 분할 색인을 한 번 조립하고 손상된 조각은 완전한 색인으로 대체한다', { timeout: 5000 }, async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ygo-suggestion-parts-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    writeCsv(path.join(directory, 'names.csv'), [['블랙 매지션', 64]]);
    writeCsv(path.join(directory, 'numbers.csv'), [['KR0', 64]]);
    const destination = path.join(directory, 'index');
    const manifest = build(directory, destination);
    const startup = gunzipSync(fs.readFileSync(path.join(destination, manifest.indexColumns)));
    const segments = Array.from({ length: 4 }, (_, i) => {
        const offset = Math.floor(startup.length * i / 4);
        return { file: `startup-index-part-${i}`, offset, length: Math.floor(startup.length * (i + 1) / 4) - offset };
    });
    const generation = 'parts-test';
    const headers = { 'X-Ygo-Suggestion-Index': manifest.indexColumns, 'X-Ygo-Suggestion-Generation': generation };
    const worker = fs.readFileSync(path.join(__dirname, '../public/card-suggestion-worker.js'), 'utf8');
    for (const failure of [null, 'generation', 'length']) {
        const ready = Promise.withResolvers();
        const result = Promise.withResolvers();
        const requests = [];
        let receive;
        let signal;
        vm.runInNewContext(worker, {
            Response, AbortController, TextDecoder, YgoCardSuggestionIndexData,
            YgoCardNameAutocomplete: require('../public/card-name-autocomplete.js'), loadBundledCardMatching() {},
            publishedCardSuggestionParts: { generation, columns: manifest.indexColumns, total: startup.length, segments },
            self: { addEventListener(_, handler) { receive = handler; } },
            async fetch(url, options) {
                const file = url.split('/').at(-1);
                requests.push(file);
                if (file === 'startup-index') return new Response(startup, { headers });
                signal = options.signal;
                const segment = segments.find(part => part.file === file);
                const damaged = segment === segments[1];
                const end = segment.offset + segment.length - Number(damaged && failure === 'length');
                const partHeaders = damaged && failure === 'generation'
                    ? { ...headers, 'X-Ygo-Suggestion-Generation': 'other' } : headers;
                return new Response(startup.subarray(segment.offset, end), { headers: partHeaders });
            },
            postMessage({ type, suggestions }) {
                if (type === 'ready') ready.resolve();
                if (type === 'result') result.resolve(suggestions);
            },
        });
        receive({ data: { type: 'prefetch' } });
        receive({ data: { type: 'init', manifest, entries: [], countRevision: 0 } });
        await ready.promise;
        receive({ data: { id: 1, input: '블랙 맺', field: 'name', limit: 5 } });
        assert.equal((await result.promise)?.[0].value, '블랙 매지션');
        assert.deepEqual(requests, [...segments.map(part => part.file), ...(failure ? ['startup-index'] : [])]);
        assert.equal(signal.aborted, Boolean(failure));
    }
});

test('다른 버전의 선요청은 본문을 버리고 이전 형식으로도 복구한다', { timeout: 5000 }, async () => {
    const worker = fs.readFileSync(path.join(__dirname, '../public/card-suggestion-worker.js'), 'utf8');
    const id = '0'.repeat(20);
    const manifest = { index: `index-${id}.txt`, indexBinary: `index-binary-${id}.txt`,
        indexColumns: `index-columns-${id}.txt`, counts: { names: 1, numbers: 1 } };
    const postings = { keys: { kr: [0, 1, 1], r0: [0, 1, 1] }, bytes: 'AA==' };
    const packed = { names: [['블랙 매지션', '블랙매지션', 1]], numbers: [['KR0', 'kr0', 1]],
        namePostings: { keys: {}, bytes: '' }, nameJamoPostings: { keys: {}, bytes: '' }, numberPostings: postings };
    const legacy = gzipSync(JSON.stringify(packed)).toString('base64');
    const metadata = Buffer.from(JSON.stringify({ ...packed,
        namePostings: { keys: {}, length: 0 }, nameJamoPostings: { keys: {}, length: 0 },
        numberPostings: { keys: postings.keys, length: 1 },
    }));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(metadata.length);
    const bytes = gzipSync(Buffer.concat([header, metadata, Buffer.from([0])]));
    const matching = require('../public/card-name-autocomplete.js');
    for (const raw of ['valid', 'missing', 'corrupt', 'different-version']) {
        const ready = Promise.withResolvers();
        const result = Promise.withResolvers();
        const requests = [];
        let staleReads = 0;
        let staleCancels = 0;
        const staleBody = new ReadableStream({
            pull(controller) {
                staleReads++;
                controller.close();
            },
            cancel() {
                staleCancels++;
                if (raw === 'corrupt') throw new Error('선요청 취소 실패');
            },
        }, { highWaterMark: 0 });
        let receive;
        vm.runInNewContext(worker, {
            Response, DecompressionStream, TextDecoder, atob, self: { addEventListener(_, handler) { receive = handler; } }, importScripts() {},
            YgoCardNameAutocomplete: matching,
            YgoCardSuggestionIndexData,
            async fetch(url, options) {
                const file = url.split('/').at(-1);
                requests.push(file);
                assert.equal(options.priority, 'low');
                if (file === 'startup-index') {
                    return new Response(staleBody, { headers: { 'X-Ygo-Suggestion-Index': 'index-columns-' + '2'.repeat(20) + '.txt' } });
                }
                if (file === manifest.indexColumns) return new Response('invalid columns');
                if (file === manifest.index) return new Response(legacy);
                assert.equal(file, manifest.indexBinary);
                if (raw === 'missing') return new Response(null, { status: 404 });
                return new Response(raw === 'corrupt' ? 'invalid gzip' : bytes);
            },
            postMessage({ type, suggestions }) {
                if (type === 'ready') ready.resolve();
                if (type === 'result') result.resolve(suggestions);
            },
        });
        const source = raw === 'different-version' ? { ...manifest, indexBinary: 'index-binary-' + '1'.repeat(20) + '.txt' } : manifest;
        receive({ data: { type: 'prefetch' } });
        receive({ data: { type: 'init', manifest: source, entries: [], countRevision: 0 } });
        await ready.promise;
        receive({ data: { id: 1, input: 'KR0', field: 'no', limit: 5 } });
        assert.equal((await result.promise)?.[0].value, 'KR0');
        const fallback = raw === 'valid' ? [manifest.indexBinary] : raw === 'different-version'
            ? [manifest.index] : [manifest.indexBinary, manifest.index];
        assert.deepEqual(requests, ['startup-index', manifest.indexColumns, ...fallback]);
        assert.equal(staleReads, 0);
        assert.equal(staleCancels, 1);
    }
});

test('우선 후보가 지연돼도 긴 검색은 준비되고 한 글자 검색은 우선 후보를 기다린다', { timeout: 5000 }, async () => {
    const pathToIndex = path.join(__dirname, '../public/card-suggestion-index.js');
    const controller = fs.readFileSync(pathToIndex, 'utf8');
    const manifest = { version: 4, priority: 1, hot: 'hot-current', prefix: 'prefix-current',
        counts: { names: 1, numbers: 1, hot: 1, prefix: 1 } };
    const matching = require('../public/card-name-autocomplete.js');
    for (const sameVersion of [true, false]) {
        const priority = Promise.withResolvers();
        const matchingReady = Promise.withResolvers();
        const initialized = Promise.withResolvers();
        const messages = [];
        const snapshot = { version: 1, hot: manifest.hot, prefix: sameVersion ? manifest.prefix : 'prefix-previous',
            rows: [[1, '0', 1, 0], [0, '블랙 매지션', 2, 0]], lists: [[0], [1]], groups: [[0, 0, 0], [1, 1, 1]],
            queries: { '0': 0, 블랙매짓: 1 } };
        let receive;
        const worker = {
            addEventListener(type, handler) { if (type === 'message') receive = handler; },
            postMessage(data) {
                messages.push(data);
                if (data.type === 'init') initialized.resolve(data);
            },
        };
        const page = {
            YgoCardSuggestionStartup: {
                worker, manifest: Promise.resolve(manifest), priority: priority.promise, matchingReady: matchingReady.promise,
            },
            YgoCardNameAutocomplete: matching, addEventListener() {},
        };
        vm.runInNewContext(controller, page);
        const index = page.YgoCardSuggestionIndex;
        assert.equal(index.status, 'loading');
        const message = await initialized.promise;
        assert.equal(message.type, 'init');
        assert.equal(message.manifest, manifest);
        receive({ data: { type: 'ready' } });
        assert.equal(index.canSearch('0'), false);
        assert.equal(index.canSearch('POTE-KR001'), true);
        priority.resolve(snapshot);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(index.get('0', undefined, 5), undefined);
        assert.deepEqual(messages.map(data => data.type), ['init']);
        matchingReady.resolve();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(index.status, 'ready');
        assert.equal(index.get('0', undefined, 5)?.[0].value, sameVersion ? '0' : undefined);
        assert.equal(index.get('블랙 매짓', 'name', 5)?.[0].value, sameVersion ? '블랙 매지션' : undefined);
        assert.deepEqual(messages.map(data => data.type), sameVersion ? ['init'] : ['init', 'priority-fallback']);
    }
});

function readySuggestionController(usageReady) {
    const controller = fs.readFileSync(path.join(__dirname, '../public/card-suggestion-index.js'), 'utf8');
    const listeners = new Map();
    const requests = [];
    let updateCounts;
    const page = {
        YgoCardSuggestionStartup: {
            worker: {
                addEventListener(type, handler) { listeners.set(type, handler); },
                postMessage(message) { if (message.id) requests.push(message); },
                terminate() {},
            },
            manifest: new Promise(() => {}),
            priority: new Promise(() => {}),
            usageReady,
        },
        YgoCardNameAutocomplete: require('../public/card-name-autocomplete.js'),
        YgoCardSuggestionUsage: {
            create(onChange) {
                updateCounts = onChange;
                return { refreshDay() {} };
            },
        },
        setTimeout, clearTimeout,
    };
    if (usageReady) delete page.YgoCardSuggestionUsage;
    vm.runInNewContext(controller, page);
    const receive = data => listeners.get('message')({ data });
    receive({ type: 'ready' });
    return { index: page.YgoCardSuggestionIndex, requests, receive, updateCounts,
        loadUsage: create => { page.YgoCardSuggestionUsage = { create }; },
        fail: () => listeners.get('error')() };
}

test('검색 기록 모듈을 받기 전에도 검색 확정과 지우기를 순서대로 반영한다', async () => {
    const usageReady = Promise.withResolvers();
    const { index, loadUsage } = readySuggestionController(usageReady.promise);
    const recorded = index.recordSearch('블랙 매지션');
    const cleared = index.clearSearchCounts();
    const changes = [];
    loadUsage(() => ({
        record(query) { changes.push(query); },
        clear() { changes.push('clear'); },
    }));
    usageReady.resolve();
    await Promise.all([recorded, cleared]);
    assert.deepEqual(changes, ['블랙매지션', 'clear']);
});

test('워커 무응답은 120ms 뒤 대체 조회로 넘기고 그 뒤의 응답은 캐시하지 않는다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { index, requests, receive } = readySuggestionController();
    const query = 'POTE-KR001';
    const candidate = { type: 'number', value: query, cid: '1' };
    let settled = false;
    const timedOut = index.lookup(query, 'no', 5).finally(() => { settled = true; });
    t.mock.timers.tick(119);
    await Promise.resolve();
    assert.equal(settled, false);
    t.mock.timers.tick(1);
    assert.equal(await timedOut, undefined);
    receive({ type: 'result', id: requests[0].id, suggestions: [candidate] });

    const next = index.lookup(query, 'no', 5);
    assert.equal(requests.length, 2);
    receive({ type: 'result', id: requests[1].id, suggestions: [candidate] });
    assert.deepEqual(await next, [candidate]);
    assert.deepEqual(index.get(' POTE-kr001 ', 'no', 5), [candidate]);
    assert.deepEqual(await index.lookup('POTE-kr001', 'no', 5), [candidate]);
    assert.equal(requests.length, 2);
});

test('검색 가점 변경으로 다시 조회해도 제한 시간이 늘어나지 않는다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { index, requests, receive, updateCounts } = readySuggestionController();
    const query = '블랙 매짓';
    const candidate = { type: 'name', value: '블랙 매지션', cid: '1' };
    const pending = index.lookup(query, 'name', 5);
    t.mock.timers.tick(100);
    updateCounts(new Map([['블랙매지션', [1, 0]]]));
    receive({ type: 'result', id: requests[0].id, suggestions: [candidate] });
    assert.equal(requests.length, 2);
    t.mock.timers.tick(20);
    assert.equal(await pending, undefined);

    receive({ type: 'result', id: requests[1].id, suggestions: [candidate] });
    const abort = new AbortController();
    const cancelled = index.lookup(query, 'name', 5, abort.signal);
    assert.equal(requests.length, 3);
    abort.abort();
    assert.equal(await cancelled, undefined);
    receive({ type: 'result', id: requests[2].id, suggestions: [candidate] });
    assert.equal(index.get(query, 'name', 5), undefined);
});

test('워커 오류가 발생하면 남은 제한 시간에 관계없이 대체 조회로 넘긴다', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { index, requests, fail } = readySuggestionController();
    const pending = index.lookup('POTE-KR001', 'no', 5);
    assert.equal(requests.length, 1);
    fail();
    assert.equal(index.status, 'unavailable');
    assert.equal(await pending, undefined);
});
