/* Shared image selector. Values belong to the caller; labels never replace them. */
(function () {
    'use strict';
    const cardQty = globalThis.YgoI18n?.quantity ?? (value => 'x' + value);
    const msg = globalThis.YgoI18n?.text ?? String.raw;

    let active = null;
    let returningHistory = false;

    function close(fromHistory = false, restoreFocus = true) {
        if (!active) return;
        const state = active;
        active = null;
        state.observer.disconnect();
        if (state.mobile) window.closeManagedSheet(state.root, { backdrop: state.backdrop, onClose: () => state.root.remove() });
        else window.AppOverlays.closePopup(state.panel, () => state.root.remove());
        state.anchor.setAttribute('aria-expanded', 'false');
        window.removeEventListener('resize', state.position);
        window.removeEventListener('scroll', state.position, true);
        window.visualViewport?.removeEventListener('resize', state.position);
        if (state.mobile && !fromHistory && history.state?.illustrationPicker) {
            returningHistory = true;
            history.back();
        }
        if (restoreFocus && state.anchor.isConnected) state.anchor.focus({ preventScroll: true });
    }

    window.addEventListener('popstate', event => {
        if (returningHistory) {
            returningHistory = false;
            event.stopImmediatePropagation();
        } else if (active?.mobile) {
            close(true);
            event.stopImmediatePropagation();
        }
    }, true);

    function createCaption(label, qty) {
        const caption = document.createElement('span');
        caption.className = 'illustration-picker-caption';
        caption.textContent = label;
        if (qty != null) {
            const count = document.createElement('span');
            count.className = 'illustration-picker-count';
            count.textContent = cardQty(qty);
            caption.append(count);
        }
        return caption;
    }

    function showPreview(preview, result) {
        if (result.status === 'loaded' && result.url) {
            const image = document.createElement('img');
            image.alt = '';
            image.onerror = () => image.replaceWith(document.createTextNode(msg`이미지 없음`));
            if (globalThis.ArtworkAccess) globalThis.ArtworkAccess.assign(image, result.url);
            else image.src = result.url;
            preview.replaceChildren(image);
        } else preview.textContent = msg`이미지 없음`;
        if (result.overframe) preview.append(IllustrationImages.createOverframeChip(document));
    }

    function appendArtwork(container, label, qty, result) {
        const preview = document.createElement('span');
        preview.className = 'illustration-picker-preview shape-rounded002 color-text-001';
        if (result) showPreview(preview, result);
        else preview.textContent = msg`불러오는 중…`;
        container.append(preview, createCaption(label, qty));
        return preview;
    }

    function open({ anchor, cid, options, value, onSelect, mobile = false, loadPreview = opt => IllustrationImages.preload(cid, opt.val) }) {
        if (options.length < 2 || returningHistory) return;
        if (active?.anchor === anchor) return;
        close(false, false);
        const root = document.createElement('div');
        root.className = mobile ? 'illustration-picker-root is-sheet ui-overlay' : 'illustration-picker-root';
        root.tabIndex = -1;
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-label', msg`일러스트 선택`);
        if (mobile) {
            root.dataset.sheetDisplay = 'css';
            root.hidden = true;
        }
        const panel = document.createElement('section');
        panel.className = 'illustration-picker-panel ui-overlay__panel color-surface-001 color-text-001 ' + (mobile ? 'ui-overlay--sheet shape-rounded-lg shadow-mobile-sheet' : 'ui-overlay--popup shape-rounded003 shadow-large');
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-label', msg`일러스트 선택`);
        if (mobile) panel.setAttribute('aria-modal', 'true');
        const header = document.createElement('div');
        header.className = 'ui-overlay__header';
        const title = document.createElement('h2');
        title.className = 'color-text-000';
        title.textContent = msg`일러스트 선택`;
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'ui-button ui-button--text color-text-001';
        dismiss.setAttribute('aria-label', msg`닫기`);
        dismiss.innerHTML = '<i class="material-icons" aria-hidden="true">close</i>';
        dismiss.onclick = () => close();
        header.append(title, dismiss);
        const grid = document.createElement('div');
        grid.className = 'illustration-picker-grid ui-overlay__body';
        panel.append(header, grid);
        let backdrop = null;
        if (mobile) {
            backdrop = document.createElement('div');
            backdrop.className = 'ui-overlay__backdrop color-surface-black';
            backdrop.setAttribute('aria-hidden', 'true');
            backdrop.hidden = true;
            backdrop.onclick = () => close();
            root.append(backdrop);
        }
        root.append(panel);
        const state = { root, panel, backdrop, anchor, mobile };
        active = state;
        const buttons = options.map(opt => {
            const button = document.createElement('button');
            button.type = 'button';
            const selected = opt.selected ?? (IllustrationImages.ciidValue(opt.val) === IllustrationImages.ciidValue(value));
            button.className = 'illustration-picker-option ui-button shape-rounded003 ' + (selected ? 'color-tint-theme' : 'color-type001');
            const label = opt.editionLabel || IllustrationImages.label(opt.val) || opt.text;
            const accessibleLabel = opt.qty == null ? label : label + ' · ' + cardQty(opt.qty);
            button.setAttribute('aria-label', accessibleLabel);
            button.setAttribute('aria-pressed', String(selected));
            const preview = appendArtwork(button, label, opt.qty);
            button.onclick = () => {
                close();
                onSelect(opt);
            };
            grid.append(button);
            Promise.resolve(loadPreview(opt)).then(result => {
                if (active !== state) return;
                showPreview(preview, result);
                if (result.overframe) {
                    button.setAttribute('aria-label', msg`${accessibleLabel} 오버프레임`);
                }
            });
            return button;
        });
        state.position = () => {
            if (!anchor.isConnected || !anchor.getClientRects().length) return close(false, false);
            if (!mobile) window.AppOverlays.placePopup(panel, anchor);
            const columns = Math.max(1, Math.min(4, options.length, Math.floor((grid.clientWidth + 10) / 120)));
            grid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
        };
        // Closing/removing/resetting a row must invalidate the visible selector.
        const wrapper = anchor.closest('.custom-select-wrapper');
        state.observer = new MutationObserver(records => {
            if (!anchor.isConnected || records.some(record => record.target === wrapper)) close(false, false);
        });
        state.observer.observe(document.body, { childList: true, subtree: true });
        if (wrapper) state.observer.observe(wrapper, { attributes: true, attributeFilter: ['data-options'] });
        document.body.append(root);
        if (mobile) history.pushState({ ...history.state, illustrationPicker: true }, '');
        anchor.setAttribute('aria-expanded', 'true');
        window.addEventListener('resize', state.position);
        window.addEventListener('scroll', state.position, true);
        window.visualViewport?.addEventListener('resize', state.position);
        root.addEventListener('click', event => { if (event.target === root) close(); });
        panel.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault(); event.stopPropagation(); close(); return;
            }
            const index = buttons.indexOf(document.activeElement);
            const columns = grid.style.gridTemplateColumns.match(/repeat\((\d+)/)?.[1] || 1;
            const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: Number(columns), ArrowUp: -Number(columns) }[event.key];
            if (step && index >= 0) {
                event.preventDefault();
                buttons[(index + step + buttons.length) % buttons.length].focus();
            }
            if (event.key === 'Tab') {
                const controls = [dismiss, ...buttons];
                const current = controls.indexOf(document.activeElement);
                if (event.shiftKey && current === 0) { event.preventDefault(); controls.at(-1).focus(); }
                else if (!event.shiftKey && current === controls.length - 1) { event.preventDefault(); dismiss.focus(); }
            }
        });
        const initialFocus = buttons.find(button => button.getAttribute('aria-pressed') === 'true') || buttons[0];
        if (mobile) {
            window.openManagedSheet(root, { backdrop, trigger: anchor, initialFocus, onDismiss: close });
        }
        // 시트가 hidden 상태에서 벗어난 직후 실제 너비로 열 수를 정한다.
        state.position();
        if (!mobile) {
            window.AppOverlays.openPopup(panel, anchor);
            initialFocus.focus({ preventScroll: true });
        }
    }
    document.addEventListener('pointerdown', event => {
        if (active && !active.mobile && !active.root.contains(event.target) && !active.anchor.closest('.custom-select-wrapper')?.contains(event.target)) close(false, false);
    }, true);
    window.IllustrationPicker = { open, close, appendArtwork };
})();
