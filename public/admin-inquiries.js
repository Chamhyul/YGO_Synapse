(() => {
    const root = document.getElementById('admin-content');
    if (!root || root.hidden || !root.dataset.adminUid) return;
    const status = document.getElementById('inbox-status');
    const items = document.getElementById('inbox-items');
    const more = document.getElementById('inbox-more');
    const all = document.getElementById('inbox-all');
    const refresh = document.getElementById('inbox-refresh');
    const preview = document.documentElement.hasAttribute('data-inquiries-disabled');
    const statusNote = '확인 상태는 운영진 모두에게 적용됩니다.';
    if (preview) {
        // 실제 문의와 같은 요소로 두 상태를 보여 주되 인증·조회·변경 처리는 연결하지 않는다.
        all.checked = true;
        all.addEventListener('click', event => event.preventDefault());
        status.textContent = statusNote;
        items.replaceChildren(
            row({ message: '미확인 문의 내용이 표시됩니다.' }),
            row({ message: '확인한 문의 내용이 표시됩니다.', confirmedAt: true })
        );
        more.hidden = false;
        return;
    }
    const auth = firebase.auth();
    const current = () => !root.hidden && auth.currentUser?.uid === root.dataset.adminUid;
    let busy = false;

    let appCheck;
    async function getAppToken() {
        if (!appCheck) {
            if (!window.firebase?.appCheck) throw Error();
            if (['localhost','127.0.0.1','192.168.0.22'].includes(location.hostname) || location.hostname.endsWith('.local')) {
                window.FIREBASE_APPCHECK_DEBUG_TOKEN ??= true;
            }
            const check = firebase.appCheck();
            check.activate(new firebase.appCheck.ReCaptchaEnterpriseProvider('6Le3FaksAAAAAFE9lMsuyGfgTkvNaVzrThMUthe3'), true);
            appCheck = check;
        }
        const {token} = await appCheck.getToken();
        if (!token) throw Error();
        return token;
    }
    async function request(suffix, body) {
        const owner = auth.currentUser;
        const [token, proof] = await Promise.all([owner.getIdToken(), getAppToken()]);
        if (!current() || owner !== auth.currentUser) throw Error();
        const response = await fetch('/api/v2/inquiries' + suffix, {
            method: body ? 'POST' : 'GET', cache:'no-store', redirect:'error',
            headers:{'X-Firebase-AppCheck':proof,Authorization:'Bearer ' + token, ...(body && {'Content-Type':'application/json'})},
            body:JSON.stringify(body), signal:AbortSignal.timeout(15000)
        });
        if (response.status === 401 || response.status === 403) items.replaceChildren();
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!current() || !data.success) throw Error();
        return data;
    }
    function row(item) {
        const article = document.createElement('article');
        if (!preview) article.dataset.id = item.id;
        const meta = document.createElement('div');
        meta.className = 'inbox-meta';
        const author = document.createElement('span');
        author.className = 'admin-home-note color-text-001';
        author.textContent = preview ? '디자인 미리보기 · 접수 일시'
            : item.nickname + ' · ' + new Date(item.createdAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'});
        meta.append(author);
        if (item.confirmedAt) {
            meta.append('확인됨');
        } else {
            const confirm = document.createElement('button');
            confirm.type = 'button';
            confirm.className = 'ui-button ui-control--disabled color-disabled color-theme shape-capsule admin-home-record-link';
            confirm.textContent = '확인 완료';
            if (!preview) confirm.addEventListener('click', () => load(false,item.id));
            meta.append(confirm);
        }
        const text = document.createElement('p');
        text.textContent = item.message;
        article.append(meta,text);
        return article;
    }
    async function load(append = false, id) {
        if (busy || !current()) return;
        busy = true;
        const controls = [all,refresh,more,...items.querySelectorAll('button')];
        controls.forEach(control => control.disabled = true);
        status.textContent = id ? '확인 처리 중입니다.' : '문의를 불러오는 중입니다.';
        try {
            if (id) await request('/confirm',{id});
            const query = new URLSearchParams({filter:all.checked ? 'all' : 'pending'});
            if (append && items.lastElementChild) query.set('before',items.lastElementChild.dataset.id);
            const data = await request('?' + query);
            if (!append) { items.replaceChildren(); items.scrollTop = 0; }
            items.append(...data.items.map(row));
            more.hidden = !data.more;
            status.textContent = items.childElementCount ? statusNote
                : all.checked ? '접수된 문의가 없습니다.' : '미확인 문의가 없습니다.';
        } catch {
            if (!append) { items.replaceChildren(); more.hidden = true; }
            status.textContent = '처리 결과를 확인하지 못했습니다. 새로고침해 주세요.';
        } finally {
            busy = false;
            controls.forEach(control => control.disabled = false);
        }
    }
    refresh.addEventListener('click', () => load());
    all.addEventListener('change', () => load());
    more.addEventListener('click', () => load(true));
    auth.onAuthStateChanged(() => {
        if (current()) load();
        else items.replaceChildren();
    });
})();
