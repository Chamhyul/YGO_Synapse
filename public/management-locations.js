(function createLocations(preview) {
    'use strict';
    const cardQty = globalThis.YgoI18n?.quantity ?? (value => 'x' + value);
    const msg = globalThis.YgoI18n?.text ?? String.raw;

    const root = document.documentElement;
    const backendForView = () => preview?.backend ?? globalThis.AppBackend;
    const locationLabel = name => backendForView()?.demoLabel?.(name) ?? name;
    let renderedLocale;
    let locations = [], savingEditor = false, savingStock = false, lastOwner, revision;
    const successMessages = {
        get add() { return msg`보관 위치를 추가했습니다.`; },
        get rename() { return msg`보관 위치를 수정했습니다.`; },
        get move() { return msg`카드를 모두 이동했습니다.`; },
        get delete() { return msg`보관 위치를 삭제했습니다.`; },
    };
    const changeMessages = {
        get INVENTORY_REVISION_CHANGED() { return msg`보유 정보가 바뀌었습니다. 위치를 다시 확인해 주세요.`; },
        get INVENTORY_GENERATION_CHANGED() { return msg`보유 카드가 초기화되었습니다. 위치를 다시 확인해 주세요.`; },
        get LOCATION_NOT_FOUND() { return msg`보관 위치가 바뀌었습니다. 목록을 다시 확인해 주세요.`; },
    };
    const errorMessages = {
        get INVALID_LOCATION() { return msg`위치 이름을 확인해 주세요.`; },
        get LOCATION_NAME_EXISTS() { return msg`같은 이름의 보관 위치가 이미 있습니다.`; },
        get QUANTITY_LIMIT() { return msg`이동할 위치의 카드 수량이 저장 한도를 초과합니다.`; },
        get NOT_FOUND() { return msg`현재 연결된 서버에서 이 위치 관리 작업을 지원하지 않습니다.`; },
    };
    const element = id => document.getElementById(id);
    const add = element('add-location');
    const footer = element('manage-common-footer');
    const list = element('manage-location-list');
    const status = element('manage-location-status');
    const template = element('manage-location-card');
    const panel = list.closest('[data-session-panel]');
    const placeholders = panel.querySelector('.location-placeholder ul');

    // 실제 카드와 같은 아이콘·두 줄 배치를 사용하고 로딩 중에는 조작 요소를 만들지 않는다.
    if (!preview) for (let i = 0; i < 4; i++) {
        const card = template.content.firstElementChild.cloneNode(true);
        card.querySelector('.location-open').remove();
        card.querySelector('.manage-location-card__icon').replaceChildren();
        for (const field of card.querySelectorAll('.location-info > h3, .location-info > p')) {
            const bar = document.createElement('span');
            bar.className = 'session-placeholder-bar';
            field.replaceChildren(bar);
        }
        placeholders.append(card);
    }
    const dialog = element('manage-location-dialog');
    const form = element('manage-location-form');
    const name = element('manage-location-name');
    const kindOptions = element('kind-options');
    const editSheet = element('location-edit-sheet');
    const editBackdrop = element('location-edit-backdrop');
    const nameField = element('manage-location-name-field');
    const nameInputClasses = name.className;
    const nameBox = document.createElement('div');
    nameBox.className = 'custom-select-wrapper sheet-input-box border-basic shape-rounded002 color-text-000 no-arrow';
    const editFields = document.createElement('div');
    editFields.className = 'ui-overlay__body card-info-fields';
    const editActions = form.querySelector('.manage-location-dialog__actions');
    const sheetOptions = kindOptions.cloneNode(true);
    sheetOptions.removeAttribute('id');
    sheetOptions.inert = false;
    sheetOptions.classList.add('color-surface-000', 'shape-rounded002');
    const sheetKinds = [...sheetOptions.querySelectorAll('button')];
    const summary = kindOptions.parentElement;
    const stats = summary.querySelector('.location-stats');
    const kinds = [...kindOptions.querySelectorAll('button')];
    const movePreview = element('location-move-preview');
    const moveArrow = element('location-move-arrow');
    const description = element('manage-location-dialog-description');
    const errorText = element('manage-location-error');
    const cancel = element('cancel-location');
    const confirm = element('confirm-location');
    const actionLabels = { get add() { return msg`추가하기`; }, get edit() { return msg`수정`; }, get move() { return msg`일괄 이동`; }, get delete() { return msg`위치 삭제`; } };
    const submitLabels = { get add() { return msg`추가`; }, get edit() { return msg`완료`; }, get move() { return msg`이동`; }, get delete() { return msg`삭제`; } };
    const count = globalThis.YgoI18n?.number ?? String;
    const cardCount = globalThis.YgoI18n?.cardCount ?? (value => value + '장');
    const normalize = value => value.normalize('NFC').trim();
    function paintSymbol(icon, place) {
        icon.dataset.symbol = '채움';
        icon.toggleAttribute('data-rotated', Boolean(place.isDeck));
        icon.textContent = place.isDeck ? 'playing_cards' : 'package_2';
    }
    const stage = element('location-stage');
    const overview = element('location-overview');
    const detail = element('location-detail');
    const more = element('location-more');
    const back = element('location-back');
    let current = null;
    let listScroll = 0;
    let finishSlide;


    const stockPopup = element('stock-popup');
    element('stock-close').onclick = event => { if (!savingStock) closeStock(event.detail === 0); };
    const gallery = element('stock-artworks');
    const stockForm = element('stock-form');
    const artChoice = element('stock-art');
    const stockQty = element('stock-qty');
    const stockTarget = element('stock-destination');
    const stockConfirm = element('stock-confirm');
    const stockBackdrop = element('stock-backdrop');

    let stockAnchor = null;
    let stockSheet = false;
    stockBackdrop.onclick = () => { if (!savingStock) closeStock(); };
    stockQty.addEventListener('input', () => {
        if (stockQty.validity.rangeOverflow) stockQty.value = stockQty.max;
    });

    const mobileArt = element('stock-sheet-illust');
    const mobileTarget = element('stock-sheet-to');
    const mobileQty = element('stock-sheet-qty');
    const locationInput = element('location-search-input');
    const locationOverlay = element('location-input-overlay');
    let fieldTrigger;
    function dismissInput() {
        fieldTrigger = null;
        closeManagedSheet(locationOverlay);
    }
    function showValue(input, value) {
        const label = input.labels[0].textContent;
        input.value = value || label;
        input.nextElementSibling.textContent = input.value;
        input.setAttribute('aria-label', value ? `${label} ${value}` : label);
    }
    function bindField(input, open) {
        input.parentElement.onclick = open;
        if (input.type === 'button') return;
        input.onkeydown = event => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                open();
            }
        };
    }
    onInputValueAssigned(mobileQty, () => {
        mobileQty.nextElementSibling.textContent = mobileQty.value ? cardQty(mobileQty.value) : '';
    });
    bindField(mobileQty, () => openQtyOverlay(mobileQty.value));
    const targetList = element('location-target-list');
    const nameList = element('location-name-list');
    const editingName = () => fieldTrigger === name;

    const suggestedNames = new WeakMap();
    // 같은 유형과 접두어의 끝 두 번호가 연속일 때만 다음 이름을 제안한다.
    function nextNames(isDeck, source = locations) {
        // 인벤토리가 변경되면 새 위치 배열이 전달되므로 이전 추천도 함께 만료된다.
        const cached = suggestedNames.get(source);
        if (cached?.has(isDeck)) return cached.get(isDeck);
        const groups = new Map();
        const taken = new Set(source.map(place => normalize(place.name).toLowerCase()));
        for (const place of source) {
            if (Boolean(place.isDeck) !== isDeck) continue;
            const match = normalize(place.name).match(/^(.+?)([0-9]+)$/);
            if (!match || !match[1].trim() || /^\d+$/.test(match[1])) continue;
            const [, prefix, digits] = match;
            const n = Number(digits);
            if (!Number.isSafeInteger(n + 1)) continue;
            if (!groups.has(prefix)) groups.set(prefix, new Map());
            groups.get(prefix).set(n, digits);
        }
        const suggestions = [];
        for (const [prefix, numbers] of groups) {
            const last = Math.max(...numbers.keys());
            if (!numbers.has(last - 1)) continue;
            const width = numbers.get(last).length;
            const candidate = prefix + String(last + 1).padStart(width, '0');
            if (candidate.length > name.maxLength || taken.has(candidate.toLowerCase())) continue;
            taken.add(candidate.toLowerCase());
            suggestions.push({name: candidate, isDeck, suggested: true});
        }
        if (Object.isFrozen(source)) {
            suggestedNames.set(source, (cached || new Map()).set(isDeck, suggestions));
        }
        return suggestions;
    }

    function locationTypeTag(item) {
        const tag = document.createElement('span');
        tag.className = 'ui-tag search-tag shape-rounded001 ' + (item.suggested ? 'color-tint-neutral' : 'color-tint-theme');
        const kind = document.createElement('span');
        kind.textContent = item.isDeck ? msg`덱` : msg`보관함`;
        tag.append(kind);
        return tag;
    }

    function nameChoices() {
        return editor.action === 'move'
            ? locations.filter(place => place.id !== editor.location.id)
            : nextNames(editor.isDeck);
    }

    function chooseName(item) {
        name.value = item.name;
        if (editor.action === 'move') {
            editor.destination = item;
            renderMovePreview();
        }
        showError('');
        updateSubmit();
    }

    function renderTargets(showAll = false) {
        const editing = editingName();
        const list = editing ? nameList : targetList;
        list.replaceChildren();
        list.scrollTop = 0;
        element('location-clear-btn').hidden = !locationInput.value;
        const query = showAll ? '' : normalize(locationInput.value).toLowerCase();
        const items = editing
            ? nameChoices()
            : [...stockTarget.options].slice(1).map(option => ({name: option.text, id: option.value}));
        for (const item of items) {
            if (query && Hangul.search(item.name.toLowerCase(), query) === -1) continue;
            const row = document.createElement('li');
            row.className = 'ui-button color-type004 text-suggest';
            row.setAttribute('role', 'button');
            row.tabIndex = 0;
            if (editing) {
                const tag = locationTypeTag(item);
                const label = document.createElement('span');
                label.textContent = locationLabel(item.name);
                if (item.suggested) {
                    const hint = document.createElement('small');
                    hint.className = 'color-text-001';
                    hint.textContent = ' · ' + msg`새 이름 추천`;
                    label.append(hint);
                }
                row.append(tag, label);
            } else row.textContent = locationLabel(item.name);
            row.onclick = () => {
                if (editing && editor.action === 'move') {
                    chooseName(item);
                    dismissInput();
                    return;
                }
                if (editing) locationInput.value = item.name;
                else {
                    stockTarget.value = item.id;
                    showValue(mobileTarget, item.name);
                }
                closeSheetOverlay();
            };
            row.onkeydown = event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    row.click();
                }
            };
            list.append(row);
        }
        if (!list.children.length && (!editing || editor.action === 'move')) {
            const empty = document.createElement('li');
            empty.className = 'item-no-match color-text-001 no-result-item';
            empty.textContent = msg`일치하는 위치가 없습니다.`;
            list.append(empty);
        }
    }
    function closeSheetOverlay() {
        if (editingName() && editor.action !== 'move') {
            name.value = normalize(locationInput.value);
            name.dispatchEvent(new Event('input', {bubbles: true}));
        }
        dismissInput();
    };
    element('location-input-back').onclick = closeSheetOverlay;
    element('location-clear-btn').onclick = () => {
        locationInput.value = '';
        renderTargets();
        locationInput.focus();
    };
    locationInput.oninput = () => renderTargets();
    locationInput.onkeydown = event => {
        if (event.isComposing) return;
        const list = editingName() ? nameList : targetList;
        const selected = list.querySelector('.selected');
        if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
            const rows = [...list.querySelectorAll('.text-suggest')];
            if (!rows.length) return;
            event.preventDefault();
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            const index = selected ? rows.indexOf(selected) : direction === 1 ? -1 : 0;
            const next = rows[(index + direction + rows.length) % rows.length];
            selected?.classList.remove('selected');
            next.classList.add('selected');
            next.scrollIntoView({block:'nearest'});
        } else if (event.key === 'Enter') {
            event.preventDefault();
            if (selected) selected.click();
            else if (editingName() && editor.action !== 'move') closeSheetOverlay();
            else list.querySelector('.text-suggest')?.click();
        }
    };
    function openLocationInput(trigger) {
        const editing = trigger === name;
        const label = editing && editor.action !== 'move' ? msg`위치 이름 입력` : msg`이동 위치 입력`;
        locationInput.placeholder = label;
        locationInput.setAttribute('aria-label', label);
        locationOverlay.setAttribute('aria-label', label);
        locationInput.maxLength = editing ? name.maxLength : 80;
        locationInput.value = trigger === mobileTarget && !stockTarget.value ? '' : trigger.value;
        nameList.hidden = !editing;
        targetList.hidden = editing;
        fieldTrigger = trigger;
        openManagedSheet(locationOverlay, {trigger, initialFocus: locationInput, onDismiss: dismissInput});
        renderTargets(true);
        locationInput.select();
    }
    bindField(mobileTarget, () => openLocationInput(mobileTarget));
    nameBox.onclick = () => openLocationInput(name);
    name.addEventListener('keydown', event => {
        if (editor?.sheet && ['Enter', ' '].includes(event.key) && !event.isComposing) {
            event.preventDefault();
            openLocationInput(name);
        }
    });

    const nameOptions = element('name-options');
    const namesOpen = () => nameOptions.matches(':popover-open');
    function closeNames() {
        if (!namesOpen()) return;
        nameOptions.hidePopover();
        nameOptions.classList.remove('active');
        name.setAttribute('aria-expanded', 'false');
        name.removeAttribute('aria-activedescendant');
    }
    function positionNames() {
        if (!namesOpen()) return;
        nameOptions.style.width = name.getBoundingClientRect().width + 'px';
        positionDropdown(name, nameOptions);
    }
    function showNames() {
        if (!editor || editor.sheet || editor.mergeTarget || name.disabled) return;
        const selected = editor.action === 'move' ? editor.destination : editor.location;
        const query = name.value === selected?.name ? '' : normalize(name.value).toLowerCase();
        const matches = place => !query || Hangul.search(place.name.toLowerCase(), query) !== -1;
        const suggested = nameChoices().filter(matches);
        if (!suggested.length && editor.action !== 'move') return closeNames();
        name.removeAttribute('aria-activedescendant');
        nameOptions.replaceChildren();
        if (!suggested.length) {
            const empty = document.createElement('li');
            empty.className = 'custom-option color-text-001';
            empty.setAttribute('aria-disabled', 'true');
            empty.textContent = msg`일치하는 위치가 없습니다.`;
            nameOptions.append(empty);
        }
        for (const item of suggested) {
            const row = document.createElement('li');
            row.id = 'name-option-' + nameOptions.childElementCount;
            row.className = 'custom-option';
            row.setAttribute('role', 'option');
            const label = document.createElement('span');
            label.className = 'option-name';
            label.textContent = locationLabel(item.name);
            row.append(locationTypeTag(item), label);
            if (item.suggested) {
                const hint = document.createElement('small');
                hint.className = 'color-text-001';
                hint.textContent = msg`새 이름 추천`;
                row.append(hint);
            }
            row.setAttribute('aria-selected', 'false');
            row.onclick = () => {
                chooseName(item);
                closeNames();
                name.focus({preventScroll: true});
            };
            nameOptions.append(row);
        }
        if (!namesOpen()) nameOptions.showPopover();
        name.setAttribute('aria-expanded', 'true');
        positionNames();
        nameOptions.classList.add('active');
        nameOptions.scrollTop = 0;
    }
    nameOptions.onmousedown = event => event.preventDefault();
    name.addEventListener('blur', closeNames);
    name.addEventListener('click', () => {
        if (editor?.action === 'move' && !editor.sheet) {
            if (editor.destination) name.select();
            showNames();
        } else if (namesOpen()) closeNames();
        else showNames();
    });
    name.addEventListener('input', showNames);
    name.addEventListener('keydown', event => {
        if (event.isComposing || !editor || editor.sheet) return;
        const selected = namesOpen() ? nameOptions.querySelector('.selected') : null;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!namesOpen()) showNames();
            const rows = [...nameOptions.querySelectorAll('[aria-selected]')];
            if (!namesOpen() || !rows.length) return;
            const down = event.key === 'ArrowDown';
            const index = selected ? rows.indexOf(selected) : down ? -1 : 0;
            const next = rows[(index + (down ? 1 : -1) + rows.length) % rows.length];
            selected?.classList.remove('selected');
            selected?.setAttribute('aria-selected', 'false');
            next.classList.add('selected');
            next.setAttribute('aria-selected', 'true');
            name.setAttribute('aria-activedescendant', next.id);
            next.scrollIntoView({block: 'nearest'});
        } else if (namesOpen() && event.key === 'Escape') {
            event.preventDefault();
            closeNames();
        } else if (namesOpen() && event.key === 'Enter' && selected) {
            event.preventDefault();
            selected.click();
        }
    });
    if (!preview) window.addEventListener('resize', positionNames);
    if (!preview) window.addEventListener('scroll', positionNames, true);

    const desktopArt = element('stock-art-input');
    const desktopTarget = element('stock-target-input');
    const stockOptions = element('stock-options');
    const artOptions = element('stock-art-options');
    let activeField = null;
    let artPositionAnimation;

    function setArtExpanded(open, animate) {
        const fromTop = getComputedStyle(stockPopup).top;
        artPositionAnimation?.cancel();
        artOptions.getAnimations().forEach(animation => animation.cancel());
        artOptions.inert = !open;
        artOptions.hidden = !open;
        AppOverlays.placePopup(stockPopup, stockAnchor, stockPlacement);
        if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const timing = {duration: 180, easing: 'ease-in-out'};
        if (fromTop !== stockPopup.style.top) {
            artPositionAnimation = stockPopup.animate([{top: fromTop}, {top: stockPopup.style.top}], timing);
        }
        artOptions.hidden = false;
        const gap = getComputedStyle(artOptions.parentElement).rowGap;
        const animation = artOptions.animate([
            {height: '0px', marginTop: '-' + gap, opacity: 0},
            {height: artOptions.offsetHeight + 'px', marginTop: '0px', opacity: 1}
        ], {...timing, direction: open ? 'normal' : 'reverse'});
        animation.onfinish = () => {
            artOptions.hidden = !open;
            if (stockAnchor && !stockSheet) AppOverlays.placePopup(stockPopup, stockAnchor, stockPlacement);
        };
    }

    function closeOptions(animate = false) {
        if (!activeField) return;
        activeField.setAttribute('aria-expanded', 'false');
        activeField.removeAttribute('aria-activedescendant');
        activeField.parentElement.classList.remove('active');
        if (activeField === desktopArt) setArtExpanded(false, animate);
        else {
            stockOptions.classList.remove('active');
            stockOptions.hidePopover();
        }
        activeField = null;
    }

    function positionOptions() {
        if (activeField !== desktopTarget) return;
        positionDropdown(activeField, stockOptions);
    }

    function positionDropdown(input, options) {
        const rect = input.getBoundingClientRect();
        const below = innerHeight - rect.bottom - 12;
        const above = rect.top - 12;
        const flip = below < Math.min(250, options.scrollHeight + 2) && above > below;
        Object.assign(options.style, {
            minWidth: rect.width + 'px', maxWidth: innerWidth - 12 + 'px',
            maxHeight: Math.min(250, flip ? above : below) + 'px',
            top: flip ? 'auto' : rect.bottom + 6 + 'px',
            bottom: flip ? innerHeight - rect.top + 6 + 'px' : 'auto'
        });
        options.style.left = Math.min(rect.left, innerWidth - options.offsetWidth - 6) + 'px';
    }

    function bindOptions(input, select) {
        const inline = input === desktopArt;
        const list = inline ? artOptions : stockOptions;
        function openOptions() {
            closeOptions();
            activeField = input;
            input.parentElement.classList.add('active');
            input.setAttribute('aria-expanded', 'true');
            list.setAttribute('aria-label', input.labels[0].textContent);
            list.replaceChildren();
            for (const option of select.options) {
                if (!option.value) continue;
                const row = document.createElement(inline ? 'div' : 'li');
                row.id = list.id + '-' + option.index;
                if (inline) {
                    row.className = 'illustration-picker-option ui-button shape-rounded003 ' +
                        (option.selected ? 'color-tint-theme' : 'color-type001');
                    const galleryItem = gallery.children[option.index];
                    const thumbnail = galleryItem.firstElementChild.cloneNode(true);
                    const image = thumbnail.querySelector('img');
                    if (image) image.onerror = () => image.replaceWith(msg`이미지 없음`);
                    row.append(thumbnail, galleryItem.lastElementChild.cloneNode(true));
                } else {
                    row.className = 'custom-option';
                    row.textContent = option.text;
                }
                row.setAttribute('role', 'option');
                row.setAttribute('aria-selected', String(option.selected));
                row.classList.toggle('is-current', option.selected);
                row.onmousedown = event => event.preventDefault();
                row.onclick = () => {
                    select.selectedIndex = option.index;
                    input.value = option.text;
                    select.dispatchEvent(new Event('change'));
                    closeOptions(true);
                    input.focus({preventScroll: true});
                };
                list.append(row);
            }
            if (inline) {
                setArtExpanded(true, true);
                list.querySelector('.is-current')?.scrollIntoView({block: 'nearest', inline: 'nearest'});
                return;
            }
            stockOptions.showPopover();
            positionOptions();
            stockOptions.classList.add('active');
            stockOptions.scrollTop = stockOptions.querySelector('.is-current')?.offsetTop || 0;
        }
        input.onclick = () => activeField === input ? closeOptions(true) : openOptions();
        input.onkeydown = event => {
            if (event.isComposing) return;
            if (event.key === 'Tab') return closeOptions();
            const horizontal = inline && ['ArrowLeft', 'ArrowRight'].includes(event.key);
            if (!horizontal && !['Enter', ' ', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            if (activeField !== input) {
                openOptions();
                if (event.key === 'Enter' || event.key === ' ') return;
            }
            const rows = [...list.children];
            const current = list.querySelector('.selected') || list.querySelector('.is-current');
            if (event.key === 'Enter' || event.key === ' ') return (current || rows[0])?.click();
            let index = rows.indexOf(current);
            if (event.key === 'Home') index = 0;
            else if (event.key === 'End') index = rows.length - 1;
            else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') index = (index + 1) % rows.length;
            else index = index <= 0 ? rows.length - 1 : index - 1;
            current?.classList.remove('selected');
            rows[index].classList.add('selected');
            input.setAttribute('aria-activedescendant', rows[index].id);
            rows[index].scrollIntoView({block: 'nearest', inline: 'nearest'});
        };
    }
    bindOptions(desktopArt, artChoice);
    bindOptions(desktopTarget, stockTarget);
    if (!preview) window.addEventListener('resize', positionOptions);
    if (!preview) window.addEventListener('scroll', positionOptions, true);
    function dismissOtherOptions(event) {
        if (activeField && event.target !== activeField && !stockOptions.contains(event.target)
            && !artOptions.contains(event.target)) closeOptions();
    }
    stockPopup.addEventListener('focusin', dismissOtherOptions);

    function showPanel(panel, backdrop, anchor, placement, initialFocus) {
        clearTimeout(panel.hideTimer);
        backdrop.hidden = true;
        const mobile = root.classList.contains('is-mobile-device');
        for (const cls of ['ui-overlay--sheet', 'shape-rounded-lg', 'shadow-mobile-sheet']) panel.classList.toggle(cls, mobile);
        for (const cls of ['ui-overlay--popup', 'shape-rounded003', 'shadow-large']) panel.classList.toggle(cls, !mobile);
        if (preview) {
            panel.hidden = false;
            panel.classList.add('onboarding-panel', 'active');
            return;
        }
        if (!mobile) {
            AppOverlays.openPopup(panel, anchor, placement);
            (initialFocus || panel).focus({preventScroll: true});
            return;
        }
        panel.style.removeProperty('left');
        panel.style.removeProperty('top');
        const onDismiss = panel === stockPopup ? () => { if (!savingStock) closeStock(); }
            : panel === editSheet ? () => { if (!savingEditor) closeEditor(); } : closeLocationActions;
        openManagedSheet(panel, {backdrop, trigger: anchor, onDismiss});
    }
    function hidePanel(panel, backdrop, onHidden) {
        if (preview) {
            panel.hidden = true;
            onHidden?.();
            return;
        }
        if (panel.classList.contains('ui-overlay--sheet')) closeManagedSheet(panel, {backdrop, onClose:onHidden});
        else AppOverlays.closePopup(panel, onHidden);
    }
    function closeStock(restoreFocus = false) {
        if (!stockAnchor) return;
        closeOptions();
        if (fieldTrigger) dismissInput();
        if (stockSheet && !preview) closeQtyOverlay();
        const anchor = stockAnchor;
        stockAnchor = null;
        hidePanel(stockPopup, stockBackdrop, () => {
            if (stockAnchor) return;
            stockForm.onsubmit = artChoice.onchange = null;
            mobileArt.parentElement.onclick = mobileArt.onkeydown = null;
            for (const id of ['stock-list', 'stock-move', 'stock-delete']) element(id).onclick = null;
            for (const node of [gallery, artChoice, stockTarget, stockOptions, artOptions, targetList]) node.replaceChildren();
        });
        anchor.setAttribute('aria-expanded', 'false');
        if (restoreFocus) anchor.focus({preventScroll: true});
        else if (document.activeElement === anchor) anchor.blur();
    }
    const stockPlacement = { fitBelow: true };
    if (!preview) document.addEventListener('pointerdown', event => {
        dismissOtherOptions(event);
        if (!savingStock && stockAnchor && !stockSheet && !stockPopup.contains(event.target) && !stockAnchor.contains(event.target)) closeStock();
    }, true);
    if (!preview) document.addEventListener('keydown', event => {
        if (stockAnchor && event.key === 'Escape' && !event.isComposing) {
            event.preventDefault();
            if (activeField) closeOptions(true);
            else if (fieldTrigger) dismissInput();
            else closeStock(true);
        }
    });
    if (!preview) document.addEventListener('focusin', event => {
        if (!savingStock && stockAnchor && !stockSheet && !stockPopup.contains(event.target) && event.target !== stockAnchor) closeStock();
    });
    function openOwnedStock(anchor, printing, rarity, rows, qty) {
        if (!UserStore.user || !requireInventoryReady()) return;
        const places = AppBackend.getInventoryLocations();
        const source = places.find(place => place.id === rows[0][10]);
        if (!source) return showToast(msg`보관 위치가 바뀌었습니다. 보유 정보를 다시 확인해 주세요.`, 'toast-warn');
        showStock(anchor, printing, rarity, [{rows, qty}], source, places, true);
    }

    function openStock(anchor, printing, rarity, counts) {
        const choices = [...counts].map(([group,qty], index) => ({
            art: group.illustration, qty, key: String(index), itemId: group.itemId,
            rows: group.rows.filter(row => String(row[2] ?? '').trim() === rarity)
        }));
        showStock(anchor, printing, rarity, choices, current, locations, false);
    }

    function showStock(anchor, printing, rarity, choices, source, places, fixedArtwork) {
        if (savingStock || savingEditor) return;
        if (anchor === stockAnchor) return closeStock(anchor.matches(':focus-visible'));
        closeStock();
        stockAnchor = anchor;
        anchor.setAttribute('aria-expanded', 'true');
        const owner = UserStore.user;
        stockSheet = root.classList.contains('is-mobile-device');
        stockPopup.classList.toggle('stock-fixed-art', fixedArtwork);
        element('stock-list').hidden = fixedArtwork;
        mobileArt.closest('.sheet-form-field').hidden = fixedArtwork;
        artChoice.parentElement.hidden = fixedArtwork;
        desktopArt.disabled = choices.length <= 1;
        desktopArt.parentElement.classList.toggle('single-option', desktopArt.disabled);
        // 데스크톱은 마지막 입력 행에, 모바일은 시트 하단에 같은 실행 버튼을 둔다.
        const stockFooter = element('stock-footer');
        (stockSheet ? stockPopup : stockForm.querySelector('.stock-desktop')).append(stockFooter);
        stockPopup.setAttribute('aria-label', fixedArtwork ? anchor.getAttribute('aria-label')
            : [printing.name, printing.number, rarity || msg`레어도 미지정`].join(' · '));
        gallery.replaceChildren();
        artChoice.replaceChildren();
        const artworkOptions = (fixedArtwork ? [] : choices).map(({art, qty, key, itemId}, index) => {
            const item = document.createElement('li');
            const info = backendForView().inventoryArtworkInfo(printing.cid, itemId) || {status:'error'};
            const label = IllustrationImages.editionLabel(info, art);
            IllustrationPicker.appendArtwork(item, label, qty, info);
            gallery.append(item);
            artChoice.add(new Option(label, key));
            return {index, val:art, editionLabel:label, qty, info};
        });
        const targets = places.filter(place => place.id !== source.id);
        stockTarget.replaceChildren(new Option(msg`위치 선택`, ''), ...targets.map(place => new Option(locationLabel(place.name), place.id)));
        const move = element('stock-move');
        const actions = new Map([[element('stock-list'), null], [move, 'move'], [element('stock-delete'), 'delete']]);
        move.disabled = !targets.length;
        mobileArt.parentElement.classList.toggle('single-option', choices.length === 1);
        mobileArt.parentElement.querySelector('i').hidden = choices.length === 1;
        mobileArt.disabled = choices.length === 1;
        bindField(mobileArt, () => {
            if (mobileArt.disabled) return;
            IllustrationPicker.open({
                anchor: mobileArt, mobile: true, cid: printing.cid,
                options: artworkOptions.map(option => ({...option, selected:option.index === artChoice.selectedIndex})),
                loadPreview: option => option.info,
                onSelect: option => {
                    artChoice.selectedIndex = option.index;
                    resetQty();
                }
            });
        });
        desktopTarget.value = '';
        showValue(mobileTarget, '');
        const resetQty = () => {
            const choice = choices[fixedArtwork ? 0 : artChoice.selectedIndex];
            if (!fixedArtwork) {
                desktopArt.value = artChoice.selectedOptions[0].text;
                showValue(mobileArt, desktopArt.value);
            }
            stockQty.max = choice.qty;
            stockQty.value = 1;
            mobileQty.max = stockQty.max;
            mobileQty.value = 1;
        };
        artChoice.onchange = resetQty;
        let mode;
        function switchAction(next) {
            if (savingStock || mode === next || (fixedArtwork && !next)) return;
            mode = next;
            closeOptions();
            artPositionAnimation?.cancel();
            artOptions.getAnimations().forEach(animation => animation.cancel());
            artOptions.hidden = true;
            // 작업 폼은 입력란이 잘리기 전에 칩 위쪽 공간도 사용한다.
            stockPlacement.fitBelow = !mode;
            stockPopup.style.removeProperty('--overlay-popup-available-height');
            gallery.hidden = Boolean(mode);
            stockForm.hidden = !mode;
            stockFooter.hidden = !mode;
            element('stock-body').scrollTop = 0;
            for (const [button, action] of actions) {
                button.classList.toggle('color-text-theme', mode === action);
                button.classList.toggle('color-text-001', mode !== action);
                button.setAttribute('aria-pressed', String(mode === action));
            }
            stockTarget.disabled = mode !== 'move';
            stockTarget.parentElement.hidden = stockTarget.disabled;
            mobileTarget.closest('.sheet-form-field').hidden = stockTarget.disabled;
            stockConfirm.querySelector('span').textContent = mode === 'move' ? msg`이동` : msg`제거`;
            stockConfirm.classList.toggle('color-theme', mode === 'move');
            stockConfirm.classList.toggle('color-danger', mode === 'delete');
            resetQty();
            if (!stockSheet && !stockPopup.hidden && !stockPopup.inert) AppOverlays.placePopup(stockPopup, anchor, stockPlacement);
        }
        for (const [button, action] of actions) button.onclick = () => switchAction(action);
        if (!preview) stockForm.onsubmit = async event => {
            event.preventDefault();
            const key = fixedArtwork ? 0 : artChoice.value;
            const qty = stockSheet ? mobileQty.valueAsNumber : stockQty.valueAsNumber;
            const choice = choices[key];
            if (!mode || savingStock || !Number.isSafeInteger(qty) || qty < 1 || qty > choice.qty
                || owner !== UserStore.user || !requireInventoryReady()) return;
            const moving = mode === 'move';
            const target = moving ? targets.find(place => place.id === stockTarget.value) : null;
            if (moving && !target) {
                if (stockSheet) mobileTarget.click();
                else { desktopTarget.focus(); desktopTarget.click(); }
                return;
            }
            const requests = [];
            let remaining = qty;
            for (const row of choice.rows) {
                const part = Math.min(remaining, row[3]);
                requests.push({itemId:row[7],qty:part,
                    ...(moving ? {targetLoc:target.name,targetLocationId:target.id} : {}),
                    selection:{locationId:source.id,...(row[9] ? {variantId:row[9]} : {itemId:row[7]})}});
                remaining -= part;
                if (!remaining) break;
            }
            if (remaining) return;
            const action = moving ? 'moveCards' : 'discardCards';
            if (managementSaves.has(action)) return;
            savingStock = stockForm.inert = stockConfirm.disabled = true;
            try {
                const data = await runManagementSave(action, () => AppBackend.request(action, {},
                    moving ? {moves:requests} : {discards:requests}));
                if (!data || owner !== UserStore.user) return;
                closeStock(false);
                applyUserData(data, {includeSettings:false});
                syncCounter++;
                if (data.operationResults?.length === requests.length && data.operationResults.every(r => r.status === 'success'))
                    showToast(moving ? msg`카드를 이동했습니다.` : msg`카드를 제거했습니다.`, '');
                else showToast(msg`처리되지 않은 카드가 있습니다. 보유 수량을 다시 확인해 주세요.`, 'toast-warn');
            } catch {
                if (owner === UserStore.user) showToast(msg`처리 결과를 확인하지 못했습니다. 보유 정보를 다시 확인해 주세요.`, 'toast-warn');
            } finally { savingStock = stockForm.inert = stockConfirm.disabled = false; }
        };
        const initialMode = fixedArtwork ? (move.disabled ? 'delete' : 'move') : null;
        switchAction(initialMode);
        showPanel(stockPopup, stockBackdrop, anchor, stockPlacement, initialMode ? stockPopup : element('stock-list'));
        gallery.scrollLeft = 0;
    }

    function selectKind(isDeck, buttons = kinds) {
        for (const button of buttons) {
            const selected = (button.dataset.kind === 'deck') === isDeck;
            button.setAttribute('aria-pressed', String(selected));
            button.classList.toggle('color-text-000', selected);
            button.classList.toggle('color-text-002', !selected);
            button.querySelector('i').classList.toggle('color-text-theme', selected);
        }
    }
    for (const button of [...kinds, ...sheetKinds]) {
        paintSymbol(button.querySelector('i'), {isDeck: button.dataset.kind === 'deck'});
        button.onclick = () => {
            if (savingEditor || !editor?.buttons.includes(button) || editor.mergeTarget) return;
            editor.isDeck = button.dataset.kind === 'deck';
            selectKind(editor.isDeck, editor.buttons);
            updateSubmit();
        };
        button.onkeydown = event => {
            if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
            event.preventDefault();
            const next = editor.buttons[event.key === 'ArrowLeft' ? 0 : 1];
            next.focus({preventScroll:true});
            next.click();
        };
    }
    const cardType = row => row[6] || row[0];
    const kindLabel = place => place.isDeck ? msg`덱` : msg`보관함`;

    // 상세와 같은 CID 기준으로 합산한다. CID가 없는 기록은 카드명으로 구분한다.
    function moveTotals(rows, source, target) {
        const combined = new Set();
        const incoming = new Set();
        for (const row of rows) {
            if (row[10] === target.id) combined.add(cardType(row));
            else if (row[10] === source.id) incoming.add(cardType(row));
        }
        const before = combined.size;
        for (const key of incoming) combined.add(key);
        return { types: combined.size, addedTypes: combined.size - before, amount: target.amount + source.amount };
    }

    function renderMovePreview() {
        const {location, destination} = editor;
        element('move-from-kind').textContent = kindLabel(location);
        const changesKind = destination && Boolean(location.isDeck) !== Boolean(destination.isDeck);
        const targetKind = element('move-to-kind');
        movePreview.querySelector('.location-move-arrow').hidden = !changesKind;
        targetKind.hidden = !changesKind;
        targetKind.textContent = changesKind ? kindLabel(destination) : '';
        const types = element('move-types');
        const amount = element('move-amount');
        if (!destination) {
            types.textContent = amount.textContent = '–';
            return;
        }
        const result = moveTotals(backendForView().getLocationRows(), location, destination);
        function total(field, value, delta) {
            const increase = document.createElement('span');
            increase.className = 'color-text-theme';
            increase.textContent = '(+' + count(delta) + ')';
            field.replaceChildren(count(value), increase);
        }
        total(types, result.types, result.addedTypes);
        total(amount, result.amount, location.amount);
    }

    function renderDetail(place) {
        element('detail-title').textContent = locationLabel(place.name);
        const backend = backendForView();
        const rows = backend.getLocationRows().filter(row => row[10] === place.id);
        element('detail-kind').textContent = kindLabel(place);
        if (!editor?.inlineCard) selectKind(Boolean(place.isDeck));
        element('detail-types').textContent = count(new Set(rows.map(cardType)).size);
        element('detail-count').textContent = count(place.amount);
        element('stock-empty').hidden = Boolean(place.amount);
        const container = element('stock-rows');
        container.hidden = !rows.length;
        return OwnedCards.render(rows, container, {
            contextKey: place.id, compareRarity, cardLabel: backend.inventoryCardLabel,
            describeRarity: key => ({label:getLocalizedRarity(key)}),
            identifyRow: backend.identifyOwnedRow, animate: !preview,
            openStock
        });
    }

    function slide(entering, focusTarget) {
        const [from, to] = entering ? [overview, detail] : [detail, overview];
        const start = from.offsetHeight;
        const oldY = scrollY;
        to.hidden = false;
        const end = to.offsetHeight;
        const stageTop = stage.getBoundingClientRect().top + oldY;
        const targetY = entering ? Math.min(oldY, stageTop) : listScroll;
        const finish = () => {
            finishSlide = null;
            from.hidden = true;
            from.inert = false;
            stage.classList.remove('sliding');
            stage.style.height = '';
            window.scrollTo(0, targetY);
            focusTarget.focus({ preventScroll: true });
        };
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) return finish();
        const distance = (stage.clientWidth + 24) * (entering ? 1 : -1);
        const options = { duration: 300, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'both' };
        from.inert = true;
        stage.style.height = (targetY ? Math.max(start, Math.min(end, targetY + innerHeight)) : start) + 'px';
        stage.classList.add('sliding');
        window.scrollTo(0, targetY);
        const offset = scrollY - oldY;
        const animations = [
            stage.animate({ height: [stage.style.height, end + 'px'] }, options),
            from.animate({ transform: [`translate(0,${offset}px)`, `translate(${-distance}px,${offset}px)`] }, options),
            to.animate({ transform: [`translateX(${distance}px)`, 'translateX(0)'] }, options)
        ];
        finishSlide = () => {
            animations[0].onfinish = null;
            animations.forEach(animation => animation.cancel());
            finish();
        };
        animations[0].onfinish = finishSlide;
    }


    function close() {
        finishSlide?.();
        closeLocationActions();
        closeStock(false);
        closeEditor(false);
        current = null;
        overview.hidden = false;
        detail.hidden = true;
        OwnedCards.dispose(element('stock-rows'));
    }
    // URL에는 이름이나 보유 정보 대신 위치 ID만 남긴다.
    const detailHash = place => '#location/' + encodeURIComponent(place.id);
    function syncRoute(animate) {
        const hash = window.location.hash;
        const next = locations.find(place => detailHash(place) === hash);
        if (!next && hash.startsWith('#location/')) history.replaceState(null, '', globalThis.PageRoutes?.href('#location') ?? '#location');
        footer.hidden = Boolean(next);
        if (next?.id === current?.id) return;
        finishSlide?.();
        closeLocationActions();
        closeStock(false);
        closeEditor(false);
        const previous = current;
        current = next || null;
        if (current) {
            if (!previous) listScroll = scrollY;
            renderDetail(current);
        }
        if (animate && Boolean(previous) !== Boolean(current)) {
            const trigger = [...list.children].find(item => item.dataset.locationId === String(previous?.id));
            slide(Boolean(current), current ? back : trigger?.querySelector('.location-open') || add);
        } else {
            overview.hidden = Boolean(current);
            detail.hidden = !current;
        }
    }
    function handleRoute() {
        if (UIStore.mode !== 'location' || !/^#location(?:\/|$)/.test(globalThis.PageRoutes?.read() ?? window.location.hash)) return false;
        if (UserStore.user && UserStore.inventorySyncStatus === 'ready') {
            if (lastOwner === UserStore.user && revision != null && revision === AppBackend.inventoryState.revision) syncRoute(true);
            else render(true);
        }
        return true;
    }
    back.onclick = () => {
        if (!current || managementSaves.size) return;
        if (history.state?.fromLocationList) history.back();
        else {
            history.replaceState(null, '', globalThis.PageRoutes?.href('#location') ?? '#location');
            syncRoute(true);
        }
    };
    let editor;
    function restoreEditForm() {
        if (!editSheet.contains(form)) return;
        movePreview.hidden = true;
        if (editFields.contains(movePreview)) dialog.before(movePreview);
        nameBox.replaceWith(name);
        name.readOnly = false;
        name.removeAttribute('aria-haspopup');
        name.removeAttribute('role');
        name.className = nameInputClasses;
        nameField.className = 'manage-location-field';
        editFields.replaceWith(nameField, errorText);
        dialog.append(form);
    }
    function closeEditor(restoreFocus = true) {
        if (!editor) return;
        closeNames();
        for (const attr of ['role', 'aria-controls', 'aria-autocomplete', 'aria-expanded']) name.removeAttribute(attr);
        if (editingName()) dismissInput();
        const { action, location, inlineCard, sheet } = editor;
        editor = null;
        if (action === 'delete') {
            more.setAttribute('aria-expanded', 'false');
            hidePanel(actions, actionsBackdrop, restoreActionMenu);
        } else if (sheet) {
            hidePanel(editSheet, editBackdrop, restoreEditForm);
        } else if (inlineCard) {
            dialog.append(form);
            more.hidden = false;
            if (action === 'move') {
                inlineCard.classList.remove('is-moving');
                moveArrow.hidden = true;
                movePreview.hidden = true;
                summary.hidden = false;
            } else {
                inlineCard.classList.remove('is-editing');
                summary.classList.remove('is-editing');
                selectKind(Boolean(location.isDeck));
                kindOptions.inert = true;
                stats.inert = false;
                kinds.forEach(button => button.disabled = false);
                add.disabled = false;
                list.querySelectorAll('.location-open').forEach(group => group.inert = false);
            }
        } else {
            dialog.close();
        }
        if (!restoreFocus) return;
        if (current) return more.focus({ preventScroll: true });
        const card = [...list.children].find(item => item.dataset.locationId === String(location?.id));
        (card?.querySelector('.location-open') || add).focus({ preventScroll: true });
    }
    function render(animate = false) {
        if (UIStore.mode !== 'location') return;
        const backend = globalThis.AppBackend;
        const user = UserStore.user;
        const syncStatus = UserStore.inventorySyncStatus;
        const ready = user && syncStatus === 'ready' && backend?.getInventoryLocations;
        const loading = document.body.classList.contains('session-restoring') ||
            Boolean(user && syncStatus !== 'ready' && syncStatus !== 'error');
        panel.setAttribute('aria-busy', String(loading));
        if (lastOwner !== user) { close(); lastOwner = user; revision = null; locations = []; list.replaceChildren(); }
        const nextLocations = ready ? backend.getInventoryLocations() : [];
        add.disabled = !ready;
        element('manage-location-login').hidden = Boolean(user || backend?.restoringSession);
        let message = '';
        if (syncStatus === 'error') message = msg`보유 정보를 불러오지 못했습니다. 동기화를 다시 시도해 주세요.`;
        else if (!ready) message = msg`현재 연결에서 보관 위치를 관리할 수 없습니다.`;
        else if (!nextLocations.length) message = msg`보관 위치가 없습니다. 위치를 추가해 주세요.`;

        if (status.textContent !== message) status.textContent = message;
        status.hidden = loading || !user || !message;

        if (!ready) footer.hidden = Boolean(user || loading);
        const nextRevision = ready ? backend.inventoryState.revision : null;
        if (renderedLocale === UIStore.currentRegion && revision === nextRevision && nextLocations.length === locations.length &&
            nextLocations.every((l,i) => l.id === locations[i].id && l.name === locations[i].name &&
                l.amount === locations[i].amount && l.isDeck === locations[i].isDeck)) {
            if (ready) syncRoute(animate);
            return;
        }
        if (editor?.action === 'move' && !savingEditor && revision !== nextRevision) {
            closeEditor(false);
            if (ready) showToast(changeMessages.INVENTORY_REVISION_CHANGED, 'toast-warn');
        }
        revision = nextRevision;
        renderedLocale = UIStore.currentRegion;
        locations = nextLocations;
        if (current) {
            const next = locations.find(l => l.id === current.id);
            if (!next) close();
            else { current = next; closeStock(false); renderDetail(next); }
        }
        renderList(backend);
        if (ready) syncRoute(animate);
    }

    function renderList(backend) {
        const existing = new Map([...list.children].map(card => [card.dataset.locationId, card]));
        locations.forEach((location, index) => {
            const id = String(location.id);
            const card = existing.get(id) || template.content.firstElementChild.cloneNode(true);
            existing.delete(id);
            if (card.dataset.locationId !== id) card.dataset.locationId = id;
            const kind = kindLabel(location);
            const label = card.querySelector('.location-kind');
            if (label.textContent !== kind) {
                paintSymbol(card.querySelector('.manage-location-card__icon i'), location);
                label.textContent = kind;
            }
            const heading = card.querySelector('h3');
            const name = backend.demoLabel?.(location.name) ?? location.name;
            if (heading.textContent !== name) heading.textContent = name;
            card.querySelector('.location-open').setAttribute('aria-label', msg`${name} 상세 보기`);
            const amount = card.querySelector('strong');
            const value = cardCount(location.amount);
            if (amount.textContent !== value) amount.textContent = value;
            if (list.children[index] !== card) list.insertBefore(card, list.children[index] || null);
        });
        for (const card of existing.values()) card.remove();
    }

    function showError(message) {
        errorText.textContent = message;
        errorText.hidden = !message;
    }

    function updateSubmit() {
        if (!editor) return;
        const { action, location } = editor;
        const label = normalize(name.value);
        const needsName = action === 'add' || action === 'edit';
        const unchanged = action === 'edit' && label === location.name && editor.isDeck === Boolean(location.isDeck);
        confirm.disabled = savingEditor || (needsName && !label) || unchanged || (action === 'move' && !editor.destination);
    }

    function setAction(button, label, icon) {
        button.setAttribute('aria-label', label);
        if (!icon) {
            button.textContent = label;
            return;
        }
        const glyph = document.createElement('i');
        glyph.className = 'material-icons';
        glyph.setAttribute('aria-hidden', 'true');
        glyph.textContent = icon;
        button.replaceChildren(glyph);
    }

    function showEditor(action, location = null) {
        if (savingEditor || savingStock || (!preview && !requireInventoryReady())) return;
        if (!preview && !UserStore.user) {
            toggleAuthModal(true);
            return;
        }
        const backend = backendForView();
        const { revision, generation } = backend.inventoryState;
        if (action !== 'add' && (typeof revision !== 'string' || typeof generation !== 'string')) {
            showToast(msg`보유 정보 동기화가 필요합니다.`, 'toast-warn');
            return;
        }

        restoreActionMenu();
        restoreEditForm();
        const edit = action === 'edit';
        const isMove = action === 'move';
        const sheet = action !== 'delete' && root.classList.contains('is-mobile-device');
        const inline = (edit || isMove) && !sheet;
        editor = { action, location, owner: UserStore.user, version: {revision,generation}, sheet, buttons: sheet ? sheetKinds : kinds };
        editor.isDeck = Boolean(location?.isDeck);
        const usesName = action === 'add' || edit || isMove;
        const isDelete = action === 'delete';
        element('manage-location-dialog-title').textContent = actionLabels[action];
        nameField.hidden = !usesName;
        name.disabled = !usesName;
        const fieldLabel = isMove ? msg`이동할 위치` : msg`위치 이름`;
        nameField.querySelector('label').textContent = fieldLabel;
        name.setAttribute('aria-label', fieldLabel);
        name.placeholder = isMove ? msg`이동할 위치 선택` : '';
        for (const options of [nameOptions, nameList]) options.setAttribute('aria-label', isMove ? msg`이동할 위치` : msg`위치 이름 추천`);
        name.classList.toggle('shape-capsule', inline);
        name.classList.toggle('shape-rounded002', !inline);
        name.autocomplete = 'off';
        if (usesName && !sheet) {
            name.setAttribute('role', 'combobox');
            name.setAttribute('aria-controls', nameOptions.id);
            name.setAttribute('aria-autocomplete', 'list');
            name.setAttribute('aria-expanded', 'false');
        }
        name.value = action === 'edit' ? location.name : '';
        if (isMove) {
            renderMovePreview();
            movePreview.hidden = false;
        }
        description.hidden = !isDelete;
        description.textContent = isDelete
            ? msg`‘${locationLabel(location.name)}’ 위치와 보유 기록(${cardCount(location.amount)})을 삭제합니다. 삭제한 기록은 복구할 수 없습니다.`
            : '';
        if (description.hidden) dialog.removeAttribute('aria-describedby');
        else dialog.setAttribute('aria-describedby', description.id);
        confirm.classList.toggle('color-danger', isDelete);
        confirm.classList.toggle('color-theme', !isDelete && !inline);
        confirm.classList.toggle('color-text-theme', inline);
        editActions.classList.toggle('ui-overlay__footer', !inline);
        confirm.classList.toggle('ui-control--disabled', usesName);
        confirm.classList.toggle('ui-button--text', inline);
        confirm.classList.toggle('manage-location-button', inline || sheet);
        cancel.classList.toggle('manage-location-button', inline);
        cancel.classList.toggle('shape-capsule', inline);
        setAction(confirm, sheet && isMove ? actionLabels.move : submitLabels[action], inline && 'check');
        setAction(cancel, msg`취소`, inline && 'close');
        showError('');
        updateSubmit();
        if (isDelete) {
            updateActionPanel(() => {
                element('location-actions-title').textContent = actionLabels.delete;
                if (actions.classList.contains('ui-overlay--popup')) actions.dataset.overlaySize = 'small';
                actions.setAttribute('aria-label', actionLabels.delete);
                actions.setAttribute('aria-describedby', description.id);
                actionMenu.hidden = true;
                actions.append(form);
            });
            element('location-actions-close').focus({preventScroll: true});
            return;
        }
        if (sheet) {
            editSheet.classList.toggle('is-moving', isMove);
            element('location-edit-title').textContent = edit ? msg`위치 수정` : actionLabels[action];
            element('location-edit-close').setAttribute('aria-label', isMove ? msg`일괄 이동 취소` : edit ? msg`수정 취소` : msg`추가 취소`);
            sheetOptions.hidden = false;
            sheetKinds.forEach(button => button.disabled = false);
            selectKind(editor.isDeck, sheetKinds);
            nameField.className = 'sheet-form-field';
            name.className = 'custom-input browser-default';
            name.readOnly = true;
            name.setAttribute('role', 'button');
            name.setAttribute('aria-haspopup', 'dialog');
            name.replaceWith(nameBox);
            nameBox.append(name);
            editFields.replaceChildren(nameField, isMove ? movePreview : sheetOptions, errorText);
            form.insertBefore(editFields, editActions);
            editSheet.append(form);
            showPanel(editSheet, editBackdrop, location ? more : add);
            return;
        }
        if (inline) {
            const card = detail.querySelector('.detail-header');
            more.hidden = true;
            editor.inlineCard = card;
            card.append(form);
            if (isMove) {
                card.classList.add('is-moving');
                moveArrow.hidden = false;
                summary.hidden = true;
                summary.after(movePreview);
                name.focus({preventScroll:true});
                return;
            }
            card.classList.add('is-editing');
            summary.classList.add('with-motion', 'is-editing');
            stats.inert = true;
            kindOptions.inert = false;
            add.disabled = true;
            list.querySelectorAll('.location-open').forEach(group => group.inert = true);
        } else {
            if (preview) dialog.open = true;
            else dialog.showModal();
        }
        (usesName ? name : cancel).focus({preventScroll: true});
        if (edit && !preview) name.select();
    }

    function updateRegistrationLocations(previousName, nextName) {
        const matches = input => input.value === previousName || normalize(input.value) === previousName;
        const autoInput = element('auto-location-input');
        if (autoInput && matches(autoInput)) {
            autoInput.value = nextName;
            if (!nextName) {
                delete autoInput.dataset.raw;
                handleAutoLocInput(autoInput);
            } else if (autoInput.dataset.raw !== undefined) {
                autoInput.dataset.raw = nextName;
            }
            const trigger = element('auto-location-trigger');
            if (trigger) updateMobileAutoLocationButton(autoInput, trigger);
        }

        const fields = document.querySelectorAll('#desktop-cards-list-general [data-field="loc"], #mobile-cards-list-general [data-field="loc"]');
        for (const input of fields) {
            if (!matches(input)) continue;
            input.value = nextName;
            if (!nextName) {
                delete input.dataset.raw;
                delete input.dataset.confirmed;
            } else if (input.dataset.raw !== undefined) {
                input.dataset.raw = nextName;
            }
            updateInputAutoWidth(input);
            updateMobileCardDisplay(input.closest('.mobile-info-card'));
        }
    }

    function confirmMerge(target) {
        editor.mergeTarget = target;
        editor.buttons.forEach(button => button.disabled = true);
        if (editor.sheet) {
            sheetOptions.hidden = true;
            confirm.textContent = msg`통합 확인`;
        }
        confirm.setAttribute('aria-label', msg`통합 확인`);
        nameField.hidden = true;
        showError(msg`${locationLabel(target.name)}에 통합됩니다.\n확인을 한 번 더 누르세요.`);
        confirm.focus();
    }

    async function submit(event) {
        event.preventDefault();
        if (!editor || savingEditor || confirm.disabled || !requireInventoryReady()) return;
        closeNames();
        const { action, location } = editor;
        if (action === 'add' || action === 'edit') {
            const label = normalize(name.value);
            const target = locations.find(item => item.id !== location?.id && item.name === label);
            if (target && action === 'add') {
                showError(msg`이미 사용 중인 보관 위치 이름입니다.`);
                return;
            }
            if (target && editor.mergeTarget?.id !== target.id) {
                confirmMerge(target);
                return;
            }
        }
        const active = editor;
        const {owner, version, mergeTarget, isDeck} = active;
        if (owner !== UserStore.user) return;
        const operation = mergeTarget ? 'merge' : action === 'edit' ? 'rename' : action;
        const newName = normalize(name.value);
        const data = operation === 'move'
            ? {version, locationId: location.id, destinationId: active.destination.id}
            : {version, locationId: location?.id, name: newName, isDeck, destinationId: mergeTarget?.id};
        const endpoint = operation + 'Location';
        if (managementSaves.has(endpoint)) return;
        savingEditor = cancel.disabled = true;
        if (active.inlineCard) kindOptions.inert = true;
        form.inert = true;
        updateSubmit();
        try {
            const inventory = await runManagementSave(endpoint, waited => {
                if (editor !== active) return null;
                // 앞선 카드 쓰기로 바뀐 리비전만 반영한다. 통합·삭제의 확인 범위는 넓히지 않는다.
                if (waited && operation === 'rename') {
                    const latest = AppBackend.inventoryState;
                    const place = AppBackend.getInventoryLocations().find(item => item.id === location.id);
                    if (latest.generation === version.generation && place?.name === location.name &&
                        Boolean(place.isDeck) === Boolean(location.isDeck)) data.version = {...version, revision:latest.revision};
                }
                return AppBackend.request(endpoint, {}, data);
            });
            if (!inventory || UserStore.user !== owner) return;
            if (operation === 'rename' || mergeTarget || action === 'delete')
                updateRegistrationLocations(location.name, action === 'delete' ? '' : newName);
            if (editor === active) {
                closeEditor(false);
                if (mergeTarget && current) {
                    current = mergeTarget;
                    history.replaceState(history.state, '', detailHash(current));
                }
            }
            applyUserData(inventory, {includeSettings:false});
            syncCounter++;
            if (UIStore.mode === 'location') {
                (current ? more : add).focus({preventScroll:true});
                showToast(mergeTarget ? msg`보관 위치를 통합했습니다.` : successMessages[operation], '');
            }
        } catch (error) {
            if (UserStore.user !== owner) return;
            if (error.inventory) applyUserData(error.inventory, {includeSettings:false});
            if (editor !== active) return;
            if (changeMessages[error.code]) {
                closeEditor();
                showToast(changeMessages[error.code], 'toast-warn');
            } else showError(errorMessages[error.code] || msg`처리 결과를 확인하지 못했습니다. 다시 시도해 주세요.`);
        } finally {
            savingEditor = cancel.disabled = form.inert = false;
            if (editor === active && active.inlineCard) kindOptions.inert = false;
            updateSubmit();
        }
    }

    add.addEventListener('click', () => showEditor('add'));
    const actions = element('location-actions');
    const actionMenu = actions.querySelector('.ui-overlay__body');
    function updateActionPanel(update) {
        if (preview || actions.classList.contains('ui-overlay--sheet')) return update();
        AppOverlays.updatePopup(actions, update);
        AppOverlays.placePopup(actions, more, {rightBoundary: more});
    }
    function restoreActionMenu() {
        if (!actions.contains(form)) return;
        dialog.append(form);
        actions.dataset.overlaySize = 'compact';
        actions.removeAttribute('aria-describedby');
        element('location-actions-title').textContent = locationLabel(current?.name) || '';
        actions.setAttribute('aria-label', element('location-actions-title').textContent + ' · ' + msg`위치 더보기`);
        actionMenu.hidden = false;
    }
    if (root.classList.contains('is-mobile-device')) {
        actionMenu.classList.add('location-action-tiles');
        for (const button of actionMenu.querySelectorAll('[data-location-action]')) {
            button.classList.remove('color-type004', 'ui-button--text', 'color-text-red');
            button.classList.add('color-type001');
            if (button.dataset.locationAction === 'move') button.classList.add('ui-control--disabled');
        }
    }
    list.addEventListener('click', event => {
        const trigger = event.target.closest('.location-open');
        if (!trigger || editor || managementSaves.size) return;
        const location = locations.find(item => String(item.id) === trigger.closest('li').dataset.locationId);
        if (!location) return;
        history.pushState({fromLocationList:true}, '', detailHash(location));
        globalThis.PageRoutes?.remember();
        syncRoute(true);
    });
    const actionsBackdrop = element('location-actions-backdrop');
    const actionsOpen = () => more.getAttribute('aria-expanded') === 'true';
    function closeLocationActions(restoreFocus = false) {
        if (!actionsOpen()) return;
        if (editor?.action === 'delete') {
            if (!savingEditor) closeEditor(restoreFocus);
            return;
        }
        more.setAttribute('aria-expanded', 'false');
        hidePanel(actions, actionsBackdrop);
        if (restoreFocus) more.focus({preventScroll: true});
    }
    more.addEventListener('click', () => {
        if (actionsOpen()) return closeLocationActions(true);
        if (!current || editor || savingStock) return;
        restoreActionMenu();
        closeStock();
        element('location-actions-title').textContent = locationLabel(current.name);
        actions.setAttribute('aria-label', locationLabel(current.name) + ' · ' + msg`위치 더보기`);
        actions.querySelector('[data-location-action="move"]').disabled = !current.amount || locations.length < 2;
        more.setAttribute('aria-expanded', 'true');
        showPanel(actions, actionsBackdrop, more, { rightBoundary: more });
    });
    function dismissOutsideActions(event) {
        if (actionsOpen() && actions.classList.contains('ui-overlay--popup')
            && !actions.contains(event.target) && !more.contains(event.target)) closeLocationActions();
    }
    if (!preview) document.addEventListener('pointerdown', dismissOutsideActions, true);
    if (!preview) document.addEventListener('focusin', dismissOutsideActions);
    element('location-actions-close').onclick = actionsBackdrop.onclick = () => closeLocationActions(true);
    if (!preview) document.addEventListener('keydown', event => {
        if (actionsOpen() && event.key === 'Escape' && !event.isComposing) {
            event.preventDefault();
            closeLocationActions(true);
        }
    });
    actions.addEventListener('click', event => {
        const action = event.target.closest('[data-location-action]')?.dataset.locationAction;
        if (!action || !actionsOpen()) return;
        if (action !== 'delete') closeLocationActions();
        showEditor(action, current);
    });
    if (!preview) document.addEventListener('keydown', event => {
        if (event.isComposing) return;
        if (!savingEditor && !event.defaultPrevented && event.key === 'Escape' && (editor?.sheet || editor?.inlineCard)) {
            event.preventDefault();
            if (editingName()) dismissInput();
            else closeEditor();
            return;
        }
    });
    element('location-edit-close').onclick = editBackdrop.onclick = () => { if (!savingEditor) closeEditor(); };
    cancel.addEventListener('click', () => { if (!savingEditor) closeEditor(); });
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        if (!savingEditor) closeEditor();
    });
    form.addEventListener('keydown', event => {
        if (event.key === 'Enter' && event.repeat) event.preventDefault();
    });
    if (!preview) form.addEventListener('submit', submit);
    form.addEventListener('input', () => {
        if (editor) editor.mergeTarget = null;
        if (editor?.action === 'move' && editor.destination) {
            editor.destination = null;
            renderMovePreview();
        }
        showError('');
        updateSubmit();
    });


    if (!preview) window.addEventListener('hashchange', () => {
        if (stockAnchor && !savingStock) closeStock();
    });
    function resetAccount() {
        close();
        lastOwner = null;
        revision = null;
        locations = [];
        list.replaceChildren();
        name.value = locationInput.value = desktopTarget.value = '';
        for (const id of ['detail-title', 'detail-kind', 'detail-types', 'detail-count', 'stock-rows']) {
            element(id).replaceChildren();
        }
        for (const node of [gallery, artChoice, stockTarget, stockOptions, artOptions, targetList]) node.replaceChildren();
    }
    // 안내는 복제된 요소에 별도 인스턴스를 연결한다. 주소·저장·전역 이벤트는 연결하지 않는다.
    if (preview) {
        locations = preview.backend.getInventoryLocations();
        const [binder, deck] = locations;
        stage.classList.remove('sliding');
        stage.style.height = '';
        panel.setAttribute('aria-busy','false');
        element('manage-location-login').hidden = status.hidden = true;
        add.hidden = add.disabled = false;
        list.replaceChildren();
        renderList(preview.backend);
        current = binder;
        const first = renderDetail(binder).entries.values().next().value;
        dialog.classList.add('onboarding-panel', 'onboarding-center');
        preview.undo.push(() => {
            close();
            dialog.before(movePreview);
        });
        return phase => {
            closeLocationActions();
            closeEditor(false);
            closeStock();
            overview.hidden = footer.hidden = Boolean(phase && phase !== 'create');
            detail.hidden = !overview.hidden;
            const stock = phase?.startsWith('stock-');
            if (first.open !== Boolean(stock || phase === 'printing')) first.button.click();
            if (stock) {
                element('stock-rows').querySelector('.stock-printing button').click();
                element(phase).click();
                if (phase === 'stock-move') {
                    stockTarget.value = deck.id;
                    desktopTarget.value = deck.name;
                    showValue(mobileTarget, deck.name);
                }
            }
            if (phase === 'menu' || phase === 'delete') more.click();
            const action = {create:'add', edit:'edit', merge:'edit', bulk:'move', delete:'delete'}[phase];
            if (!action) return;
            showEditor(action, action === 'add' ? null : binder);
            if (phase === 'create') chooseName({name:msg`새 바인더`});
            if (phase === 'bulk' || phase === 'merge') chooseName(deck);
            if (phase === 'merge') confirmMerge(deck);
            if (phase === 'delete') return actions;
            if (editor.sheet) return editSheet;
            if (editor.inlineCard) return [editor.inlineCard, phase === 'bulk' ? movePreview : summary];
            return dialog;
        };
    }
    globalThis.ManagementLocations = { render, close, nextNames, handleRoute, openOwnedStock, resetAccount,
        preview: options => createLocations(options) };
    render();
})();
