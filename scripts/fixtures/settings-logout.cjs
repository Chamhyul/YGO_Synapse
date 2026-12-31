'use strict';

// 화면 이동과 로그아웃 결과의 대기 시간을 분리한다. 실패해도 클릭을 재시도하지 않는다.
async function waitForStableButton(button, timeoutMs) {
    const deadline = performance.now() + timeoutMs;
    const remaining = () => {
        const ms = Math.ceil(deadline - performance.now());
        if (ms <= 0) throw new Error('설정 화면 전환 또는 로그아웃 버튼 위치가 안정되지 않았습니다.');
        return ms;
    };
    await button.waitFor({ state: 'visible', timeout: remaining() });
    await button.scrollIntoViewIfNeeded({ timeout: remaining() });
    let previous;
    let stable = 0;
    while (stable < 3) {
        const box = await button.evaluate(node => {
            const panel = node.closest('#app-page-settings');
            const style = getComputedStyle(panel);
            const rect = node.getBoundingClientRect();
            if (Number(style.opacity) < 1 || style.visibility !== 'visible' ||
                node.matches(':disabled') || node.closest('[inert]') || !rect.width || !rect.height ||
                !node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) {
                return null;
            }
            return [rect.x, rect.y, rect.width, rect.height];
        }, undefined, { timeout: remaining() });
        if (!box || !previous || box.some((v, i) => Math.abs(v - previous[i]) > 0.5)) {
            previous = box;
            stable = box ? 1 : 0;
        } else {
            stable++;
        }
        if (stable < 3) await new Promise(resolve => setTimeout(resolve, Math.min(32, remaining())));
    }
}

async function logoutFromSettings(page, timeoutMs = 3000) {
    const button = page.locator('#app-page-settings.active:not([inert])')
        .getByRole('button', { name: '로그아웃', exact: true });
    try {
        await waitForStableButton(button, timeoutMs);
    } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        throw new Error('설정 화면 전환 또는 로그아웃 버튼 위치가 안정되지 않았습니다.', { cause: error });
    }
    await button.click({ timeout: 3000 });
    await page.getByRole('button', { name: '로그인', exact: true }).waitFor({ state: 'visible', timeout: 6000 });
}

module.exports = { logoutFromSettings };
