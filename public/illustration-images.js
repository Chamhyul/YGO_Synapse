(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.IllustrationImages = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const msg = globalThis.YgoI18n?.text ?? String.raw;


    // Hosting rewrite를 통해 같은 출처의 getIllustration 함수를 호출합니다.
    // 5005는 구형 경로도 운영 서명 중계를 통해서만 표시한다.
    const productionOnly = globalThis.location?.port === '5005';
    const INDEX_URL = '/api/illustrations/';
    const MOMOBAKO_BASE = 'https://cdn.233.momobako.com/ygopro/pics';
    const indexPromises = new Map();
    const preloads = new Map();

    function ciidValue(value) {
        const text = String(value ?? '').trim();
        if (text === '기본') return '1';
        if (/^-[1-9]\d{0,9}$/.test(text) && Number(text) >= -2147483648) return text;
        const match = text.match(/^(\d+)(?:st|nd|rd|th)?$/i);
        return match && Number(match[1]) > 0 ? String(Number(match[1])) : '';
    }

    function label(value) {
        const id = Number(ciidValue(value));
        if (!id) return '';
        if (id < 0) return msg`특별판` + ' ' + Math.abs(id);
        if (id === 1) return msg`기본`;
        const suffix = id % 100 >= 11 && id % 100 <= 13 ? 'th'
            : ({ 1: 'st', 2: 'nd', 3: 'rd' }[id % 10] || 'th');
        return `${id}${suffix}`;
    }

    const editions = {ko:'한글판', ja:'일본판', cn:'중국판', ae:'아시아', en:'영어',
        de:'독일판', fr:'프랑스판', it:'이탈리아판', es:'스페인판', pt:'포르투갈판'};

    function editionLabel(source, fallback) {
        const edition = globalThis.YgoI18n?.label?.(editions[source?.locale]) ?? editions[source?.locale];
        const number = label(source?.ciid);
        if (edition && number) return `${edition} ${number}`;
        return [msg`판본 미확인`, number || label(fallback)].filter(Boolean).join(' ');
    }

    function normalizeKey(cid, ciid) {
        const normalizedCid = String(cid || '').trim();
        const normalizedCiid = Number(ciid);
        if (!/^\d+$/.test(normalizedCid) || !Number.isInteger(normalizedCiid) || normalizedCiid < 1) return null;
        return `${normalizedCid}_${normalizedCiid}`;
    }

    function officialArtworkKey(source) {
        const { cid, ciid, locale } = source ?? {};
        if (!/^[1-9]\d{0,9}$/.test(String(cid)) || !Number.isSafeInteger(ciid) || ciid < 1 || typeof locale !== 'string' || !/^[a-z]{2}$/.test(locale)) return null;
        return `${cid}:${locale}:${ciid}`;
    }

    function resolveHdArts(source, bindings = globalThis.YgoPreviewHdArts) {
        if (productionOnly) return null;
        const key = officialArtworkKey(source);
        const image = key && bindings && Object.hasOwn(bindings, key) ? bindings[key] : null;
        if (!image || typeof image.id !== 'string' || !/^\d{1,10}$/.test(image.id) || !['art', 'overframe'].includes(image.kind)) return null;
        const { id, kind } = image;
        return { id, kind, url: '/_review/hd-arts/' + id + '.jpg' };
    }

    function storageUrl(path, contentSha256) {
        const match = /(?:^|\/)([1-9]\d{0,9}_[1-9]\d{0,3})\.webp$/.exec(String(path || ''));
        return match ? `/api/illustrations/${match[1]}.webp` : null;
    }

    function momobakoUrl(source) {
        if (productionOnly || !source?.sourceImageId || source.cdnAvailable === false) return null;
        const suffix = source.transform === 'artp' ? '!artp' : '!art';
        return `${MOMOBAKO_BASE}/${encodeURIComponent(source.sourceImageId)}.jpg${suffix}`;
    }

    async function loadIndex(fetchImpl = fetch, cid) {
        if (!/^[1-9]\d{0,9}$/.test(String(cid || ''))) return { files: {} };
        if (!indexPromises.has(String(cid))) {
            const controller = new AbortController();
            let timer;
            const path = `${INDEX_URL}${cid}.json`;
            const promise = Promise.resolve(globalThis.ArtworkAccess?.resolveUrl(path) || path)
                .then(url => {
                    timer = setTimeout(() => controller.abort(), 5000);
                    return fetchImpl(url, { cache: 'no-store', signal: controller.signal });
                }).then(response => {
                if (!response.ok) throw new Error(`일러스트 소스 인덱스 요청 실패: HTTP ${response.status}`);
                return response.json();
            }).catch(error => {
                indexPromises.delete(String(cid));
                throw error;
            }).finally(() => clearTimeout(timer));
            indexPromises.set(String(cid), promise);
        }
        return indexPromises.get(String(cid));
    }

    function resolveFromIndex(index, cid, ciid) {
        const key = normalizeKey(cid, ciid);
        if (!key) return null;
        const source = index?.files?.[key];
        const fallbackPath = source?.storagePath || `public/resources/illustrations/${key}.webp`;
        return {
            key,
            primaryUrl: momobakoUrl(source),
            fallbackUrl: storageUrl(fallbackPath, source?.contentSha256),
            source: source || null,
        };
    }

    async function resolve(cid, ciid = 1) {
        return resolveFromIndex(await loadIndex(fetch, cid).catch(() => null), cid, ciid);
    }

    // Keep the Image alive as well as its promise so opening a picker reuses a
    // completed/in-flight request. Failures expire so a later opening can retry.
    function preload(cid, ciid, options = {}) {
        if (globalThis.AppBackend) return globalThis.AppBackend.preloadArtwork(cid, ciid, options);
        const key = normalizeKey(cid, ciidValue(ciid));
        if (!key) return Promise.resolve({ status: 'error', url: null });
        const cached = preloads.get(key);
        if (cached && (!cached.failedAt || Date.now() - cached.failedAt < 30000)) return cached.promise;
        const entry = {};
        entry.promise = resolve(cid, ciidValue(ciid)).then(async resolved => {
            const image = options.createImage ? options.createImage() : new Image();
            entry.image = image;
            const request = url => new Promise(resolveRequest => {
                if (!url) return resolveRequest(false);
                const finish = ok => {
                    clearTimeout(timer);
                    image.onload = image.onerror = null;
                    resolveRequest(ok);
                };
                const timer = setTimeout(() => finish(false), options.timeoutMs ?? 3000);
                image.onload = () => finish(true);
                image.onerror = () => finish(false);
                if (globalThis.ArtworkAccess) globalThis.ArtworkAccess.assign(image, url);
                else image.src = url;
            });
            for (const url of [...new Set([resolved.primaryUrl, resolved.fallbackUrl].filter(Boolean))]) {
                if (await request(url)) return { status: 'loaded', url };
            }
            throw new Error(msg`이미지 없음`);
        }).catch(() => {
            entry.failedAt = Date.now();
            return { status: 'error', url: null };
        });
        preloads.set(key, entry);
        return entry.promise;
    }

    async function preloadCard(cid, ids = []) {
        if (globalThis.AppBackend) return globalThis.AppBackend.preloadCard(cid, ids);
        if (!normalizeKey(cid, 1)) return [];
        // Start known IDs immediately; the index also covers name-only selection
        // where the card number and its options have not been selected yet.
        const pending = ids.map(id => preload(cid, id));
        const index = await loadIndex(fetch, cid).catch(() => null);
        const prefix = `${cid}_`;
        for (const key of Object.keys(index?.files || {})) {
            if (key.startsWith(prefix)) pending.push(preload(cid, key.slice(prefix.length)));
        }
        return Promise.all(pending);
    }

    function displayResolvedImage(image, resolved, options = {}) {
        if (!image || !resolved) return () => {};
        const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 3000;
        const fallback = () => {
            cleanup();
            if (resolved.fallbackUrl && image.src !== resolved.fallbackUrl) {
                if (globalThis.ArtworkAccess) globalThis.ArtworkAccess.assign(image, resolved.fallbackUrl);
                else image.src = resolved.fallbackUrl;
            }
        };
        const loaded = () => cleanup();
        let timer = null;
        const cleanup = () => {
            image.removeEventListener?.('error', fallback);
            image.removeEventListener?.('load', loaded);
            if (timer) clearTimeout(timer);
            timer = null;
        };

        if (!resolved.primaryUrl) {
            if (globalThis.ArtworkAccess) globalThis.ArtworkAccess.assign(image, resolved.fallbackUrl);
            else image.src = resolved.fallbackUrl;
            return cleanup;
        }
        image.addEventListener?.('error', fallback, { once: true });
        image.addEventListener?.('load', loaded, { once: true });
        timer = setTimeout(fallback, timeoutMs);
        image.src = resolved.primaryUrl;
        return cleanup;
    }

    async function display(image, cid, ciid = 1, options = {}) {
        const resolved = await resolve(cid, ciid);
        return displayResolvedImage(image, resolved, options);
    }

    function resetIndexCache() {
        indexPromises.clear();
        preloads.clear();
    }

    function createOverframeChip(document) {
        const chip = document.createElement('span');
        chip.className = 'artwork-overframe-chip ui-chip ui-chip--compact color-type003 shape-capsule';
        chip.textContent = 'OF';
        chip.setAttribute('aria-label', msg`오버프레임`);
        return chip;
    }

    return {
        get galleryEntries() { return globalThis.AppBackend ? cid => globalThis.AppBackend.galleryEntries(cid) : undefined; },
        get galleryLabel() { return globalThis.AppBackend ? (cid, id) => globalThis.AppBackend.galleryLabel(cid, id) : undefined; },
        INDEX_URL, normalizeKey, officialArtworkKey, resolveHdArts, storageUrl, momobakoUrl, loadIndex, resolveFromIndex, resolve,
        displayResolvedImage, display, resetIndexCache, ciidValue, label, editionLabel, preload, preloadCard, createOverframeChip,
    };
});
