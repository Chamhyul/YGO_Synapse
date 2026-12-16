'use strict';
(() => {
    const button = document.querySelector('#copy');
    const status = document.querySelector('#status');
    // Firebase Web SDK 13.0.0이 만든 레코드만 읽는다. 새 DB나 토큰을 직접 만들지 않는다.
    const request = indexedDB.open('firebase-app-check-database');
    request.onupgradeneeded = () => request.transaction.abort();
    const missing = () => {
        status.textContent = '저장된 토큰이 없습니다. 같은 브라우저에서 5005 로그인 창을 한 번 연 뒤 이 페이지를 다시 열어 주세요.';
    };
    request.onerror = request.onblocked = missing;
    request.onsuccess = () => {
        const db = request.result;
        const store = 'firebase-app-check-store';
        if (!db.objectStoreNames.contains(store)) { db.close(); return missing(); }
        const lookup = db.transaction(store, 'readonly').objectStore(store).get('debug-token');
        db.close();
        lookup.onerror = missing;
        lookup.onsuccess = () => {
            const token = lookup.result?.value;
            if (typeof token !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(token)) return missing();
            status.textContent = '복사할 준비가 됐습니다.';
            button.disabled = false;
            button.onclick = async () => {
                try {
                    await navigator.clipboard.writeText(token);
                    status.textContent = '복사했습니다. Firebase에 등록한 뒤 로그인 화면으로 돌아가세요.';
                } catch {
                    status.textContent = '클립보드 접근을 허용하고 다시 눌러 주세요.';
                }
            };
        };
    };
})();
