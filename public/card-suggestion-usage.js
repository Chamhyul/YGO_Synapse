// 5005의 확정 검색어 횟수는 현재 브라우저 출처에만 저장합니다.
(function (root) {
    const databaseName = 'YgoCardSuggestionUsage';
    const storeName = 'searchCounts';
    const currentDay = () => Math.floor((Date.now() + 9 * 3600000) / 86400000);

    function recentDays(row, today) {
        return Object.fromEntries(Object.entries(row?.days ?? {}).filter(([day, count]) =>
            Number.isInteger(+day) && today - +day >= 0 && today - +day < 90
            && Number.isSafeInteger(count) && count > 0));
    }

    function countsByWindow(days, today) {
        let week = 0, earlier = 0;
        for (const [day, count] of Object.entries(days)) {
            const age = today - +day;
            if (age >= 0 && age < 7) week += count;
            else if (age >= 7 && age < 90) earlier += count;
        }
        return [week, earlier];
    }

    function create(onChange) {
        let rowsByTerm = new Map();
        let publishedDay = currentDay();
        let channel;
        const connection = new Promise(resolve => {
            try {
                const request = root.indexedDB.open(databaseName, 1);
                request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'term' });
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => resolve(null);
            } catch {
                resolve(null);
            }
        });

        function transact(database, mode, work) {
            return new Promise((resolve, reject) => {
                const transaction = database.transaction(storeName, mode);
                let result;
                transaction.oncomplete = () => resolve(result);
                transaction.onabort = () => reject(transaction.error);
                work(transaction.objectStore(storeName), value => { result = value; });
            });
        }

        function publish() {
            publishedDay = currentDay();
            const counts = new Map();
            for (const [term, row] of rowsByTerm) {
                const windows = countsByWindow(recentDays(row, publishedDay), publishedDay);
                if (windows[0] || windows[1]) counts.set(term, windows);
            }
            onChange(counts);
        }

        async function refresh() {
            const database = await connection;
            if (!database) return;
            try {
                const rows = await transact(database, 'readonly', (store, done) => {
                    const request = store.getAll();
                    request.onsuccess = () => done(request.result);
                });
                rowsByTerm = new Map(rows.filter(row => typeof row.term === 'string'
                    && Number.isSafeInteger(row.count) && row.count > 0).map(row => [row.term, row]));
                publish();
            } catch {
                // 저장소를 사용할 수 없는 페이지에서도 검색은 계속합니다.
            }
        }

        try {
            channel = new root.BroadcastChannel(databaseName);
            channel.onmessage = refresh;
        } catch {
            // 브로드캐스트가 없어도 같은 탭과 새로고침에서는 횟수를 반영합니다.
        }
        const initialRead = refresh();
        const increment = count => Math.min(Number.MAX_SAFE_INTEGER, (Number.isSafeInteger(count) ? count : 0) + 1);
        function incrementRow(term, row, today) {
            const days = recentDays(row, today);
            days[today] = increment(days[today]);
            return { term, count: increment(row?.count), days };
        }

        async function record(term) {
            await initialRead;
            const database = await connection;
            let updated;
            const today = currentDay();
            try {
                if (database) updated = await transact(database, 'readwrite', (store, done) => {
                    const request = store.get(term);
                    request.onsuccess = () => {
                        const next = incrementRow(term, request.result, today);
                        store.put(next);
                        done(next);
                    };
                });
            } catch {
                // 쓰기 오류가 나도 현재 페이지의 횟수는 반영합니다.
            }
            rowsByTerm.set(term, updated ?? incrementRow(term, rowsByTerm.get(term), today));
            publish();
            if (updated) channel?.postMessage('change');
        }

        async function clear() {
            await initialRead;
            const database = await connection;
            try {
                if (database) await transact(database, 'readwrite', store => store.clear());
            } catch {
                // 현재 페이지에 남은 순위 신호는 제거합니다.
            }
            rowsByTerm.clear();
            publish();
            channel?.postMessage('change');
        }

        return {
            record, clear,
            refreshDay() { if (currentDay() !== publishedDay) publish(); },
        };
    }

    if (typeof module === 'object' && module.exports) module.exports = { countsByWindow };
    else root.YgoCardSuggestionUsage = { create };
})(globalThis);
