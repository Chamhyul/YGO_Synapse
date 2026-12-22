/* 공통 외곽의 표시만 담당한다. 값 확정·취소와 기존 잠금/초점 수명주기는 호출자가 소유한다. */
(function (root) {
    'use strict';
    const transitions = new WeakMap();
    const popups = new Map();
    const panelSizes = new Map();
    const resizingPopups = new WeakSet();
    const rowEntrances = new WeakMap();
    const pausedRowAnimations = new WeakMap();
    const pendingRowEntrances = new Map();
    const rowExits = new WeakSet();
    let rowScroll = null;

    // 모달·시트와 높이 전환을 요청한 콘텐츠 외곽의 크기를 관찰한다.
    function canAnimateHeight(panel) {
        return panel.matches('.ui-overlay--modal, .ui-overlay--sheet, [data-animate-height]') || resizingPopups.has(panel);
    }

    function panelRect(panel) {
        if (panel.isConnected === false || panel.closest('[hidden], [inert], [aria-hidden="true"]')) {
            return { height: 0, width: 0 };
        }
        return panel.getBoundingClientRect();
    }

    function outlineFrame(element) {
        const { top, right, left, height } = getComputedStyle(element);
        return { top, right, left, height };
    }

    function stopHeightTransition(state) {
        const animation = state.animation;
        state.animation = null;
        animation?.cancel();
        if (state.row?.animation) {
            state.row.animation.cancel();
            state.row.animation = null;
        }
        if (state.outline?.animation) {
            state.outline.animation.cancel();
            state.outline.animation = null;
        }
        if (state.outline?.targetAnimation) {
            state.outline.targetAnimation.cancel();
            state.outline.targetAnimation = null;
        }
    }

    function syncPanelHeight(panel, immediate = false) {
        const state = panelSizes.get(panel);
        if (!state) return;
        const visible = panelRect(panel);
        const from = state.animation ? visible.height : state.height;
        const row = state.row;
        const fromRow = row?.animation ? row.element.getBoundingClientRect().height : row?.height;
        const outline = state.outline;
        const fromOutline = outline?.animation ? outlineFrame(outline.element) : outline?.frame;
        const fromTargetHeight = outline?.targetAnimation
            ? outline.target.getBoundingClientRect().height : outline?.targetHeight;
        stopHeightTransition(state);
        const next = panelRect(panel);
        const nextRow = row?.element.getBoundingClientRect().height;
        const rowChanged = row?.element.animate && Math.abs(fromRow - nextRow) >= 1;
        const widthChanged = Math.abs(state.width - next.width) > 1;
        state.height = next.height;
        state.width = next.width;
        if (row) row.height = nextRow;
        if (outline) {
            outline.targetHeight = outline.target.getBoundingClientRect().height;
            const targetSize = `${outline.targetHeight}px`;
            if (outline.element.style.getPropertyValue('--height-outline-target-size') !== targetSize) {
                outline.element.style.setProperty('--height-outline-target-size', targetSize);
            }
            outline.frame = outlineFrame(outline.element);
        }
        const outlineChanged = fromOutline && Object.keys(fromOutline).some(key => fromOutline[key] !== outline.frame[key]);
        const targetChanged = outline && Math.abs(fromTargetHeight - outline.targetHeight) >= 1;
        const time = duration();
        if (immediate || !canAnimateHeight(panel) ||
            transitions.has(panel) || widthChanged || !from || !next.height ||
            (Math.abs(from - next.height) < 1 && !rowChanged && !outlineChanged && !targetChanged) || !panel.animate || !time) return;
        const timing = { duration: time, easing: 'ease' };
        const animation = panel.animate([
            { height: `${from}px` }, { height: `${next.height}px` }
        ], timing);
        state.animation = animation;
        if (rowChanged) {
            row.animation = row.element.animate([
                { height: `${fromRow}px` }, { height: `${nextRow}px` }
            ], timing);
            row.animation.finished.catch(() => {});
        }
        if (outlineChanged) {
            outline.animation = outline.element.animate([fromOutline, outline.frame], timing);
            outline.animation.finished.catch(() => {});
        }
        if (targetChanged) {
            // 버튼의 새 최소 높이가 전환 중간의 높이를 제한하지 않게 한다.
            outline.targetAnimation = outline.target.animate([
                { height: `${fromTargetHeight}px`, minHeight: '0px' },
                { height: `${outline.targetHeight}px`, minHeight: '0px' }
            ], timing);
            outline.targetAnimation.finished.catch(() => {});
        }
        animation.finished.then(() => {
            if (state.animation !== animation) return;
            state.animation = null;
            state.height = panelRect(panel).height;
            if (row) row.animation = null;
            if (outline) {
                outline.animation = null;
                outline.targetAnimation = null;
            }
        }, () => {});
    }

    function observePanelSizes() {
        if (!root.ResizeObserver || !root.MutationObserver) return;
        const selector = '.ui-overlay__panel, [data-animate-height]';
        const resize = new root.ResizeObserver(entries => {
            for (const { target } of entries) {
                const state = panelSizes.get(target);
                // 전환 중간 크기를 새 자연 높이로 처리하지 않는다.
                if (state && !state.animation) syncPanelHeight(target);
            }
        });
        const register = panel => {
            if (panelSizes.has(panel) || !canAnimateHeight(panel)) return;
            const rect = panelRect(panel);
            const row = panel.matches('[data-animate-height]') && panel.querySelector('[data-animate-height-row]');
            const outline = row && panel.querySelector('[data-animate-height-outline]');
            const outlineTarget = outline && row.querySelector('[data-animate-height-outline-target]');
            panelSizes.set(panel, {
                height: rect.height, width: rect.width, animation: null,
                row: row ? { element: row, height: row.getBoundingClientRect().height, animation: null } : null,
                outline: outlineTarget ? {
                    element: outline, frame: outlineFrame(outline), animation: null,
                    target: outlineTarget, targetHeight: outlineTarget.getBoundingClientRect().height, targetAnimation: null,
                } : null,
            });
            resize.observe(panel);
        };
        document.querySelectorAll(selector).forEach(register);
        const mutations = new root.MutationObserver(records => {
            const changed = new Set();
            for (const record of records) {
                const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
                // 고정 높이 수량 휠의 내부 갱신은 패널 크기를 바꾸지 않는다.
                if (target?.closest('.qty-scroll-picker')) continue;
                // 장식용 외곽선의 측정값은 콘텐츠 높이를 바꾸지 않는다.
                if (record.attributeName === 'style' && target?.hasAttribute('data-animate-height-outline')) continue;
                const panel = target?.closest(selector);
                if (panel) { register(panel); changed.add(panel); }
                if (record.type === 'childList') {
                    record.addedNodes.forEach(node => {
                        if (node.nodeType !== 1) return;
                        if (node.matches(selector)) register(node);
                        node.querySelectorAll(selector).forEach(register);
                    });
                }
                // 시트 상위 루트의 display·inert 변경도 최초 표시/종료로 처리한다.
                if (record.type === 'attributes') {
                    for (const tracked of panelSizes.keys()) {
                        if (target?.contains(tracked)) changed.add(tracked);
                    }
                }
            }
            for (const [panel, state] of panelSizes) {
                if (panel.isConnected === false) {
                    stopHeightTransition(state);
                    resize.unobserve(panel);
                    panelSizes.delete(panel);
                }
            }
            changed.forEach(panel => syncPanelHeight(panel));
        });
        mutations.observe(document.documentElement, { subtree: true, childList: true, characterData: true,
            attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden'] });
        document.addEventListener('load', event => {
            const panel = event.target.closest?.(selector);
            if (panel) syncPanelHeight(panel);
        }, true);
    }

    function duration() {
        return root.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 200;
    }

    // 탭 전환 높이가 섞이지 않도록 현재 탭의 본문에만 관리 영역과 같은 올림을 적용한다.
    const roundPanelHeight = root.CSS?.supports?.('height', 'calc-size(auto, round(up, size, 1px))');
    function rowContentHeight(list) {
        const content = list.closest('.mode-form-content') || list;
        const { top, bottom, height } = content.getBoundingClientRect();
        if (roundPanelHeight) return Math.ceil(height);
        return Math.round(bottom) - Math.round(top);
    }

    function followRowLayout() {
        const { scroller, lists } = rowScroll;
        let delta = 0;
        for (const [list, state] of lists) {
            if (!list.getClientRects().length || list.closest('.mode-form[inert], #app-page-manage:not(.active)')) {
                lists.delete(list);
                continue;
            }
            const height = rowContentHeight(list);
            if (state.follow) delta += height - state.height;
            state.height = height;
            if (!state.animations.size) lists.delete(list);
        }
        const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        const actual = scroller.scrollTop;
        // 브라우저가 문서 끝에서 먼저 스크롤을 제한한 경우 같은 감소량을 중복 적용하지 않는다.
        const from = actual === Math.min(rowScroll.actual, max) ? rowScroll.target : actual;
        rowScroll.target = Math.max(0, Math.min(max, from + delta));
        if (delta) scroller.scrollTop = rowScroll.target;
        rowScroll.actual = scroller.scrollTop;

        if (lists.size) root.requestAnimationFrame(followRowLayout);
        else {
            scroller.classList.remove('is-following-row-motion');
            rowScroll = null;
        }
    }

    // 삽입 전에 기존 마지막 행의 여백까지 측정한다. 묶음 추가는 첫 행의 기준을 공유한다.
    function measureBeforeRowAdd(list) {
        if (!list.lastElementChild || pendingRowEntrances.has(list.lastElementChild) ||
            rowScroll?.lists.has(list) || !duration()) return;
        return rowContentHeight(list);
    }

    function trackRowLayout(list, animation, startHeight, follow = true) {
        const scroller = document.scrollingElement;
        if (!list || !scroller || !root.requestAnimationFrame) return;
        if (!rowScroll) {
            const top = scroller.scrollTop;
            rowScroll = { scroller, target: top, actual: top, lists: new Map() };
            scroller.classList.add('is-following-row-motion');
            root.requestAnimationFrame(followRowLayout);
        }
        const lists = rowScroll.lists;
        if (!lists.has(list)) lists.set(list, { height: startHeight ?? rowContentHeight(list), animations: new Set() });
        const state = lists.get(list);
        state.follow ||= follow;
        const { animations } = state;
        animations.add(animation);
        const stop = () => animations.delete(animation);
        animation.finished.then(stop, stop);
    }

    const collapsedRowFrame = { minHeight: '0px', height: '0px', paddingBlockStart: '0px', paddingBlockEnd: '0px', opacity: 0, overflow: 'clip' };

    function rowFrame(row) {
        const { paddingBlockStart, paddingBlockEnd, opacity } = getComputedStyle(row);
        return {
            minHeight: '0px', height: `${row.getBoundingClientRect().height}px`,
            paddingBlockStart, paddingBlockEnd, opacity, overflow: 'clip',
        };
    }

    function startRowEntrances() {
        const time = duration();
        const measured = [];
        // 묶음 추가의 행 높이를 한 번에 읽고, 전환은 같은 프레임에 시작한다.
        for (const [row, state] of pendingRowEntrances) {
            if (!time || !row.getClientRects().length) {
                rowEntrances.delete(row);
                continue;
            }
            measured.push({ row, state, frame: rowFrame(row) });
        }
        pendingRowEntrances.clear();

        const timing = { duration: time, easing: 'ease' };
        for (const { row, state, frame } of measured) {
            const animation = row.animate([collapsedRowFrame, frame], timing);
            if (state.startTime !== null) animation.startTime = state.startTime;
            state.animation = animation;
            const clear = () => rowEntrances.delete(row);
            animation.finished.then(clear, clear);
        }
        for (const { row, state } of measured) trackRowLayout(row.parentElement, state.animation, state.startHeight);
    }

    function animateRowEntrance(row, previousRow, startHeight) {
        if (!row?.animate || rowEntrances.has(row)) return;
        const previous = rowEntrances.get(previousRow);
        if (previousRow && !previous) return;
        // 같은 목록을 다시 그리면 이미 시작한 행의 전환을 이어간다.
        const startTime = previous?.animation?.startTime ?? previous?.startTime ?? null;
        const state = { startTime, startHeight: startHeight ?? previous?.startHeight, animation: null };
        rowEntrances.set(row, state);
        pendingRowEntrances.set(row, state);
        if (pendingRowEntrances.size === 1) queueMicrotask(startRowEntrances);
    }

    // 탭이 닫히는 동안 추가·삭제 중인 행의 높이를 고정하고 닫힌 뒤 마무리한다.
    function freezeClosingRowAnimations() {
        if (pendingRowEntrances.size) startRowEntrances();
        if (!rowScroll) return;
        for (const [list, state] of rowScroll.lists) {
            const panel = list.closest('.mode-form[inert]');
            if (!panel) continue;
            rowScroll.lists.delete(list);
            const paused = [];
            for (const animation of state.animations) {
                const row = animation.effect?.target;
                if (row?.parentElement !== list || animation.playState !== 'running') continue;
                const time = animation.currentTime;
                animation.pause();
                animation.currentTime = time ?? 0;
                paused.push(animation);
            }
            if (!paused.length) continue;
            pausedRowAnimations.set(panel, paused);
            const finish = () => {
                if (pausedRowAnimations.get(panel) !== paused) return;
                pausedRowAnimations.delete(panel);
                paused.forEach(animation => animation.finish());
            };
            const collapse = panel.getAnimations().find(a => a.transitionProperty === 'grid-template-rows');
            if (collapse) collapse.finished.then(finish, finish);
            else finish();
        }
    }

    // 닫히기 전에 되돌아오면 입력 행을 재생성하지 않고 남은 구간만 이어간다.
    function resumeRowAnimations(panel) {
        const paused = pausedRowAnimations.get(panel);
        if (!paused) return false;
        pausedRowAnimations.delete(panel);
        for (const animation of paused) {
            animation.play();
            trackRowLayout(animation.effect.target.parentElement, animation, undefined, false);
        }
        return true;
    }

    function animateRowExit(row) {
        const time = duration();
        if (pendingRowEntrances.delete(row)) {
            rowEntrances.delete(row);
            return false;
        }
        if (!time || !row.animate || !row.getClientRects().length) return false;
        const frame = rowFrame(row);
        rowEntrances.get(row)?.animation?.cancel();
        // 삭제된 행은 화면에서 줄어드는 동안에도 입력 목록의 집계와 탐색에서 제외한다.
        row.removeAttribute('data-index');
        row.inert = true;
        rowExits.add(row);
        const animation = row.animate([frame, collapsedRowFrame], { duration: time, easing: 'ease', fill: 'forwards' });
        trackRowLayout(row.parentElement, animation);
        const remove = () => {
            rowExits.delete(row);
            row.remove();
        };
        animation.finished.then(remove, remove);
        return true;
    }

    function restoreRowExits(list, previousChildren) {
        if (!previousChildren) return;
        const rows = [...list.children];
        let index = 0;
        for (const child of previousChildren) {
            if (child.hasAttribute('data-index')) index++;
            else if (rowExits.has(child)) list.insertBefore(child, rows[index] ?? null);
        }
    }

    async function waitForHeightTransition(panel) {
        // 호출자가 바꾼 레이아웃을 관찰자가 높이 전환에 반영할 때까지 기다린다.
        await Promise.resolve();
        let previous;
        let animation = panelSizes.get(panel)?.animation;
        while (animation && animation !== previous) {
            await animation.finished.catch(() => {});
            previous = animation;
            animation = panelSizes.get(panel)?.animation;
        }
    }

    // 입력 레이어만 키보드를 따라가고, 그 아래 시트는 레이아웃 뷰포트를 유지한다.
    const coveredSheets = new Map();
    function coverInputSheet(overlay, trigger) {
        const sheet = trigger?.closest?.('#mobile-entry-bottom-sheet, #stock-popup, #location-edit-sheet');
        if (!sheet?.classList.contains('ui-overlay--sheet') || !root.visualViewport) return;
        coveredSheets.set(sheet, overlay);
        sheet.classList.add('is-under-input');
    }

    function releaseInputSheets() {
        if (!coveredSheets.size) return;
        const viewport = root.visualViewport;
        const restored = viewport.height >= document.documentElement.clientHeight - 1;
        for (const [sheet, overlay] of coveredSheets) {
            // 닫기 애니메이션과 키보드 복원 순서는 기기마다 다르다.
            if (!sheet.hidden && sheet.isConnected && (!overlay.hidden || !restored)) continue;
            sheet.classList.remove('is-under-input');
            coveredSheets.delete(sheet);
        }
    }

    let lastViewport;
    let shellMotion;
    let restoringShell;
    const editable = 'input:read-write, textarea:read-write, [contenteditable]:read-write';

    function animateInputShell(shell, from) {
        shellMotion?.cancel();
        shellMotion = null;
        if (!duration() || !shell.animate) return;
        const motion = shell.animate([{ height: from.height + 'px', top: from.top + 'px', offset: 0 }], {
            duration: shellDuration, easing: 'ease-out'
        });
        shellMotion = motion;
        motion.onfinish = () => { if (shellMotion === motion) shellMotion = null; };
    }

    function clearShellRestore() {
        restoringShell?.classList.remove('is-keyboard-closing');
        restoringShell = null;
    }

    let rise;
    const shellDuration = 300;
    const keyboardGap = height => Math.min(100, height * 0.2);

    // 페이지를 새로 열면 초기화한다. 키보드가 가린 높이만 기억해 주소창 높이 변화에 대응한다.
    const keyboardHeights = new Map();
    let measurementTimer;
    function keyboardKey(input) {
        const html = document.documentElement;
        const numeric = ['numeric', 'decimal'].includes(input.inputMode) || input.type === 'number';
        return (numeric ? 'numeric' : 'text') + (html.clientWidth > html.clientHeight ? '-landscape' : '-portrait');
    }

    function rememberKeyboardHeight(height, layoutHeight) {
        const input = document.activeElement;
        const gap = layoutHeight - height - (input?.id === 'qty-inline-input' ? root.visualViewport.offsetTop : 0);
        if (gap < keyboardGap(layoutHeight) || height <= 0 || !input?.matches(editable) ||
            !input.closest('.ui-input-shell, .qty-overlay-content')) return;
        // 연속 resize 중간값과 포커스가 빠진 뒤의 닫힘 높이를 제외한다.
        const key = keyboardKey(input);
        measurementTimer = root.setTimeout(() => {
            if (document.activeElement === input && root.visualViewport.height === height) {
                keyboardHeights.set(key, gap);
            }
        }, 80);
    }

    function stopRise() {
        if (!rise) return;
        root.cancelAnimationFrame(rise.frame);
        root.clearTimeout(rise.timeout);
        rise.shell.style.removeProperty('height');
        rise = null;
    }

    // 현재 위치와 속도에서 목표 높이까지 3차 보간한다. 목표가 바뀌어도 종료 시각은 유지한다.
    function advanceRise(now) {
        const r = rise;
        const remaining = Math.max(1, r.end - r.time);
        const t = Math.min(1, Math.max(0, (now - r.time) / remaining));
        const distance = r.goal - r.height;
        // 목표가 가까워지거나 방향이 바뀔 때 오버슈트를 막는다.
        const slope = Math.sign(distance) * Math.max(0, Math.min(
            Math.sign(distance) * r.velocity * remaining, 3 * Math.abs(distance)));
        r.height += distance * t * t * (3 - 2 * t) + slope * t * (1 - t) ** 2;
        r.velocity = (1 - t) * (6 * distance * t + slope * (1 - 3 * t)) / remaining;
        r.time = Math.max(now, r.time);
        r.shell.style.height = r.height + 'px';
        if (t === 1) {
            r.frame = null;
            if (r.measured) stopRise();
            return;
        }
        r.frame = root.requestAnimationFrame(advanceRise);
    }

    function targetRise(height) {
        if (rise.measured && rise.goal === height) return;
        root.clearTimeout(rise.timeout);
        rise.measured = true;
        if (rise.goal === height) {
            if (rise.frame === null) stopRise();
            return;
        }
        rise.goal = height;
        // 키보드 높이가 늦게 도착한 경우에만 짧은 보정 구간을 확보한다.
        const now = root.performance.now();
        if (now >= rise.end) rise.time = now;
        rise.end = Math.max(rise.end, now + 90);
        rise.frame ??= root.requestAnimationFrame(advanceRise);
    }

    function startRise(shell, viewport, input) {
        const now = root.performance.now();
        const height = shell.getBoundingClientRect().height;
        shellMotion?.cancel();
        shellMotion = null;
        shell.style.height = height + 'px';
        const cached = keyboardHeights.get(keyboardKey(input));
        const goal = cached && cached < viewport.height
            ? document.documentElement.clientHeight - cached
            : viewport.height * 0.65;
        rise = { shell, height, velocity: 0, time: now, end: now + shellDuration,
            goal, measured: false };
        rise.frame = root.requestAnimationFrame(advanceRise);
        // 외장 키보드 등으로 화면이 줄어들지 않으면 원래 높이로 복귀한다.
        rise.timeout = root.setTimeout(() => targetRise(viewport.height), 500);
    }

    // 수량은 고정된 배경막 위에서 패널만 이동한다. 검색 셸의 높이 보간과 분리한다.
    let quantity;
    function placeQuantity(state, lift, ms) {
        const { panel } = state;
        panel.style.setProperty('--qty-motion', ms + 'ms');
        panel.style.setProperty('--qty-y', -lift + 'px');
    }

    function syncQuantity(viewport, immediate = false) {
        const state = quantity;
        if (!state) return;
        const layout = document.documentElement.clientHeight;
        state.top = viewport.offsetTop;
        const lift = Math.max(0, layout - viewport.height - state.top);
        if (!state.measured && !immediate && lift < keyboardGap(layout)) return;
        root.clearTimeout(state.timer);
        state.measured = true;
        // 연속 알림마다 전환을 다시 시작하지 않는다.
        const settle = () => {
            const remaining = state.end - root.performance.now();
            placeQuantity(state, lift, immediate || !duration() ? 0 : Math.max(90, remaining));
        };
        if (immediate || !duration()) settle();
        else state.timer = root.setTimeout(settle, 45);
    }

    function prepareQuantity(input) {
        const viewport = root.visualViewport;
        const html = document.documentElement;
        if (!viewport || !html.classList.contains('is-mobile-device') || quantity) return;
        const panel = input.closest('.qty-overlay-content');
        const state = { panel, top: viewport.offsetTop, end: root.performance.now() + shellDuration };
        quantity = state;
        if ((viewport.scale ?? 1) !== 1 || !duration() ||
            html.clientHeight - viewport.height >= keyboardGap(html.clientHeight)) {
            syncQuantity(viewport, true);
            return;
        }
        const cached = keyboardHeights.get(keyboardKey(input));
        placeQuantity(state, cached && cached < viewport.height ? cached : viewport.height * 0.35, shellDuration);
    }

    function focusQuantity(input) {
        if (!quantity) prepareQuantity(input);
        const state = quantity;
        if (state && !state.measured) {
            root.clearTimeout(state.timer);
            state.timer = root.setTimeout(() => placeQuantity(state, 0, 90), 500);
        }
    }

    async function startQuantityEntry(input) {
        // 상승 중 첫 키 입력이 기존 수량에 이어 붙지 않도록 표시값만 남긴다.
        input.placeholder = input.value;
        input.value = '';
        // iOS에서 숫자 키보드가 열리도록 탭 처리 중에 포커스부터 준다.
        input.focus({ preventScroll: true });
        if (document.activeElement !== input) return;
        const state = quantity;
        const panel = input.closest('.qty-overlay-content');
        let cancelled = false;
        let touched = false;
        const cancel = event => {
            if (event.type === 'pointerdown') {
                touched = true;
                return;
            }
            if (event.type === 'input') input.placeholder = '';
            cancelled = true;
        };
        const events = ['input', 'pointerdown', 'blur'];
        for (const name of events) input.addEventListener(name, cancel);
        try {
            // 실측 높이 보정으로 전환이 교체되면 새 전환까지 기다린다.
            let previous;
            while (!cancelled && quantity === state && document.activeElement === input &&
                !input.hidden && !panel.closest('[hidden], [inert]')) {
                const motion = panel.getAnimations?.().find(a => a.transitionProperty === 'transform');
                if (!motion || motion === previous) {
                    if (!input.value) input.value = input.placeholder;
                    input.placeholder = '';
                    if (!touched) input.select();
                    return;
                }
                previous = motion;
                await motion.finished.catch(() => {});
            }
        } finally {
            for (const name of events) input.removeEventListener(name, cancel);
        }
    }

    function endQuantityEntry() {
        if (!quantity) return;
        root.clearTimeout(quantity.timer);
        placeQuantity(quantity, 0, duration() ? shellDuration : 0);
        quantity = null;
    }

    function blurQuantity(input) {
        root.requestAnimationFrame(() => {
            if (!quantity || document.activeElement === input) return;
            endQuantityEntry();
        });
    }

    function onInputBlur({ target }) {
        if (target.id === 'qty-inline-input') return blurQuantity(target);
        const shell = target.closest('.ui-input-shell');
        if (!shell || !target.matches(editable) || !root.visualViewport) return;
        // Safari는 키보드가 사라진 뒤에야 resize를 보낼 수 있다. 입력란 간 이동은 한 프레임 뒤 구별한다.
        root.requestAnimationFrame(() => {
            if (restoringShell || document.activeElement?.matches(editable)) return;
            const rising = rise?.shell === shell;
            const from = shell.getBoundingClientRect();
            if (rising) stopRise();
            const html = document.documentElement;
            if (!shell.matches('.active:not([inert]):not([hidden])') || !html.classList.contains('is-mobile-device')) return;
            const { height, scale = 1 } = root.visualViewport;
            if (scale !== 1) return;
            if (html.clientHeight - height >= keyboardGap(html.clientHeight)) {
                restoringShell = shell;
                shell.classList.add('is-keyboard-closing');
            } else if (!rising) return;
            animateInputShell(shell, from);
        });
    }

    function onInputFocus({ target }) {
        if (target.id === 'qty-inline-input') return focusQuantity(target);
        if (!target.matches(editable)) return;
        const shell = target.closest('.ui-input-shell');
        if (rise && rise.shell !== shell) stopRise();
        if (restoringShell) {
            const previous = restoringShell;
            const from = previous.getBoundingClientRect();
            clearShellRestore();
            if (previous === shell) {
                animateInputShell(shell, from);
                return;
            }
        }
        const viewport = root.visualViewport;
        const html = document.documentElement;
        if (!shell || rise || !viewport || !html.classList.contains('is-mobile-device') ||
            !duration() || (viewport.scale ?? 1) !== 1 || html.clientHeight - viewport.height >= keyboardGap(html.clientHeight)) return;
        startRise(shell, viewport, target);
    }

    function syncInputShell(viewport) {
        const html = document.documentElement;
        if (!viewport || !html.classList.contains('is-mobile-device')) return;
        const previous = lastViewport;
        const { height, scale = 1 } = viewport;
        const width = html.clientWidth;
        const layoutHeight = html.clientHeight;
        lastViewport = { height, scale, width, layoutHeight };
        if (!previous) return;

        if (measurementTimer != null) {
            root.clearTimeout(measurementTimer);
            measurementTimer = null;
        }
        // 회전·창 크기 변경·확대는 키보드 전환으로 처리하지 않는다.
        if (width !== previous.width || layoutHeight !== previous.layoutHeight ||
            scale !== 1 || previous.scale !== 1) {
            syncQuantity(viewport, true);
            stopRise();
            clearShellRestore();
            shellMotion?.cancel();
            shellMotion = null;
            return;
        }

        if (!restoringShell) rememberKeyboardHeight(height, layoutHeight);
        if (quantity) return syncQuantity(viewport);
        if (rise) {
            if (rise.measured || layoutHeight - height >= keyboardGap(layoutHeight)) targetRise(height);
            return;
        }

        // 이미 복원 중인 셸은 뒤늦은 중간값과 최종 resize로 다시 움직이지 않는다.
        if (restoringShell) {
            if (height >= layoutHeight - 1) clearShellRestore();
            return;
        }

        // 프레임별로 전달되는 높이는 그대로 따른다. 한 번에 바뀌는 키보드 높이만 보간한다.
        const delta = height - previous.height;
        const threshold = keyboardGap(layoutHeight);
        if (Math.abs(delta) < threshold || Math.max(height, previous.height) < layoutHeight - threshold) return;
        const focused = document.activeElement?.closest('.ui-input-shell');
        const shell = focused || document.querySelector('.ui-input-shell.active:not([inert])');
        if (!shell || shell.hidden || !shell.animate) return;

        animateInputShell(shell, shell.getBoundingClientRect());
    }

    function syncViewport(event) {
        const viewport = root.visualViewport;
        if (event?.type !== 'scroll') syncInputShell(viewport);
        else if (quantity && viewport.offsetTop !== quantity.top) {
            syncQuantity(viewport);
        }
        const style = document.documentElement.style;
        const height = `${viewport?.height || root.innerHeight}px`;
        const top = `${viewport?.offsetTop || 0}px`;
        if (style.getPropertyValue?.('--overlay-viewport-height') !== height) {
            style.setProperty('--overlay-viewport-height', height);
        }
        if (style.getPropertyValue?.('--overlay-viewport-top') !== top) {
            style.setProperty('--overlay-viewport-top', top);
        }
        releaseInputSheets();
        for (const [panel, { trigger, options }] of popups) {
            if (panel.isConnected === false) {
                stopTransition(panel);
                popups.delete(panel);
            } else placePopup(panel, trigger, options);
        }
    }

    function stopTransition(panel) {
        const previous = transitions.get(panel);
        transitions.delete(panel);
        previous?.animations.forEach(animation => animation.cancel());
        if (previous?.timer) clearTimeout(previous.timer);
    }

    function animate(panel, backdrop, opening, { hide, complete } = {}) {
        const backdropFrom = backdrop && !opening ? Number(getComputedStyle(backdrop).opacity) : 0;
        const targetOpacity = opening ? 1 : 0;
        stopTransition(panel);
        syncPanelHeight(panel, true);
        const state = { animations: [], timer: null };
        transitions.set(panel, state);
        const finish = () => {
            if (transitions.get(panel) !== state) return;
            transitions.delete(panel);
            if (!opening) hide?.();
            backdrop?.classList.toggle('active', opening);
            state.animations.forEach(animation => animation.cancel());
            syncPanelHeight(panel, true);
            complete?.();
        };
        const time = duration();
        const sheet = panel.classList.contains('ui-overlay--sheet');
        const moved = sheet ? 'translateY(100%)' : 'translateY(-8px)';
        if (panel.animate && time) {
            const current = getComputedStyle(panel);
            const from = { opacity: current.opacity, transform: current.transform };
            const to = { opacity: targetOpacity, transform: opening ? 'translateY(0)' : moved };
            state.animations.push(panel.animate([opening ? { opacity: 0, transform: moved } : from, to],
                { duration: time, easing: 'ease', fill: 'forwards' }));
            if (backdrop) state.animations.push(backdrop.animate(
                [{ opacity: backdropFrom }, { opacity: targetOpacity }],
                { duration: time, easing: 'ease', fill: 'forwards' }));
            Promise.all(state.animations.map(animation => animation.finished)).then(finish, () => {});
        } else if (time) state.timer = setTimeout(finish, time);
        else finish();
    }

    function installModal(instance) {
        if (!instance || !instance.el.classList.contains('ui-overlay') || instance._commonOverlayInstalled) return;
        instance._commonOverlayInstalled = true;
        const backdrop = instance.$overlay[0];
        backdrop.classList.add('ui-overlay__backdrop', 'color-backdrop-navi');
        instance.options.preventScrolling = false; // 기존 공통 수명주기가 중첩 창의 잠금을 소유한다.
        instance._animateIn = function () {
            const sheet = document.documentElement.classList.contains('is-mobile-device');
            this.el.classList.toggle('ui-overlay--sheet', sheet);
            this.el.classList.toggle('ui-overlay--modal', !sheet);
            this.el.classList.toggle('shadow-mobile-sheet', sheet);
            this.el.classList.toggle('shadow-modal', !sheet);
            syncViewport();
            this.el.hidden = false;
            this.el.style.removeProperty('top');
            this.el.style.removeProperty('bottom');
            this.el.style.removeProperty('transform');
            animate(this.el, backdrop, true, { complete: () => this.options.onOpenEnd?.call(this, this.el) });
        };
        instance._animateOut = function () {
            animate(this.el, backdrop, false, {
                hide: () => { this.el.hidden = true; },
                complete: () => {
                    this.$overlay.remove();
                    this.options.onCloseEnd?.call(this, this.el);
                },
            });
        };
    }

    function placePopup(panel, trigger, options = {}) {
        const viewTop = root.visualViewport?.offsetTop || 0;
        const viewHeight = root.visualViewport?.height || root.innerHeight;
        const viewLeft = root.visualViewport?.offsetLeft || 0;
        const viewWidth = root.visualViewport?.width || root.innerWidth;
        const rect = (options.anchorElement ?? trigger)?.getBoundingClientRect();
        const gap = options.gap ?? 8;
        const bottom = viewTop + viewHeight - 16;
        if (options.fitBelow && rect) {
            panel.style.removeProperty('--overlay-popup-available-height');
            const availableBelow = Math.floor(bottom - rect.bottom - gap);
            if (availableBelow >= Math.min(220, panel.offsetHeight)) {
                panel.style.setProperty('--overlay-popup-available-height', `${availableBelow}px`);
            }
        }
        const rightEdge = options.rightBoundary?.getBoundingClientRect().right;
        const width = rightEdge == null ? panel.offsetWidth : panel.getBoundingClientRect().width;
        const height = panel.offsetHeight;
        const center = options.centerElement?.getBoundingClientRect();
        const preferredLeft = center ? center.left + (center.width - width) / 2 : rect?.left ?? viewLeft + (viewWidth - width) / 2;
        const right = Math.min(viewLeft + viewWidth - 16, rightEdge ?? Infinity);
        const left = Math.max(viewLeft + 16, Math.min(preferredLeft, right - width));
        const preferred = rect ? rect.bottom + gap : viewTop + (viewHeight - height) / 2;
        const above = rect ? rect.top - height - gap : preferred;
        const top = Math.max(viewTop + 16, Math.min(preferred + height <= bottom ? preferred : above, bottom - height));
        let originLeft = 0, originTop = 0;
        if (center) {
            // 변환된 조상 안의 fixed 좌표를 뷰포트 좌표와 구분한다.
            for (let parent = panel.parentElement; parent; parent = parent.parentElement) {
                const style = getComputedStyle(parent);
                if (style.transform && style.transform !== 'none') {
                    const origin = parent.getBoundingClientRect();
                    originLeft = origin.left + parent.clientLeft - parent.scrollLeft;
                    originTop = origin.top + parent.clientTop - parent.scrollTop;
                    break;
                }
            }
        }
        panel.style.left = `${left - originLeft}px`;
        panel.style.top = `${top - originTop}px`;
    }

    function openPopup(panel, trigger, options = {}) {
        stopTransition(panel);
        popups.delete(panel);
        popups.set(panel, { trigger, options });
        panel.hidden = false;
        panel.inert = false;
        placePopup(panel, trigger, options);
        animate(panel, null, true);
    }

    function getKeyboardPopup() {
        return [...popups.keys()].findLast(panel =>
            panel.isConnected && !panel.hidden && panel.matches('.ui-overlay--popup[role="dialog"]'));
    }

    function closePopup(panel, onClose) {
        popups.delete(panel);
        panel.inert = true;
        animate(panel, null, false, {
            hide: () => { panel.hidden = true; },
            complete: onClose,
        });
    }

    // 내용 교체를 요청한 팝업만 모달·시트와 같은 높이 전환을 사용한다.
    function updatePopup(panel, update, trigger) {
        resizingPopups.add(panel);
        if (!panelSizes.has(panel)) {
            const rect = panelRect(panel);
            panelSizes.set(panel, { height:rect.height, width:rect.width, animation:null });
        }
        if (trigger !== undefined) popups.set(panel, { trigger, options: popups.get(panel)?.options || {} });
        update();
        syncPanelHeight(panel);
    }

    root.AppOverlays = {
        coverInputSheet, releaseInputSheets, startQuantityEntry, endQuantityEntry,
        duration, installModal, openPopup, closePopup, placePopup, updatePopup, waitForHeightTransition, getKeyboardPopup,
        measureBeforeRowAdd, animateRowEntrance, freezeClosingRowAnimations, resumeRowAnimations, animateRowExit, restoreRowExits,
    };
    document.addEventListener?.('focusout', onInputBlur);
    document.addEventListener?.('focusin', onInputFocus);
    root.addEventListener('resize', syncViewport);
    root.addEventListener('scroll', syncViewport, true);
    root.visualViewport?.addEventListener('resize', syncViewport);
    root.visualViewport?.addEventListener('scroll', syncViewport);
    syncViewport();
    // 문서 진입 중에는 번역·탭·등록 행 변경마다 숨은 패널까지 재측정하지 않는다.
    // 초기 배치가 확정되면 그 크기를 시작점으로 기존 높이 전환을 관찰한다.
    const html = document.documentElement;
    if (html.hasAttribute?.('data-entering') && root.MutationObserver) {
        const initial = new root.MutationObserver(() => {
            if (html.hasAttribute('data-entering')) return;
            initial.disconnect();
            observePanelSizes();
        });
        initial.observe(html, { attributes: true, attributeFilter: ['data-entering'] });
    } else observePanelSizes();
})(window);
