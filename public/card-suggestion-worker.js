'use strict';
const directory = '/_local-card-suggestions/';
let index;
let priority;
let hot;
let prefixes;
let counts = [];
let countRevision = 0;
let preferred;
let nativeIndex;
let matching;

function loadMatching() {
    // 우선 후보는 미리 계산되어 있으므로 카드명 비교 라이브러리를 기다리지 않습니다.
    self.window = self;
    try {
        if (typeof loadBundledCardMatching === 'function') {
            loadBundledCardMatching();
            return;
        }
        importScripts('/vendor/ui/1c892e8a26f8b37e51cd118e4cc61d864de6e4fc1f1df5d3386bdfe5277a0b7f.js');
    } finally {
        delete self.window;
    }
    importScripts('/card-name-autocomplete.js?v=20261209-shared-priority', '/card-suggestion-index-data.js?v=20261209-shared-columns');
}

function prepareMatching() {
    return matching ??= Promise.resolve().then(loadMatching);
}

function prefetchIndex(priority) {
    nativeIndex ??= fetch(directory + 'startup-index', { priority }).catch(() => undefined);
}

if (typeof loadBundledCardMatching === 'function') prefetchIndex('high');

function publishBoosts(type) {
    const { groupedNames, registeredNames, numbers, boosts } = preferred;
    const candidateCount = groupedNames.length + registeredNames.length + numbers.length;
    // 소량의 가점 후보는 페이지에서 합쳐도 입력 처리를 오래 점유하지 않습니다.
    const inlineCandidates = candidateCount <= 32 ? { groupedNames, registeredNames, numbers } : undefined;
    postMessage({ type, countRevision, boosts, inlineCandidates });
}

function decodeBase64(encoded) {
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(encoded);
    const decoded = atob(encoded);
    const bytes = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
    return bytes;
}

async function download(name, label, priority) {
    if (typeof name !== 'string' || !name.startsWith(label + '-') || !/^[0-9a-f]{20}\.txt$/.test(name.slice(label.length + 1))) {
        throw Error('카드 추천 색인 파일을 확인할 수 없습니다.');
    }
    const response = await fetch(directory + name, { cache: 'force-cache', priority });
    if (!response.ok) throw Error('카드 추천 색인을 불러올 수 없습니다.');
    return response;
}

async function compressedJson(response) {
    const stream = new Response(decodeBase64(await response.text())).body.pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).json();
}

async function readBinaryIndex(response, counts, columnIndex) {
    const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
    const buffer = await new Response(stream).arrayBuffer();
    return YgoCardSuggestionIndexData.unpackBinaryIndex(buffer, counts, columnIndex);
}

async function discardResponse(response) {
    try {
        await response.body?.cancel();
    } catch {
        // 취소 실패는 올바른 버전의 파일 요청을 막지 않습니다.
    }
}

async function loadIndex(manifest, matchingReady) {
    const prefetched = nativeIndex;
    nativeIndex = undefined;
    if (prefetched) {
        const response = await prefetched;
        const name = response?.headers.get('x-ygo-suggestion-index');
        if (response?.ok && name === manifest.indexColumns && /^index-columns-(?:v2-)?[0-9a-f]{20}\.txt$/.test(name)) {
            try {
                const bytes = await response.arrayBuffer();
                await matchingReady;
                return YgoCardSuggestionIndexData.unpackBinaryIndex(bytes, manifest.counts, true);
            } catch {
                // 빠른 경로가 실패하면 매니페스트의 파일을 다시 확인합니다.
            }
        } else if (response) {
            void discardResponse(response);
        }
    }
    if (typeof manifest.index === 'string') {
        for (const [label, name] of [['index-columns-v2', manifest.indexColumns], ['index-columns', manifest.indexColumns],
            ['index-binary', manifest.indexBinary]]) {
            if (name !== manifest.index.replace(/^index-/, label + '-')) continue;
            try {
                const response = await download(name, label, 'low');
                await matchingReady;
                return await readBinaryIndex(response, manifest.counts, label.startsWith('index-columns'));
            } catch {
                // 바이너리를 읽을 수 없으면 같은 버전의 기존 색인을 사용합니다.
            }
        }
    }
    const response = await download(manifest.index, 'index', 'low');
    await matchingReady;
    const packed = await compressedJson(response);
    YgoCardSuggestionIndexData.checkCounts(packed, manifest.counts);
    for (const table of [packed.namePostings, packed.nameJamoPostings, packed.numberPostings]) {
        table.bytes = decodeBase64(table.bytes);
    }
    return packed;
}

