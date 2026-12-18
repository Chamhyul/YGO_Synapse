'use strict';
(function (root, create) {
    if (typeof module === 'object' && module.exports) module.exports = create;
    else root.ArtworkAccess = create((paths, signal) => root.AppBackend.requestArtworkUrls(paths, signal));
})(globalThis, function createArtworkAccess(issue, now = Date.now) {
    const cache = new Map();
    const pending = new Map();
    const queue = new Map();
    const active = new WeakMap();
    const protectedPath = /^\/api\/(?:v2\/artwork-sources\/|illustrations\/)/;
    let scheduled = false;

    async function send(batch, signal) {
        const paths = batch.map(([path]) => path);
        const started = now();
        try {
            const { urls, validFor } = await issue(paths, signal);
            signal?.throwIfAborted();
            if (!Array.isArray(urls) || urls.length !== paths.length ||
                !Number.isFinite(validFor) || validFor <= 0 || validFor > 600 ||
                !urls.every((url, i) => typeof url === 'string' && url.startsWith(paths[i] + '?expires='))) {
                throw Error('INVALID_ARTWORK_URL');
            }
            batch.forEach(([path, task], index) => {
                const url = urls[index];
                cache.set(path, {url, until:started + (validFor - 30) * 1000});
                if (cache.size > 2048) cache.delete(cache.keys().next().value);
                task.resolve(url);
            });
        } catch (error) {
            for (const [,task] of batch) task.reject(error);
        } finally {
            if (!signal) for (const [path] of batch) pending.delete(path);
        }
    }

    function flush() {
        scheduled = false;
        const batch = [...queue];
        queue.clear();
        for (let i = 0; i < batch.length; i += 64) void send(batch.slice(i, i + 64));
    }

    function resolveUrl(value, failed, signal) {
        if (!protectedPath.test(value)) return Promise.resolve(value);
        const path = value.split('?')[0];
        const found = cache.get(path);
        if (found && found.until > now() && found.url !== failed) return Promise.resolve(found.url);
        // 이미 진행 중인 공용 발급은 공유하되, 취소 가능한 단독 요청을 다른 화면에 전파하지 않는다.
        if (signal && !pending.has(path)) {
            return new Promise((resolve, reject) => {
                void send([[path, {resolve, reject}]], signal);
            });
        }
        if (!pending.has(path)) {
            pending.set(path, new Promise((resolve, reject) => queue.set(path, {resolve, reject})));
            if (!scheduled) { scheduled = true; queueMicrotask(flush); }
        }
        return pending.get(path);
    }

    // 같은 요소가 다른 카드로 재사용되면 늦게 도착한 이전 결과를 무시한다.
    function assign(image, path, signal) {
        active.get(image)?.();
        if (signal?.aborted) return;
        if (!protectedPath.test(path)) { image.src = path; return; }
        let current = true;
        function clear() {
            current = false;
            signal?.removeEventListener('abort', clear);
            image.removeEventListener('error', retry, true);
            image.removeEventListener('load', clear);
            active.delete(image);
        }
        let last;
        function retry(event) {
            event.stopImmediatePropagation();
            image.removeEventListener('error', retry, true);
            load(last);
        }
        async function load(failed) {
            try {
                const url = await resolveUrl(path, failed, signal);
                if (!current) return;
                last = url;
                if (!failed) image.addEventListener('error', retry, true);
                image.addEventListener('load', clear, {once:true});
                image.src = url;
            } catch {
                if (!current) return;
                clear();
                image.dispatchEvent(new Event('error'));
            }
        }
        active.set(image, clear);
        signal?.addEventListener('abort', clear, {once:true});
        void load();
    }
    return { resolveUrl, assign };
});
