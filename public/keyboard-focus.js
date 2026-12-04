(function () {
    'use strict';

    const root = document.documentElement;
    const mobileSearch = document.getElementById('mobile-search-overlay');
    const noticeContent = document.getElementById('notice-content-area');
    const noticeList = document.getElementById('notice-date-list');
    const regionList = document.getElementById('region-dropdown');
    const regionWrapper = regionList?.closest('#region-wrapper');
    const appHeader = document.querySelector('.app-header');
    const mobileDock = document.querySelector('.app-mobile-dock, .admin-bottom-nav');
    const paletteFrameSelector = '[data-palette-viewport] > iframe';
    const focusHost = window.frameElement?.matches(paletteFrameSelector) ? window.parent.document : document;
    let returnToMobileSearchButton = false;
    let disclosureActivation = 0;
    let revealFrame = 0;
    let resizeSettle = 0;
    let noticeListFollowsFocus = false;

    function setPointerFocus(mode) {
        const roots = [focusHost.documentElement, ...Array.from(focusHost.querySelectorAll(paletteFrameSelector),
            frame => frame.contentDocument?.documentElement)];
        for (const root of roots) {
            if (!root) continue;
            if (mode) root.setAttribute('data-pointer-focus', mode);
            else root.removeAttribute('data-pointer-focus');
        }
    }

    document.addEventListener('pointerdown', ({ pointerType }) => {
        root.removeAttribute('data-tab-navigation');
        if (pointerType === 'touch' || pointerType === 'pen') {
            setPointerFocus('touch');
        } else if (root.classList.contains('is-mobile-device') || root.hasAttribute('data-pointer-focus')) {
            setPointerFocus('mouse');
        }
    }, true);

    document.addEventListener('pointermove', ({ pointerType }) => {
        if (pointerType === 'mouse' && root.getAttribute('data-pointer-focus') === 'touch') setPointerFocus('mouse');
    }, true);

    if (mobileSearch) {
        mobileSearch.addEventListener('click', event => {
            if (event.detail === 0 && event.target.closest('.mobile-search__back')) returnToMobileSearchButton = true;
        }, true);
        new MutationObserver(() => {
            if (!mobileSearch.hidden) return;
            const active = document.activeElement;
            if (returnToMobileSearchButton && (active === document.body || mobileSearch.contains(active))) {
                document.querySelector('.app-navi-item--mobile[data-mode="search"]')?.focus({ preventScroll: true });
            }
            returnToMobileSearchButton = false;
        }).observe(mobileSearch, { attributes: true, attributeFilter: ['hidden'] });
    }

    document.addEventListener('keydown', event => {
        const { key, target } = event;
        const activatesControl = (key === 'Enter' || key === ' ') && target instanceof Element
            && target.matches('button, a[href], [role="button"], summary, input[readonly]');
        if (!event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey
            && (key === 'Tab' || key.startsWith('Arrow') || key === 'Home' || key === 'End' || activatesControl)) {
            if (key === 'Tab') root.setAttribute('data-tab-navigation', '');
            if (root.hasAttribute('data-pointer-focus')) {
                setPointerFocus(null);
                scheduleReveal();
            }
        }
        if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key) && regionList && target.parentElement === regionList) {
            updateRegionListLimit();
            scheduleReveal();
        }

        // 이미 배경을 잠그는 모달·시트에서는 앱의 포커스 제어를 사용한다.
        if (root.classList.contains('overlay-scroll-locked')) {
            if (key === 'Tab' && noticeContent?.closest('#notice-modal[aria-modal="true"]') && !noticeContent.inert) {
                // 브라우저가 포커스할 수 있는 스크롤 본문을 앱의 Tab 순서에도 포함한다.
                const scrollable = noticeContent.clientHeight > 0 && noticeContent.scrollHeight > noticeContent.clientHeight;
                if (scrollable || document.activeElement === noticeContent) noticeContent.tabIndex = 0;
                else noticeContent.removeAttribute('tabindex');
            }
            return;
        }
        const searchOpen = mobileSearch && !mobileSearch.hidden && !mobileSearch.inert;
        if (key === 'Escape' && searchOpen && mobileSearch.classList.contains('active')) {
            event.preventDefault();
            returnToMobileSearchButton = true;
            window.closeMobileSearch();
            return;
        }
        if (key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;

        const panel = searchOpen ? mobileSearch : window.AppOverlays?.getKeyboardPopup?.();
        if (!panel) return;
        if (panel.inert || (searchOpen && !panel.classList.contains('active'))) {
            event.preventDefault();
            return;
        }

        const controls = [...panel.querySelectorAll('button, input, select, textarea, a[href], summary, [tabindex]')]
            .filter(el => el.tabIndex >= 0 && !el.matches(':disabled')
                && !el.closest('[inert], [hidden], [aria-hidden="true"]')
                && el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
        const current = controls.indexOf(document.activeElement);
        if (current < 0 || current === (event.shiftKey ? 0 : controls.length - 1)) {
            event.preventDefault();
            (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
        }
    }, true);

    function viewportBounds(doc, surface) {
        const view = doc.defaultView;
        const viewport = view.visualViewport;
        const top = viewport?.offsetTop ?? 0;
        const left = viewport?.offsetLeft ?? 0;
        const bottom = top + (viewport?.height ?? view.innerHeight);
        const isAppContent = doc === document && !surface.closest('.ui-overlay, .mobile-search');
        const header = isAppContent && surface.closest('.app-main-shell') && !appHeader?.contains(surface)
            ? appHeader?.getBoundingClientRect() : null;
        const dock = isAppContent ? mobileDock?.getBoundingClientRect() : null;
        const aboveDock = dock?.height && !mobileDock.contains(surface)
            && !root.matches('.modal-open, .nav-hidden');
        return {
            top: header?.height ? Math.max(top, header.bottom) : top,
            left, right: left + (viewport?.width ?? view.innerWidth),
            bottom: aboveDock ? Math.min(bottom, dock.top) : bottom,
        };
    }

    function clientBounds(element, style) {
        const rect = element.getBoundingClientRect();
        const left = rect.left + element.clientLeft;
        const top = rect.top + element.clientTop;
        return {
            top: top + (parseFloat(style?.scrollPaddingTop) || 0),
            left: left + (parseFloat(style?.scrollPaddingLeft) || 0),
            right: left + element.clientWidth - (parseFloat(style?.scrollPaddingRight) || 0),
            bottom: top + element.clientHeight - (parseFloat(style?.scrollPaddingBottom) || 0),
        };
    }

    function revealOffset(start, end, min, max, margin) {
        const room = max - min;
        if (room <= 0) return 0;
        if (end - start > room) {
            if (start > min) return start - min;
            return Math.min(0, end - max);
        }
        const padding = Math.min(margin, (room - (end - start)) / 2);
        const before = start - (min + padding);
        return before < 0 ? before : Math.max(0, end - (max - padding));
    }

    function scrollToReveal(scroller, rect, bounds, horizontal, vertical, margin) {
        const left = horizontal ? revealOffset(rect.left, rect.right, bounds.left, bounds.right, margin) : 0;
        const top = vertical ? revealOffset(rect.top, rect.bottom, bounds.top, bounds.bottom, margin) : 0;
        if (Math.abs(left) >= 1 || Math.abs(top) >= 1) scroller.scrollBy({ left, top, behavior: 'instant' });
    }

    function revealInDocument(surface, getRect = () => surface.getBoundingClientRect()) {
        const doc = surface.ownerDocument;
        const view = doc.defaultView;
        const root = doc.documentElement;
        for (let element = surface; element && element !== root; element = element.parentElement) {
            const style = view.getComputedStyle(element);
            if (element !== surface && element !== doc.scrollingElement) {
                const horizontal = /^(auto|scroll)$/.test(style.overflowX) && element.scrollWidth > element.clientWidth;
                const vertical = /^(auto|scroll)$/.test(style.overflowY) && element.scrollHeight > element.clientHeight;
                if (horizontal || vertical) scrollToReveal(element, getRect(), clientBounds(element, style), horizontal, vertical, 3);
            }
            // 고정 창과 하단 내비게이션 안에서는 배경 페이지를 움직이지 않는다.
            if (style.position === 'fixed') return;
        }
        if (!root.classList.contains('overlay-scroll-locked')) {
            scrollToReveal(view, getRect(), viewportBounds(doc, surface), true, true, 4);
        }
    }

    function updateRegionListLimit() {
        if (!regionWrapper?.classList.contains('active')) return;
        const { bottom } = viewportBounds(document, regionList);
        const available = Math.max(0, bottom - regionList.getBoundingClientRect().top - 4);
        regionWrapper.style.setProperty('--focus-region-list-limit', available + 'px');
        scheduleReveal();
    }

    if (regionWrapper) {
        new MutationObserver(updateRegionListLimit).observe(regionWrapper, { attributes: true, attributeFilter: ['class'] });
    }

    function fitDisclosure(summary) {
        const panel = summary.parentElement;
        const { top, bottom } = viewportBounds(document, panel);
        const available = bottom - top - summary.getBoundingClientRect().height - 8;
        panel.setAttribute('data-focus-disclosure-fit', '');
        panel.style.setProperty('--focus-disclosure-body-limit', Math.max(0, available) + 'px');
    }

    function refreshDisclosureBody(panel) {
        const body = panel.querySelector('.ui-disclosure__body');
        if (!body) return;
        if (body.scrollHeight > body.clientHeight) body.tabIndex = 0;
        else if (document.activeElement !== body) body.removeAttribute('tabindex');
    }

    document.addEventListener('click', event => {
        const summary = event.target.closest('#app-page-home .ui-disclosure__summary:focus-visible');
        if (event.detail !== 0 || !summary || summary !== document.activeElement) return;
        const panel = summary.parentElement;
        const activation = ++disclosureActivation;
        // 앱이 펼침 애니메이션의 높이를 재기 전에 본문 높이를 맞춘다.
        fitDisclosure(summary);
        requestAnimationFrame(async () => {
            await Promise.allSettled((panel.getAnimations?.() ?? []).map(animation => animation.finished));
            if (activation === disclosureActivation && document.activeElement === summary && panel.open) scheduleReveal();
        });
    }, true);

    document.addEventListener('toggle', ({ target }) => {
        if (target.open || !target.hasAttribute('data-focus-disclosure-fit')) return;
        target.removeAttribute('data-focus-disclosure-fit');
        target.style.removeProperty('--focus-disclosure-body-limit');
        target.querySelector('.ui-disclosure__body').removeAttribute('tabindex');
    }, true);

    function focusSurface(target) {
        if (target.matches('.ui-segment__input, .theme-switch input')) return target.nextElementSibling || target;
        if (target.matches('.sheet-input-box > input')) return target.parentElement;
        if (target.matches('.mobile-search__input-wrap > input')) {
            return target.parentElement.querySelector('.mobile-search__surface') || target;
        }
        if (target.matches('.filter-option-item label > input[type="checkbox"]')) return target.parentElement;
        if (target.id === 'auto-location-trigger') return target.parentElement;
        if (target.matches('#app-page-manage .mobile-info-card > .card-row-top > .card-title-text')) {
            return target.closest('.mobile-info-card');
        }
        return target;
    }

    function revealPhotoCorner(target) {
        if (!target.matches('.photo-region-handle')) return false;
        const frame = target.closest('.is-mobile-device .photo-search-sheet .photo-ui-edit-frame');
        if (!frame) return false;

        const corner = target.getBoundingClientRect();
        const bounds = frame.getBoundingClientRect();
        const radius = parseFloat(getComputedStyle(frame).getPropertyValue('--photo-corner-focus-radius'));
        if (!Number.isFinite(radius)) return false;

        const inset = radius + 4;
        const vertexX = target.matches('.corner-0, .corner-3') ? corner.right : corner.left;
        const vertexY = target.matches('.corner-0, .corner-1') ? corner.bottom : corner.top;
        const left = Math.max(inset, Math.min(vertexX - bounds.left, bounds.width - inset));
        const top = Math.max(inset, Math.min(vertexY - bounds.top, bounds.height - inset));
        frame.style.setProperty('--photo-corner-focus-x', `${left}px`);
        frame.style.setProperty('--photo-corner-focus-y', `${top}px`);
        frame.setAttribute('data-photo-corner-focus', '');

        // 삼각형 대신 프레임에서 그린 포커스 선의 영역을 스크롤한다.
        revealInDocument(target, () => {
            const bounds = frame.getBoundingClientRect();
            const x = bounds.left + left;
            const y = bounds.top + top;
            return { left: x - radius, right: x + radius, top: y - radius, bottom: y + radius };
        });
        return true;
    }

    function revealFocusedElement(target = document.activeElement, frame) {
        const doc = target?.ownerDocument;
        if (!doc || target !== doc.activeElement || !target.matches(':focus-visible')
            || doc.documentElement.hasAttribute('data-pointer-focus')
            || target.matches('body, iframe') || target.closest('[hidden], [inert], [aria-hidden="true"]')) return;

        if (revealPhotoCorner(target)) return;

        let surface = focusSurface(target);
        const panel = target.closest('#app-page-home .ui-disclosure[open]:not(.ui-disclosure--closing)');
        if (panel && target.matches('.ui-disclosure__summary')) {
            fitDisclosure(target);
            refreshDisclosureBody(panel);
            surface = panel;
        }
        if (!surface.getClientRects().length) return;
        revealInDocument(surface);
        if (frame) {
            // 팔레트에서 실제 조작 요소의 좌표를 바깥 문서의 스크롤 좌표계로 옮긴다.
            revealInDocument(frame, () => {
                const outer = clientBounds(frame);
                const inner = surface.getBoundingClientRect();
                return { top: outer.top + inner.top, bottom: outer.top + inner.bottom,
                    left: outer.left + inner.left, right: outer.left + inner.right };
            });
        }
    }

    function scheduleReveal() {
        if (revealFrame) return;
        revealFrame = requestAnimationFrame(() => {
            revealFrame = 0;
            const active = document.activeElement;
            if (active?.matches(paletteFrameSelector)) {
                revealFocusedElement(active.contentDocument?.activeElement, active);
            } else {
                revealFocusedElement(active);
            }
        });
    }

    function syncFocusViewport() {
        updateRegionListLimit();
        for (const panel of document.querySelectorAll('#app-page-home [data-focus-disclosure-fit][open]')) {
            fitDisclosure(panel.querySelector('.ui-disclosure__summary'));
            refreshDisclosureBody(panel);
        }
        scheduleReveal();
        // 팝업 높이와 화면 전환이 끝나면 이동한 내부 스크롤 경계를 다시 사용한다.
        clearTimeout(resizeSettle);
        resizeSettle = setTimeout(scheduleReveal, 260);
    }

    window.addEventListener('resize', syncFocusViewport);
    window.visualViewport?.addEventListener('resize', syncFocusViewport);

    document.addEventListener('focusin', ({ target }) => {
        if (noticeList && matchMedia('(min-width: 769px)').matches
            && !root.classList.contains('is-mobile-device')) {
            const panel = noticeList.closest('#notice-modal');
            // 두 단에서 목록에 초점이 있으면 좁은 창의 목록 보기로 이어진다.
            if (noticeList.contains(target) && target.matches(':focus-visible')) {
                if (!panel.dataset.documentMode) {
                    panel.dataset.documentMode = 'list';
                    noticeListFollowsFocus = true;
                }
            } else if (noticeListFollowsFocus) {
                delete panel.dataset.documentMode;
                noticeListFollowsFocus = false;
            }
        }
        if (!target.matches(':focus-visible')) return;
        if (target.parentElement === regionList) updateRegionListLimit();
        scheduleReveal();
    });

    const paletteFrames = document.querySelectorAll(paletteFrameSelector);
    if (paletteFrames.length) {
        const resize = new ResizeObserver(scheduleReveal);
        for (const frame of paletteFrames) {
            const connect = () => {
                const specimen = frame.contentDocument;
                if (specimen?.documentElement) {
                    const mode = root.getAttribute('data-pointer-focus');
                    if (mode) specimen.documentElement.setAttribute('data-pointer-focus', mode);
                    else specimen.documentElement.removeAttribute('data-pointer-focus');
                    specimen.addEventListener('focusin', scheduleReveal);
                }
                scheduleReveal();
            };
            frame.addEventListener('load', connect);
            connect();
            // 팔레트가 내부 예제의 높이를 반영하는 시점에도 현재 요소를 다시 드러낸다.
            resize.observe(frame);
        }
    }
})();