function loadLegacyPriority(manifest) {
    const first = download(manifest.hot, 'hot', 'high').then(compressedJson).then(entries => {
        if (Object.keys(entries).length !== manifest.counts.hot) throw Error('짧은 입력 후보 수가 일치하지 않습니다.');
        hot = entries;
        postMessage({ type: 'hot', entries });
    });
    if (manifest.prefix) {
        const prefix = download(manifest.prefix, 'prefix', 'high');
        void Promise.all([first, prefix]).then(([, response]) => compressedJson(response)).then(({ queries, lists }) => {
            const entries = Object.entries(queries);
            if (entries.length !== manifest.counts.prefix) return;
            prefixes = new Map(entries.map(([query, id]) => [query, lists[id]]));
            postMessage({ type: 'prefixes', entries: prefixes });
        }).catch(() => {});
    }
    return first;
}

async function loadPriority(manifest) {
    if (manifest.priority === 1) {
        const snapshot = await fetch(directory + 'priority.txt', { cache: 'no-store', priority: 'high' })
            .then(response => response.ok ? compressedJson(response) : undefined).catch(() => undefined);
        await prepareMatching();
        if (YgoCardNameAutocomplete.isPrioritySnapshot(snapshot, manifest)) {
            priority = snapshot;
            postMessage({ type: 'priority', entries: snapshot });
            return;
        }
    }
    await loadLegacyPriority(manifest);
}

async function load(manifest) {
    const matchingReady = prepareMatching();
    const [, packed] = await Promise.all([matchingReady, loadIndex(manifest, matchingReady)]);
    index = packed;
    preferred = YgoCardSuggestionIndexData.prepareSearchCountCandidates(index, counts);
    publishBoosts('ready');
}

self.addEventListener('message', ({ data }) => {
    try {
        if (data.type === 'prefetch') {
            prefetchIndex('low');
            void prepareMatching().catch(() => {});
            return;
        }
        if (data.type === 'priority-fallback') {
            void loadPriority(data.manifest).catch(() => {});
            return;
        }
        if (data.type === 'init') {
            counts = data.entries;
            countRevision = data.countRevision;
            void load(data.manifest).catch(() => postMessage({ type: 'unavailable' }));
            return;
        }
        if (data.type === 'counts') {
            counts = data.entries;
            countRevision = data.countRevision;
            if (index) {
                preferred = YgoCardSuggestionIndexData.prepareSearchCountCandidates(index, counts);
                publishBoosts('boosts');
            }
            return;
        }
        const { normalize, prioritySuggestions, applySearchCounts } = YgoCardNameAutocomplete;
        const query = normalize(data.input);
        const field = data.field === 'name' ? 1 : data.field === 'no' ? 2 : 0;
        const cached = hot && Object.hasOwn(hot, query) ? hot[query] : prefixes?.get(query);
        const base = data.base ?? prioritySuggestions(priority, query, data.field, data.limit) ?? cached?.[field].slice(0, data.limit)
            ?? YgoCardSuggestionIndexData.searchPackedIndex(query, data.field, data.limit, index);
        const suggestions = applySearchCounts(query, data.field, data.limit, base, preferred);
        postMessage({ type: 'result', id: data.id, suggestions });
    } catch {
        postMessage({ type: 'result', id: data.id });
    }
});
