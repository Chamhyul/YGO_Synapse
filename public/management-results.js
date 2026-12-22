/* 카드 작업 결과의 집계·공통 표시. 실제 저장·설정·창 수명주기는 호출자가 담당한다. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.AppManagementResults = api;
})(typeof window === 'object' ? window : globalThis, function () {
    'use strict';
    const formatNumber = globalThis.YgoI18n?.number ?? String;
    const cardQty = globalThis.YgoI18n?.quantity ?? (value => 'x' + value);
    const msg = globalThis.YgoI18n?.text ?? String.raw;

    const reasons = {
        get empty_no() { return msg`카드 번호 미입력`; }, get invalid_no() { return msg`카드 번호 오류`; },
        get no_illustration() { return msg`일러스트 미선택`; }, get no_another() { return msg`일러스트 미선택`; },
        get no_rarity() { return msg`레어도 미선택`; }, get no_proc() { return msg`레어도 미선택`; },
        get no_loc() { return msg`보관 위치 미선택`; }, get no_target_loc() { return msg`이동 위치 미선택`; },
        get invalid_qty() { return msg`수량 오류`; }, get insufficient_qty() { return msg`보유 수량 부족`; },
        get no_inventory() { return msg`해당 보유 항목 없음`; }, get same_loc() { return msg`동일한 보관 위치`; },
        get loading() { return msg`번호 검색 중`; }, get server_error() { return msg`서버 처리 실패`; },
        get unconfirmed_result() { return msg`처리 결과 확인 필요`; }, get not_attempted() { return msg`이전 작업 확인 후 다시 시도`; }
    };
    const reasonText = reason => reasons[reason] || msg`처리 결과 확인 필요`;
    const pendingDetails = new WeakMap();
    const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

    // updatedItems는 최종 보유량이다. 작업량으로 계산하거나 성공을 추정하지 않는다.
    function reconcile(requests, response, errorMessage = '') {
        const supplied = response?.success && Array.isArray(response.operationResults)
            ? response.operationResults : [];
        const byIndex = new Map();
        const duplicate = new Set();
        for (const item of supplied) {
            if (byIndex.has(item.requestIndex)) duplicate.add(item.requestIndex);
            byIndex.set(item.requestIndex, item);
        }
        return requests.map((request, index) => {
            const result = byIndex.get(index);
            const requestedQty = Number(request.moveQty ?? request.qty);
            const hasProcessedQuantity = response?.success && !duplicate.has(index) && result
                && Number.isSafeInteger(result.qty) && result.qty > 0;
            const confirmed = hasProcessedQuantity && result.status === 'success' && result.qty === requestedQty;
            const partial = hasProcessedQuantity && result.status === 'partial' && result.qty < requestedQty
                && Object.hasOwn(reasons, result.failReason);
            const failReason = confirmed ? null : !response?.success ? (response ? 'server_error' : 'unconfirmed_result')
                : partial || (result?.status === 'fail' && Object.hasOwn(reasons, result.failReason))
                    ? result.failReason : 'unconfirmed_result';
            return { ...request, status: confirmed ? 'success' : partial ? 'partial' : 'fail',
                qty: confirmed ? result.qty : requestedQty, processedQty: confirmed || partial ? result.qty : 0,
                failReason, errorMessage: errorMessage || (!response?.success ? response?.message || '' : '') };
        });
    }

    function summarize(items) {
        const success = new Map(), failures = new Map();
        let successCount = 0, totalQty = 0, failCount = 0;
        for (const item of items) {
            if (item.status === 'success' || item.status === 'partial') {
                const qty = Number(item.processedQty ?? item.moveQty ?? item.qty);
                if (!Number.isSafeInteger(qty) || qty <= 0) throw new Error(msg`확인된 처리 수량이 필요합니다.`);
                const name = String(item.name ?? item.cardName ?? '');
                const key = item.cid ? `cid:${item.cid}` : `name:${name}`;
                if (!success.has(key)) success.set(key, { name, qty: 0 });
                success.get(key).qty += qty;
                totalQty += qty;
                successCount++;
            }
            if (item.status !== 'success') {
                const reason = reasonText(item.failReason);
                failures.set(reason, (failures.get(reason) || 0) + 1);
                failCount++;
            }
        }
        const all = [...success.values()];
        return { successCount, totalQty, failCount, cardCount: success.size,
            summary: all.slice(0, 5), restQty: all.slice(5).reduce((sum, item) => sum + item.qty, 0),
            failures: [...failures].map(([reason, count]) => ({ reason, count })) };
    }
    // 표시는 복사한 값으로 구성한다. 원본 입력과 저장 식별자는 변경하지 않는다.
    function presentSummary(items) {
        const totals = summarize(items);
        const summaryItem = (name, count, error = false) =>
            `<li class="color-surface-002 color-text-001 shape-rounded002"><span${error ? ' class="color-text-red"' : ''}>${escape(name)}</span><span class="${error ? 'color-text-red' : 'color-text-theme'}">${escape(count)}</span></li>`;
        const summaryHTML = totals.summary.map(item => summaryItem(item.name, cardQty(item.qty))).join('')
            + totals.failures.map(item => summaryItem(item.reason, msg`${formatNumber(item.count)}건`, true)).join('');
        return { ...totals, summaryHTML };
    }

    function presentDetails(items, operation, { formatIllustration, formatRarity = value => value } = {}) {
        return items.map((item, index) => {
            const fail = item.status !== 'success', reason = fail ? item.failReason : null;
            const cell = (column, value, error = false) => `<td data-column="${column}"${error ? ' class="color-text-red"' : ''}>${escape(value)}</td>`;
            const numberError = ['empty_no', 'invalid_no', 'loading'].includes(reason);
            const illustrationError = ['no_illustration', 'no_another'].includes(reason);
            const rarityError = ['no_rarity', 'no_proc'].includes(reason);
            const locationError = ['no_loc', 'no_target_loc'].includes(reason);
            const illustration = item.illustration ?? item.another;
            const qty = fail ? item.moveQty ?? item.qty : item.processedQty ?? item.moveQty ?? item.qty;
            const quantity = item.status === 'partial' ? msg`${formatNumber(qty)}장 중 ${formatNumber(item.processedQty)}장 처리`
                : Number.isFinite(Number(qty)) ? formatNumber(qty) : '-';
            const location = operation === 'move' ? `${item.currentLoc || msg`미선택`} → ${item.targetLoc || msg`미선택`}` : item.loc || '-';
            const illustrationText = illustrationError ? msg`미선택` : formatIllustration?.(illustration) || '-';
            return `<tr>${cell('sequence', item.no || index + 1)}${cell('name', item.name ?? item.cardName ?? '-')}`
                + cell('number', reason === 'empty_no' ? msg`미입력` : reason === 'loading' ? msg`검색 중` : item.cardNo || '-', numberError)
                + cell('illustration', illustrationText, illustrationError)
                + cell('rarity', rarityError ? msg`미선택` : formatRarity(item.rarity ?? item.proc) || '-', rarityError)
                + cell('location', operation !== 'move' && locationError ? msg`미선택` : location, locationError)
                + `<td data-column="quantity" class="${fail ? 'color-text-red' : 'color-text-theme'}">${escape(quantity)}${fail ? `<br>${escape(reasonText(reason))}` : ''}</td></tr>`;
        }).join('');
    }

    function present(items, operation, options) {
        return { ...presentSummary(items), detailHTML: presentDetails(items, operation, options) };
    }

    function render(modal, items, options = {}) {
        const operation = modal.dataset.resultOperation;
        const deferDetails = operation === 'import';
        const result = deferDetails ? presentSummary(items) : present(items, operation, options);
        const query = selector => modal.querySelector(selector);
        const label = { add: msg`등록`, move: msg`이동`, discard: msg`제거`, import: msg`가져오기` }[operation];
        const completed = { add: msg`카드 등록 완료!`, move: msg`카드 이동 완료!`,
            discard: msg`카드 제거 완료!`, import: msg`카드 가져오기 완료!` }[operation];
        const unconfirmed = items.some(item => item.failReason === 'unconfirmed_result');
        query('[data-result-title]').textContent = unconfirmed ? msg`결과 확인 필요`
            : result.failCount ? result.successCount ? msg`결과` : msg`실패!` : completed;
        const icon = query('[data-result-icon]');
        icon.className = 'material-icons ' + (unconfirmed || (result.failCount && result.successCount) ? 'color-text-001' : result.failCount ? 'color-text-red' : 'color-text-theme');
        icon.textContent = unconfirmed || (result.failCount && result.successCount) ? 'info' : result.failCount ? 'cancel' : 'check_circle';
        // 완료 제목과 중복되는 동사만 생략한다. 부분 성공은 제목에 작업명이 없다.
        const compact = !result.failCount && ['en', 'de', 'fr', 'it', 'es', 'pt'].includes(modal.ownerDocument?.documentElement.lang);
        const summary = compact ? msg`총 ${formatNumber(result.cardCount)}종 · ${formatNumber(result.totalQty)}장`
            : msg`총 ${formatNumber(result.cardCount)}종 · ${formatNumber(result.totalQty)}장 ${label}`;
        query('[data-result-status]').textContent = unconfirmed ? msg`처리 결과를 확인할 수 없습니다.`
            : !result.successCount ? msg`${formatNumber(result.failCount)}건을 처리하지 못했습니다.`
            : result.failCount ? summary + ' · ' + msg`${formatNumber(result.failCount)}건 실패` : summary;
        const notice = query('[data-result-notice]');
        const serverFailure = items.some(item => item.failReason === 'server_error');
        notice.hidden = !(unconfirmed || serverFailure || options.errorMessage);
        notice.className = serverFailure && !unconfirmed ? 'color-text-red' : 'color-text-001';
        notice.textContent = unconfirmed ? msg`처리 결과를 확인할 수 없습니다. 보유 현황을 확인한 뒤 다시 시도해주세요.`
            : serverFailure ? msg`서버 처리에 실패했습니다. 입력한 카드는 재시도할 수 있도록 유지합니다.` : options.errorMessage || '';
        query('.ui-result-list').innerHTML = result.summaryHTML;
        const rest = query('[data-result-rest]');
        rest.hidden = !result.restQty;
        rest.textContent = result.restQty ? msg`그 외 ${formatNumber(result.restQty)}장` : '';
        const detailBody = query('[data-result-detail] tbody');
        if (deferDetails) {
            detailBody.textContent = '';
            pendingDetails.set(modal, () => {
                detailBody.innerHTML = presentDetails(items, operation, options);
            });
        } else {
            detailBody.innerHTML = result.detailHTML;
        }
        query('[data-result-detail] table').dataset.hasFailures = String(result.failCount > 0);
        query('th[data-column="quantity"]').textContent = result.failCount ? msg`수량 • 실패 사유` : msg`수량`;
        modal.dataset.hasSuccess = String(result.successCount > 0);
        return result;
    }

    function setView(modal, view) {
        const detail = view === 'detail';
        if (detail && pendingDetails.has(modal)) {
            pendingDetails.get(modal)();
            pendingDetails.delete(modal);
        }
        modal.querySelector('[data-result-summary]').hidden = detail;
        modal.querySelector('[data-result-detail]').hidden = !detail;
        modal.querySelector('input[value="summary"]').checked = !detail;
        modal.querySelector('input[value="detail"]').checked = detail;
    }
    function clear(modal) {
        pendingDetails.delete(modal);
        for (const node of modal.querySelectorAll('.ui-result-list, [data-result-detail] tbody, [data-result-status], [data-result-rest], [data-result-notice]')) {
            node.replaceChildren();
        }
    }
    return { reconcile, summarize, reasonText, present, render, setView, clear };
});
