(function (root) {
    'use strict';
    const initials = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
    // 중성 인덱스. 두벌식에서 한 키를 더 눌러 완성할 수 있는 겹모음입니다.
    const medialExtensions = { 8: [9, 10, 11], 13: [14, 15, 16], 18: [19] };
    const accuracy = [100, 75, 60];
    const expandedPriorityRows = new WeakMap();
    const normalize = value => value.normalize('NFC').replace(/\s+/gu, '').toLowerCase();
    const isOpenSyllable = point => point >= 0xac00 && point <= 0xd7a3 && (point - 0xac00) % 28 === 0;
    const range = (start, end) => String.fromCodePoint(start) + '-' + String.fromCodePoint(end);
    const nodeHangul = typeof module === 'object' && module.exports
        ? require('./vendor/ui/1c892e8a26f8b37e51cd118e4cc61d864de6e4fc1f1df5d3386bdfe5277a0b7f.js') : null;
    const hasHangulVowel = /[ㅏ-ㅣ가-힣]/u;
    const decomposeHangul = value => hasHangulVowel.test(value)
        ? (nodeHangul || root.Hangul)?.disassemble(value).join('') ?? value : value;
    const jamoQueryFor = query => hasHangulVowel.test(query) ? decomposeHangul(query) : '';

    function variants(query) {
        const last = query.at(-1)?.codePointAt(0);
        if (!isOpenSyllable(last)) return [query];
        const medial = ((last - 0xac00) / 28) % 21;
        return [query, ...(medialExtensions[medial] || []).map(next =>
            query.slice(0, -1) + String.fromCodePoint(last + (next - medial) * 28))];
    }

    function pattern(query, continuations = [query]) {
        return [...query].map((char, index, chars) => {
            const initial = initials.indexOf(char), point = char.codePointAt(0);
            if (initial >= 0) {
                const start = 0xac00 + initial * 588;
                return '[' + range(start, start + 587) + ']';
            }
            if (index === chars.length - 1 && isOpenSyllable(point)) {
                return '[' + continuations.map(value => {
                    const start = value.at(-1).codePointAt(0);
                    return range(start, start + 27);
                }).join('') + ']';
            }
            return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }).join('');
    }

    // PostgreSQL의 C 정렬과 같은 유니코드 코드 포인트 순서를 사용합니다.
    function compareText(left, right) {
        for (let index = 0; index < Math.min(left.length, right.length);) {
            const a = left.codePointAt(index);
            const b = right.codePointAt(index);
            if (a !== b) return a - b;
            index += a > 0xffff ? 2 : 1;
        }
        return left.length - right.length;
    }

    function suggestionRanker(query, jamoForName = decomposeHangul) {
        const source = pattern(query, variants(query));
        const nameMatch = new RegExp(source, 'u');
        const namePrefix = new RegExp('^' + source, 'u');
        const nameExact = [...query].some(char => initials.includes(char))
            ? new RegExp('^' + source + '$', 'u') : null;
        const jamoQuery = jamoQueryFor(query);
        return (type, normalized) => {
            if (type === 'number') {
                if (normalized === query) return 0;
                if (normalized.startsWith(query)) return 1;
                return normalized.includes(query) ? 2 : Infinity;
            }
            if (nameExact ? nameExact.test(normalized) : normalized === query) return 0;
            if (namePrefix.test(normalized)) return 1;
            if (jamoQuery) {
                const jamo = jamoForName(normalized);
                if (jamo.startsWith(jamoQuery)) return 1;
                if (jamo.includes(jamoQuery)) return 2;
            }
            return nameMatch.test(normalized) ? 2 : Infinity;
        };
    }

    function rankSuggestions(input, candidates, limit = candidates.length, searchBoostFor) {
        if (!candidates.length || input.length > 100) return [];
        const query = normalize(input);
        if (!query) return candidates.slice(0, limit);
        const rank = suggestionRanker(query);

        return candidates.map(candidate => {
            const normalized = normalize(candidate.matchValue ?? candidate.value);
            const primaryRank = rank(candidate.type, normalized);
            const matchRank = candidate.matchValue === undefined ? primaryRank
                : Math.min(primaryRank, rank(candidate.type, normalize(candidate.value)));
            const boost = Math.max(0, Math.min((searchBoostFor?.(normalized) ?? candidate.searchBoost) || 0, 18));
            return { candidate, normalized, score: (accuracy[matchRank] ?? -Infinity) + boost };
        }).filter(item => item.score !== -Infinity).sort((left, right) => right.score - left.score
            || (right.candidate.releaseDate ?? 0) - (left.candidate.releaseDate ?? 0)
            || compareText(left.normalized, right.normalized)
            || compareText(left.candidate.value, right.candidate.value)
            || compareText(left.candidate.type, right.candidate.type)
            || Number(left.candidate.cid ?? 0) - Number(right.candidate.cid ?? 0))
            .slice(0, limit).map(item => item.candidate);
    }

    function applySearchCounts(input, field, limit, base, preferred) {
        const weighted = field === 'name' ? preferred.registeredNames
            : field === 'no' ? preferred.numbers : preferred.groupedNames.concat(preferred.numbers);
        if (!weighted.length) return base;
        // 후보 상한 밖에 있던 카드도 같은 일치 점수와 가점으로 비교합니다.
        const identity = candidate => JSON.stringify([candidate.type, candidate.value, candidate.cid]);
        const candidates = new Map(base.map(candidate => [identity(candidate), candidate]));
        for (const candidate of weighted) candidates.set(identity(candidate), candidate);
        return rankSuggestions(input, [...candidates.values()], limit);
    }

    function isPrioritySnapshot(snapshot, manifest) {
        const counts = manifest?.counts;
        return Boolean(counts && manifest.priority === 1 && snapshot?.version === 1
            && snapshot.hot === manifest.hot && snapshot.prefix === manifest.prefix && snapshot.queries
            && Object.keys(snapshot.queries).length === counts.hot + counts.prefix
            && Array.isArray(snapshot.rows) && Array.isArray(snapshot.lists) && Array.isArray(snapshot.groups));
    }

    function prioritySuggestions(snapshot, input, field, limit) {
        if (!snapshot || !Object.hasOwn(snapshot.queries, input)) return;
        const slot = field === 'name' ? 1 : field === 'no' ? 2 : 0;
        const list = snapshot.lists[snapshot.groups[snapshot.queries[input]][slot]];
        let expanded = expandedPriorityRows.get(snapshot);
        if (!expanded) {
            expanded = [];
            expandedPriorityRows.set(snapshot, expanded);
        }
        return list.slice(0, limit).map(id => {
            if (expanded[id]) return expanded[id];
            const [type, value, cid, releaseDate] = snapshot.rows[id];
            const candidate = { type: type === 0 ? 'name' : 'number', value,
                ...(cid ? { cid: String(cid) } : {}), ...(releaseDate ? { releaseDate } : {}) };
            expanded[id] = candidate;
            return candidate;
        });
    }

    const api = { initials, normalize, isOpenSyllable, variants, pattern, decomposeHangul, jamoQueryFor,
        compareText, suggestionRanker, rankSuggestions, applySearchCounts, isPrioritySnapshot, prioritySuggestions };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.YgoCardNameAutocomplete = api;
})(globalThis);
