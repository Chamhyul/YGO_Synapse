(() => {
    const msg = globalThis.YgoI18n?.text ?? String.raw;
    const section = document.getElementById('support-section');
    if (!section) return;
    const form = document.getElementById('support-form');
    const message = document.getElementById('support-message');
    const trigger = document.getElementById('support-open');
    const send = form.querySelector('[type="submit"]');
    const preview = document.documentElement.hasAttribute('data-inquiries-disabled');
    if (preview) section.hidden = false;
    let modal;
    trigger.addEventListener('click', () => {
        if (!preview && !session) return;
        if (!message.readOnly) result.textContent = '';
        modal = getAppModal(form);
        modal.open([trigger]);
        message.focus({preventScroll:true});
    });
    const result = document.getElementById('support-result');
    const badge = document.getElementById('inquiry-badge');
    const bell = document.getElementById('noti-btn');
    let session, timer, revision = 0;

    function display(pending) {
        badge.hidden = document.getElementById('inquiry-alert').hidden = !pending;
        bell.setAttribute('aria-label', globalThis.YgoI18n?.value(bell, pending ? 'notice.inquiries' : 'notice.open', 'aria-label')
            ?? (pending ? '공지사항 열기, 미확인 문의 있음' : '공지사항 열기'));
    }
    function update() {
        const number = globalThis.YgoI18n?.number ?? String;
        document.getElementById('support-count').textContent = msg`${number(message.value.length)} / ${number(message.maxLength)}자`;
        send.disabled = message.readOnly || !message.value.trim();
    }
    function reset() {
        clearInterval(timer);
        if (modal?.isOpen) modal.close();
        session = null;
        revision++;
        display(false);
        section.hidden = !preview;
        message.value = result.textContent = '';
        message.readOnly = false;
        update();
    }
    async function refresh() {
        if (!session?.staff || document.hidden) return;
        const ticket = ++revision;
        try {
            const data = await session.request();
            if (ticket === revision) display(data.pending === true);
        } catch {
            if (ticket === revision) display(false);
        }
    }
    function connect(owner, role, enabled, request) {
        if (!session || owner !== session.owner) reset();
        section.hidden = false;
        const active = enabled && !preview;
        const staff = active && ['admin','owner'].includes(role);
        // 같은 계정의 멤버십 재반영은 진행 중인 조회와 갱신 주기를 유지한다.
        if (staff && session?.staff) {
            session.request = request;
            return;
        }
        clearInterval(timer);
        session = {owner,staff,request: active ? request : null};
        revision++;
        if (!staff) return display(false);
        refresh();
        timer = setInterval(refresh, 60000);
    }
    message.addEventListener('input', () => { result.textContent = ''; update(); });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (preview || !session || !modal?.isOpen || send.disabled) return;
        if (!session.request) {
            result.textContent = msg`미리보기에서는 문의가 전송되지 않습니다.`;
            return;
        }
        const {owner,request} = session;
        message.readOnly = true;
        update();
        result.textContent = msg`보내는 중입니다.`;
        try {
            const data = await request(message.value.trim());
            if (!data.success) throw Error();
            if (owner !== session?.owner) return;
            message.value = '';
            result.textContent = msg`문의가 접수되었습니다.`;
            refresh();
        } catch (error) {
            if (owner === session?.owner) result.textContent = error.status === 429
                ? msg`직전 문의를 보낸 뒤 30초 후에 다시 시도해 주세요.`
                : msg`문의 접수를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.`;
        } finally {
            if (owner === session?.owner) { message.readOnly = false; update(); }
        }
    });
    document.addEventListener('visibilitychange', refresh);
    bell.addEventListener('click', refresh);
    window.YgoInquiries = {connect,reset,refreshLanguage:update};
})();
