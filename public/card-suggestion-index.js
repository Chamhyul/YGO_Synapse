// 브라우저에서 공개 카드 추천 스냅샷을 준비합니다.
(function (root) {
    const startup = root.YgoCardSuggestionStartup;
    if (!startup) return;
    delete root.YgoCardSuggestionStartup;

    const workerLookupTimeoutMs = 120;
    let status = 'loading';
    let priority;
    let hot;
    let prefixes;
    let worker = startup.worker;
    let sequence = 0;
    const pending = new Map();
    const recent = new Map();
    const normalizeQuery = input => typeof input === 'string' && input.length <= 100
        ? root.YgoCardNameAutocomplete?.normalize(input) : undefined;
    const cacheKey = (query, field, limit) => JSON.stringify([query, field, limit]);
    let counts = new Map();
    let countRevision = 0;
    let boosts;
    let inlineCandidates;
    let usage;
    const updateCounts = next => {
        counts = next;
        countRevision++;
        recent.clear();
        boosts = undefined;
        inlineCandidates = undefined;
        worker?.postMessage({ type: 'counts', countRevision, entries: [...counts] });
    };

    function usageStore() {
        usage ??= root.YgoCardSuggestionUsage?.create(updateCounts);
        return usage;
    }

    const usageReady = startup.usageReady?.then(usageStore);
    if (root.YgoCardSuggestionUsage) usageStore();
    else if (!usageReady) root.addEventListener('DOMContentLoaded', usageStore, { once: true });

    function changeSearchCounts(method, ...args) {
        const store = usageStore();
        if (store) return store[method](...args);
        return usageReady?.then(loaded => loaded?.[method](...args));
    }

    function hasCountedMatch(query, field) {
        if (!counts.size || status !== 'ready') return false;
        const rank = root.YgoCardNameAutocomplete.suggestionRanker(query);
        for (const term of counts.keys()) {
            if ((field !== 'no' && rank('name', term) !== Infinity)
                || (field !== 'name' && rank('number', term) !== Infinity)) return true;
        }
        return false;
    }

    function baseSuggestions(key, field, limit) {
        const fallback = hot && Object.hasOwn(hot, key) ? hot[key] : prefixes?.get(key);
        return root.YgoCardNameAutocomplete.prioritySuggestions(priority, key, field, limit)
            ?? fallback?.[field === 'name' ? 1 : field === 'no' ? 2 : 0].slice(0, limit);
    }

    function getNormalized(key, field, limit) {
        if (!key || limit > 10) return;
        usageStore()?.refreshDay();
        const cached = recent.get(cacheKey(key, field, limit));
        if (cached !== undefined) return cached;
        if (!(priority || hot)) return;
        const { jamoQueryFor, applySearchCounts } = root.YgoCardNameAutocomplete;
        const base = baseSuggestions(key, field, limit);
        if (base !== undefined) {
            if (!hasCountedMatch(key, field)) return base;
            if (inlineCandidates) return applySearchCounts(key, field, limit, base, inlineCandidates);
            return;
        }
        if ([...key].length === 1 && !jamoQueryFor(key)) return [];
    }

    function hasSearchCoverage(query) {
        return Boolean(query && (priority || hot || [...query].length > 1));
    }

    async function lookup(input, field, limit, signal) {
        if (signal?.aborted) return;
        const query = normalizeQuery(input);
        const cached = getNormalized(query, field, limit);
        if (cached !== undefined) return cached;
        if (status !== 'ready' || limit > 10 || !hasSearchCoverage(query)) return;
        return new Promise(resolve => {
            let id;
            const key = cacheKey(query, field, limit);
            const cancel = () => finish();
            const finish = result => {
                clearTimeout(timer);
                pending.delete(id);
                signal?.removeEventListener('abort', cancel);
                resolve(result);
            };
            const request = () => {
                id = ++sequence;
                const revision = countRevision;
                pending.set(id, result => {
                    if (!Array.isArray(result) || signal?.aborted) return finish();
                    if (revision !== countRevision) {
                        pending.delete(id);
                        const latest = getNormalized(query, field, limit);
                        return latest === undefined ? request() : finish(latest);
                    }
                    recent.set(key, result);
                    if (recent.size > 64) recent.delete(recent.keys().next().value);
                    finish(result);
                });
                try {
                    worker.postMessage({ id, input, field, limit, base: baseSuggestions(query, field, limit) });
                } catch {
                    finish();
                }
            };
            // 검색 횟수가 바뀌어 다시 요청해도 처음 잡은 제한 시간을 공유합니다.
            const timer = setTimeout(cancel, workerLookupTimeoutMs);
            signal?.addEventListener('abort', cancel, { once: true });
            request();
        });
    }

    function unavailable() {
        status = priority || hot ? 'hot' : 'unavailable';
        worker?.terminate();
        worker = undefined;
        for (const finish of pending.values()) finish();
    }

    root.YgoCardSuggestionIndex = Object.freeze({
        cardType(cid) {
            const id = Number(cid);
            if (!Number.isInteger(id) || !id) return;
            const key = Math.floor(id / 256);
            const block = priority?.cardTypes?.[key];
            if (typeof block === 'string') return ({ M: 'Monster', S: 'Spell', T: 'Trap' })[block[id - key * 256]];
        },
        get: (input, field, limit) => getNormalized(normalizeQuery(input), field, limit),
        canSearch: input => status === 'ready' && hasSearchCoverage(normalizeQuery(input)),
        lookup,
        recordSearch: input => {
            const query = normalizeQuery(input);
            if (query) return changeSearchCounts('record', query);
        },
        clearSearchCounts: () => changeSearchCounts('clear'),
        searchBoostLookup: type => {
            usageStore()?.refreshDay();
            const scores = boosts?.[type];
            return scores?.size ? term => scores.get(term) : undefined;
        },
        get status() { return status; },
    });
    function start(manifest) {
        if (manifest?.version !== 4 || !manifest.counts?.names || !manifest.counts?.numbers) {
            unavailable();
            return;
        }
        worker?.postMessage({ type: 'init', manifest, entries: [...counts], countRevision });
    }

    function publishPriority([manifest, snapshot]) {
        if (manifest?.version !== 4 || !manifest.counts?.names || !manifest.counts?.numbers) return;
        if (root.YgoCardNameAutocomplete?.isPrioritySnapshot?.(snapshot, manifest)) {
            priority = snapshot;
            if (status !== 'ready') status = 'hot';
        } else {
            worker?.postMessage({ type: 'priority-fallback', manifest });
        }
    }

    if (worker) {
        worker.addEventListener('error', unavailable);
        worker.addEventListener('messageerror', unavailable);
        worker.addEventListener('message', ({ data }) => {
            if (data.boosts && data.countRevision === countRevision) {
                boosts = data.boosts;
                inlineCandidates = data.inlineCandidates;
            }
            if (data.type === 'priority') {
                priority = data.entries;
                if (status !== 'ready') status = 'hot';
            } else if (data.type === 'hot') {
                hot = data.entries;
                if (status !== 'ready') status = 'hot';
            } else if (data.type === 'prefixes') {
                prefixes = data.entries;
            } else if (data.type === 'ready') {
                status = 'ready';
            } else if (data.type === 'result') {
                pending.get(data.id)?.(data.suggestions);
            } else if (data.type === 'unavailable') unavailable();
        });
    }

    void startup.manifest.then(start).catch(unavailable);
    void Promise.all([startup.manifest, startup.priority, startup.matchingReady]).then(publishPriority).catch(unavailable);
})(globalThis);
