// 정적 버튼과 검색 결과에서 동적으로 만드는 버튼에 같은 구조를 사용한다.
function createHelpButton(mode, { button = document.createElement('button'), iconOnly = false, preview = false } = {}) {
    button.type = 'button';
    button.classList.add('ui-button', 'ui-button--text', 'color-text-002', 'help-trigger-btn');
    const icon = document.createElement('i');
    icon.className = 'help-trigger-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = 'help';
    button.appendChild(icon);
    if (!iconOnly) {
        const label = document.createElement('span');
        label.textContent = globalThis.YgoI18n?.value(label, 'common.help') ?? '사용법';
        button.appendChild(label);
    }
    if (mode === 'search') {
        button.setAttribute('aria-label', globalThis.YgoI18n?.value(button, 'common.searchHelp', 'aria-label') ?? '카드 검색 사용법');
        if (!iconOnly) button.classList.add('search-detail-help');
    }
    if (!preview) {
        button.onclick = () => {
            const page = mode === 'current' ? UIStore.mode : mode;
            if (page === UIStore.mode) OnboardingManager.start(page, true);
        };
    }
    return button;
}
