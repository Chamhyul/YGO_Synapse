/* 단일 카드의 보유 요약·상세. 저장 데이터는 변경하지 않고 화면별 펼침 상태만 보관합니다. */
(function (root) {
    'use strict';
    const cardQty = globalThis.YgoI18n?.quantity ?? (value => 'x' + value);
    const msg = globalThis.YgoI18n?.text ?? String.raw;

    const views = new WeakMap();
    let serial = 0;
    const duration = 200;
    const locationKey = value => String(value ?? '').trim() ? String(value) : '';
    const locationLabel = value => (globalThis.AppBackend?.demoLabel?.(value) ?? value) || msg`위치 미지정`;

    function groupRows(rows, identifyRow) {
        const cards = new Map();
        for (const row of rows) {
            const identity = identifyRow?.(row);
            const number = String(identity?.number ?? row[1] ?? '');
            const key = identity?.printingKey ?? number;
            const rarity = String(row[2] ?? '').trim();
            const quantity = parseInt(row[3], 10) || 0;
            const location = locationKey(row[4]);
            const illustration = String(identity?.illustration || row[5] || '기본').trim() || '기본';
            const artworkKey = identity?.artworkKey ?? illustration;
            if (!cards.has(key)) cards.set(key, {
                key, number, name: String(row[0] || ''), cid: String(row[6] || ''), total: 0, locations: new Set(), illustrations: new Map(),
            });
            const card = cards.get(key);
            if (!card.cid && row[6]) card.cid = String(row[6]);
            card.total += quantity;
            card.locations.add(location);
            if (!card.illustrations.has(artworkKey)) {
                card.illustrations.set(artworkKey, { rows: [], illustration, itemId: identity?.itemId, locations: new Map() });
            }
            card.illustrations.get(artworkKey).rows.push(row);
            const { locations } = card.illustrations.get(artworkKey);
            if (!locations.has(location)) locations.set(location, { location, total: 0, quantities: new Map() });
            const item = locations.get(location);
            item.total += quantity;
            item.quantities.set(rarity, (item.quantities.get(rarity) || 0) + quantity);
        }
        return [...cards.values()].map(card => ({
            ...card,
            locations: [...card.locations],
            illustrations: [...card.illustrations.values()].sort(({ illustration: a }, { illustration: b }) => {
                if (a === b) return 0;
                if (a === '기본') return -1;
                if (b === '기본') return 1;
                return a.localeCompare(b, undefined, { numeric: true });
            }).map(group => ({ ...group, locations: [...group.locations.values()] })),
        }));
    }

    function element(document, tag, className, text) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text !== undefined) el.textContent = String(text);
        return el;
    }

    // 위치 하나로 한정한 수록판들을 카드별로 묶는다. 같은 그림도 수록번호별로 따로 집계한다.
    function groupByCard(printings) {
        const cards = new Map();
        for (const printing of printings) {
            if (!cards.has((printing.cid || printing.name))) cards.set((printing.cid || printing.name), {
                key: (printing.cid || printing.name), cid: (printing.cid || printing.name), name: printing.name,
                number: printing.name, total: 0, printings: []
            });
            const card = cards.get((printing.cid || printing.name));
            card.total += printing.total;
            card.printings.push(printing);
        }
        return [...cards.values()];
    }

    function bindStockChip(button, open) {
        button.type = 'button';
        button.setAttribute('aria-haspopup', 'dialog');
        button.setAttribute('aria-controls', 'stock-popup');
        button.setAttribute('aria-expanded', 'false');
        button.addEventListener('click', open);
    }

    function createPrintingContent(document, card, options) {
        const list = element(document, 'ul', 'owned-card__details');
        list.setAttribute('aria-label', card.name + ' · ' + msg`수록번호별 보유 상세`);
        for (const printing of card.printings) {
            const section = element(document, 'li', 'stock-printing');
            const heading = element(document, 'h4', 'color-text-000', printing.number);
            heading.append(element(document, 'small', 'color-text-001', msg`일러스트 ${printing.illustrations.length}종`),
                element(document, 'span', 'color-text-001', cardQty(printing.total)));
            const chips = element(document, 'div', 'ui-chip-list');
            section.append(heading, chips);
            list.append(section);
            const rarities = new Map();
            for (const group of printing.illustrations) {
                for (const location of group.locations) {
                    for (const [rarity, quantity] of location.quantities) {
                        if (!rarities.has(rarity)) rarities.set(rarity, new Map());
                        const counts = rarities.get(rarity);
                        counts.set(group, (counts.get(group) || 0) + quantity);
                    }
                }
            }
            for (const rarity of [...rarities.keys()].sort(options.compareRarity || ((a,b) => a.localeCompare(b)))) {
                const counts = rarities.get(rarity);
                const total = [...counts.values()].reduce((a,b) => a + b, 0);
                const label = options.describeRarity?.(rarity)?.label || rarity || msg`레어도 미지정`;
                const button = element(document, 'button', 'ui-chip ui-chip--compact color-tint-theme shape-capsule', label + ' • ' + cardQty(total));
                bindStockChip(button, () => options.openStock(button, printing, rarity, counts));
                chips.append(button);
            }
        }
        return list;
    }

    function createDetailContent(document, card, options) {
        const list = element(document, 'ul', 'owned-card__details');
        list.setAttribute('aria-label', msg`${card.number || msg`번호 미지정`} 일러스트별 보유 상세`);
        const images = [];
        for (const [index, group] of card.illustrations.entries()) {
            const surfaceClass = index % 2 === 0 ? 'color-searchDetailArea-odd' : 'color-searchDetailArea-even';
            const item = element(document, 'li', `owned-card__illustration-group ${surfaceClass}`);
            const artwork = element(document, 'div', 'owned-card__artwork color-surface-000 shape-rounded002');
            const image = element(document, 'img', 'owned-card__image');
            image.alt = `${card.name || card.number || msg`카드`} · ${group.illustration === '기본' ? msg`기본 일러스트` : msg`일러스트 ${group.illustration}`}`;
            image.width = 72;
            image.height = 72;
            image.decoding = 'async';
            image.hidden = true;
            const status = element(document, 'span', 'owned-card__image-status color-text-002', msg`이미지 불러오는 중`);
            artwork.append(image, status);
            const locations = element(document, 'ul', 'owned-card__detail-locations');
            locations.setAttribute('aria-label', msg`보관 위치별 레어도·수량`);
            for (const location of group.locations) {
                const locationRow = element(document, 'li', 'owned-card__location-row');
                const locationChip = element(document, 'span', 'owned-card__location-chip ui-chip ui-chip--compact color-card-even shape-capsule', locationLabel(location.location));
                const rarities = element(document, 'ul', 'owned-card__rarities ui-chip-list');
                const keys = [...location.quantities.keys()].sort(options.compareRarity || ((a, b) => a.localeCompare(b)));
                for (const key of keys) {
                    const quantity = location.quantities.get(key);
                    const label = options.describeRarity?.(key, card)?.label || key || msg`레어도 미지정`;
                    const rarityItem = element(document, 'li');
                    const rows = options.openOwnedStock && group.rows.filter(row =>
                        locationKey(row[4]) === location.location && String(row[2] ?? '').trim() === key);
                    const actionable = quantity > 0 && rows?.length && rows.every(row =>
                        row[7] && row[10] && row[10] === rows[0][10]);
                    const chip = element(document, actionable ? 'button' : 'span', 'owned-card__rarity-chip ui-chip ui-chip--compact color-tint-theme shape-capsule', label + ' • ' + cardQty(quantity));
                    chip.dataset.rarity = key;
                    chip.dataset.quantity = String(quantity);
                    if (actionable) {
                        chip.setAttribute('aria-label', [card.number, group.illustration === '기본' ? msg`기본` : group.illustration, locationLabel(location.location), chip.textContent].join(' · '));
                        bindStockChip(chip, () => options.openOwnedStock(chip, card, key, rows, quantity));
                    }
                    rarityItem.appendChild(chip);
                    rarities.appendChild(rarityItem);
                }
                locationRow.append(locationChip, rarities);
                locations.appendChild(locationRow);
            }
            item.append(artwork, locations);
            list.appendChild(item);
            images.push({ image, status, artwork, illustration: group.illustration, itemId: group.itemId });
        }
        return { list, images };
    }

    function loadDetailImages(view, entry) {
        if (entry.imagesStarted) return;
        entry.imagesStarted = true;
        const version = entry.imageVersion;
        const load = view.options.loadIllustration;
        const card = entry.card;
        for (const slot of entry.images) {
            let chip;
            const current = () => !view.disposed && version === entry.imageVersion
                && view.entries.get(entry.key) === entry && entry.detail.contains(slot.image);
            const missing = () => {
                if (!current()) return;
                slot.image.hidden = true;
                chip?.remove();
                slot.status.hidden = false;
                slot.status.textContent = msg`이미지 없음`;
                slot.artwork.setAttribute('aria-busy', 'false');
            };
            slot.artwork.setAttribute('aria-busy', 'true');
            slot.image.addEventListener('error', missing);
            Promise.resolve().then(() => load?.(card, slot.illustration, slot.itemId)).then(result => {
                if (!current()) return;
                if (result?.status !== 'loaded' || !result.url) { missing(); return; }
                if (globalThis.ArtworkAccess) globalThis.ArtworkAccess.assign(slot.image, result.url);
                else slot.image.src = result.url;
                slot.image.hidden = false;
                if (result.overframe) {
                    chip = root.IllustrationImages.createOverframeChip(slot.artwork.ownerDocument);
                    slot.artwork.append(chip);
                }
                slot.status.hidden = true;
                slot.artwork.setAttribute('aria-busy', 'false');
            }).catch(missing);
        }
    }

    function updateConnections(view) {
        const entries = [...view.list.children].map(item => view.entries.get(item.dataset.entryKey));
        entries.forEach((entry, i) => {
            entry.item.classList.toggle('is-joined-before', i > 0 && !entry.open && !entries[i - 1].open);
            entry.item.classList.toggle('is-joined-after', i < entries.length - 1 && !entry.open && !entries[i + 1].open);
        });
    }

    const foldedPanel = { opacity: '0', transform: 'translateY(-4px)', clipPath: 'inset(0 0 100% 0)' };
    const visiblePanel = { opacity: '1', transform: 'translateY(0px)', clipPath: 'inset(0 0 0% 0)' };

    const fadedPanel = { ...visiblePanel, opacity: '0' };

    function syncPanels(entry) {
        for (const [panel, visible] of [[entry.locations, !entry.open], [entry.summary, entry.open], [entry.detail, entry.open]]) {
            panel.classList.toggle('is-leaving', false);
            panel.hidden = !visible;
            panel.inert = !visible;
            panel.setAttribute('aria-hidden', String(!visible));
        }
    }

    function cancelTransition(entry) {
        const animation = entry.heightAnimation;
        entry.heightAnimation = null;
        entry.heightObserver?.disconnect();
        entry.heightObserver = null;
        animation?.cancel();
        entry.panelAnimations.forEach(panelAnimation => panelAnimation.cancel());
        entry.panelAnimations = [];
        syncPanels(entry);
    }

    function panelFrame(view, panel, hiddenFrame) {
        if (panel.hidden) return hiddenFrame;
        const style = view.document.defaultView?.getComputedStyle?.(panel);
        return style ? {
            opacity: style.opacity,
            transform: style.transform === 'none' ? visiblePanel.transform : style.transform,
            clipPath: style.clipPath === 'none' ? visiblePanel.clipPath : style.clipPath,
        } : visiblePanel;
    }

    function ensureDetail(view, entry) {
        if (entry.detail.children.length) return;
        if (entry.card.printings) {
            entry.detail.appendChild(createPrintingContent(view.document, entry.card, view.options));
        } else {
            const content = createDetailContent(view.document, entry.card, view.options);
            entry.images = content.images;
            entry.detail.appendChild(content.list);
            loadDetailImages(view, entry);
        }
    }

    function setExpanded(view, entry, open) {
        // 표시를 교체하기 전의 높이(전환 중이면 현재 프레임)를 시작점으로 사용합니다.
        const fromHeight = entry.content.getBoundingClientRect().height;
        // 같은 행의 칩과 요약은 투명도만 교차하고 상세 행만 접는다.
        const panels = [entry.locations, entry.summary, entry.detail];
        const hiddenFrames = panels.map(panel => panel === entry.detail ? foldedPanel : fadedPanel);
        const frames = panels.map((panel, i) => panelFrame(view, panel, hiddenFrames[i]));
        cancelTransition(entry);
        entry.open = open;
        entry.button.setAttribute('aria-expanded', String(open));
        entry.button.setAttribute('aria-label', msg`${entry.number || msg`번호 미지정`} 보유 상세 ${open ? msg`닫기` : msg`자세히`}`);
        entry.label.textContent = open ? msg`닫기` : msg`자세히`;
        const detail = entry.detail;
        if (!open && detail.contains(view.document.activeElement)) entry.button.focus({ preventScroll: true });
        syncPanels(entry);
        entry.item.classList.toggle('is-expanded', open);
        if (open) ensureDetail(view, entry);
        updateConnections(view);
        const targetSize = entry.content.getBoundingClientRect();
        const toHeight = targetSize.height;
        if (view.options.animate !== false && typeof entry.content.animate === 'function'
            && !view.document.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            entry.panelAnimations = panels.map((panel, i) => {
                const leaving = panel.hidden;
                if (leaving) {
                    panel.classList.toggle('is-leaving', true);
                    panel.hidden = false;
                }
                return panel.animate([frames[i], leaving ? hiddenFrames[i] : visiblePanel],
                    { duration, easing: 'ease', fill: 'both' });
            });
            const animation = entry.content.animate([
                { height: `${fromHeight}px` }, { height: `${toHeight}px` },
            ], { duration, easing: 'ease' });
            entry.heightAnimation = animation;
            animation.onfinish = () => {
                if (entry.heightAnimation === animation) cancelTransition(entry);
            };
            const ResizeObserver = view.document.defaultView?.ResizeObserver;
            if (ResizeObserver) {
                entry.heightObserver = new ResizeObserver(() => {
                    if (entry.heightAnimation !== animation) return;
                    // 줄바꿈 기준이 바뀌면 이전 폭에서 측정한 목표 높이를 고정하지 않습니다.
                    if (Math.abs(entry.content.getBoundingClientRect().width - targetSize.width) > 0.5) {
                        cancelTransition(entry);
                    }
                });
                entry.heightObserver.observe(entry.content);
            }
        }
    }

    function createEntry(view, card) {
        const { document } = view;
        const item = element(document, 'li', 'owned-card ui-stack-card shadow-medium color-text-000 shape-rounded003');
        item.dataset.number = card.number;
        item.dataset.entryKey = card.key;
        const heading = element(document, 'div', 'owned-card__heading');
        const number = element(document, 'h3', 'owned-card__number', card.number || msg`번호 미지정`);
        const locations = element(document, 'ul', 'owned-card__locations ui-chip-list');
        locations.setAttribute('aria-label', card.printings ? msg`수록번호별 매수` : msg`보관 위치`);
        const content = element(document, 'div', 'owned-card__content');
        const quantity = element(document, 'span', 'owned-card__quantity');
        const button = element(document, 'button', 'owned-card__toggle ui-button ui-button--text color-text-002');
        button.type = 'button';
        const label = element(document, 'span', 'owned-card__toggle-label', msg`자세히`);
        const icon = element(document, 'i', 'owned-card__chevron material-icons', 'keyboard_arrow_down');
        icon.setAttribute('aria-hidden', 'true');
        button.append(label, icon);
        heading.append(number, quantity);
        item.append(heading, content);
        const detail = element(document, 'div', 'owned-card__detail');
        detail.id = `owned-detail-${view.id}-${++view.serial}`;
        button.setAttribute('aria-controls', detail.id);
        button.setAttribute('aria-expanded', 'false');
        button.setAttribute('aria-label', msg`${card.number || msg`번호 미지정`} 보유 상세 자세히`);
        const summary = element(document, 'span', 'owned-card__summary color-text-001');
        content.append(locations, summary, detail, button);
        const entry = { key: card.key, number: card.number, numberLabel: number, item, content, locations, summary, quantity, button, label, detail, open: false, heightAnimation: null, panelAnimations: [], imageVersion: 0, imagesStarted: false, images: [] };
        syncPanels(entry);
        button.addEventListener('click', () => setExpanded(view, entry, !entry.open));
        item.addEventListener('click', event => {
            // 버튼의 기본 동작은 그대로 두고 카드 표면의 클릭 영역만 확장합니다.
            if (event.defaultPrevented || event.button > 0 || button.contains(event.target) || detail.contains(event.target)) return;
            if (event.target?.closest?.('a[href], button, input, select, textarea, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"]')) return;
            const selection = document.getSelection?.();
            if (selection?.isCollapsed === false
                && (item.contains(selection.anchorNode) || item.contains(selection.focusNode))) return;
            setExpanded(view, entry, !entry.open);
        });
        return entry;
    }

    function disposeEntry(view, entry) {
        cancelTransition(entry);
        entry.imageVersion++;
        entry.item.remove();
    }

    // 나가는 화면의 최종 표시 상태는 유지하고 전환과 이미지의 지연 응답을 무효화합니다.
    function dispose(container) {
        const view = views.get(container);
        if (!view) return;
        view.disposed = true;
        view.entries.forEach(entry => {
            cancelTransition(entry);
            entry.imageVersion++;
        });
        views.delete(container);
    }

    function render(rows, container, options = {}) {
        if (!container) return;
        const document = container.ownerDocument;
        let view = views.get(container);
        const focusedButton = view && [...view.entries.values()].find(entry => entry.button === document.activeElement)?.button;
        const contextKey = options.contextKey ?? '';
        const sameContext = view?.contextKey === contextKey;
        if (!view || !sameContext || view.list.parentNode !== container) {
            if (view) view.entries.forEach(entry => disposeEntry(view, entry));
            const list = element(document, 'ul', 'owned-card-list');
            const empty = element(document, 'p', 'owned-card-empty color-text-002', msg`보유한 카드가 없습니다.`);
            container.replaceChildren(list, empty);
            view = { document, list, empty, contextKey, id: ++serial, serial: 0, entries: new Map(), options };
            views.set(container, view);
        }
        view.options = options;
        const groups = groupRows(rows, options.identifyRow);
        // 원본 행과 그룹 키는 그대로 두고 표시할 수록판 이름만 선택한다.
        if (options.cardLabel) {
            for (const group of groups) {
                const row = group.illustrations[0].rows[0];
                if (group.cid) group.name = options.cardLabel(row) || group.name;
            }
        }
        const cards = options.openStock ? groupByCard(groups) : groups;
        view.empty.textContent = msg`보유한 카드가 없습니다.`;
        const keys = new Set(cards.map(card => card.key));
        view.entries.forEach((entry, key) => {
            if (!keys.has(key)) { disposeEntry(view, entry); view.entries.delete(key); }
        });
        cards.forEach((card, i) => {
            let entry = view.entries.get(card.key);
            if (!entry) { entry = createEntry(view, card); view.entries.set(card.key, entry); }
            cancelTransition(entry);
            if (entry.number !== card.number) {
                entry.number = card.number;
                entry.item.dataset.number = card.number;
                entry.numberLabel.textContent = card.number || msg`번호 미지정`;
                entry.button.setAttribute('aria-label', msg`${card.number || msg`번호 미지정`} 보유 상세 ${entry.open ? msg`닫기` : msg`자세히`}`);
            }
            entry.label.textContent = entry.open ? msg`닫기` : msg`자세히`;
            entry.locations.setAttribute('aria-label', card.printings ? msg`수록번호별 매수` : msg`보관 위치`);
            entry.item.classList.toggle('color-surface-001', i % 2 === 0);
            entry.item.classList.toggle('color-surface-002', i % 2 === 1);
            entry.quantity.textContent = cardQty(card.total);
            entry.quantity.setAttribute('aria-label', msg`총 ${card.total}장`);
            const labels = card.printings ? card.printings.map(p => p.number + ' • ' + cardQty(p.total)) : card.locations;
            entry.locations.replaceChildren(...labels.map(location => {
                const li = element(document, 'li');
                li.appendChild(element(document, 'span', 'ui-chip ui-chip--compact color-tint-theme shape-capsule', locationLabel(location)));
                return li;
            }));
            entry.imageVersion++;
            entry.imagesStarted = false;
            entry.card = card;
            entry.detail.replaceChildren();
            entry.images = [];
            if (card.printings) {
                entry.summary.textContent = msg`수록번호 ${card.printings.length}종`;
            } else {
                const count = card.locations.filter(Boolean).length;
                entry.summary.textContent = msg`일러스트 ${card.illustrations.length}종 · ${count ? msg`보관 위치 ${count}곳` : msg`위치 미지정`}`;
            }
            if (entry.open) ensureDetail(view, entry);
            if (view.list.children[i] !== entry.item) view.list.insertBefore(entry.item, view.list.children[i] || null);
        });
        updateConnections(view);
        view.list.hidden = cards.length === 0;
        view.empty.hidden = cards.length !== 0;
        if (sameContext && focusedButton?.isConnected && document.activeElement !== focusedButton) {
            focusedButton.focus({ preventScroll: true });
        }
        return view;
    }

    const api = { groupRows, render, dispose };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.OwnedCards = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
