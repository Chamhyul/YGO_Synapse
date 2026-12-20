// 추천 사전 생성, 브라우저 워커, 로컬 대체 조회에서 같은 색인과 후보 규칙을 사용합니다.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./card-name-autocomplete.js'));
    else root.YgoCardSuggestionIndexData = factory(root.YgoCardNameAutocomplete);
})(globalThis, function (matching) {
    const { initials, normalize, decomposeHangul, jamoQueryFor, compareText, suggestionRanker, rankSuggestions } = matching;
    const jamoLookupByIndex = new WeakMap();
    const initial = code => code >= 0xac00 && code <= 0xd7a3 ? initials[Math.floor((code - 0xac00) / 588)] : null;
    const projected = (text, type) => [...text].map(char => type === 'name' ? initial(char.codePointAt(0)) || char : char);

    function pairs(text, type) {
        const characters = projected(text, type);
        return [...new Set(characters.slice(1).map((char, index) => characters[index] + char))];
    }

    function jamoPairs(text) {
        return pairs(text).filter(pair => /[ㄱ-ㅣ]/u.test(pair));
    }

    function buildPostings(rows, keysFor) {
        const lists = Object.create(null);
        for (let i = 0; i < rows.length; i++) {
            for (const key of keysFor(rows[i][1])) (lists[key] ??= []).push(i);
        }
        return lists;
    }

    const buildPairPostings = (rows, type) => buildPostings(rows, text => pairs(text, type));

    function buildJamoPostings(rows) {
        return buildPostings(rows, text => {
            const jamo = decomposeHangul(text);
            const vowels = Array.from(new Set([...jamo].filter(char => /[ㅏ-ㅣ]/u.test(char))));
            return jamoPairs(jamo).concat(vowels);
        });
    }

    function jamoKeys(query) {
        const jamo = jamoQueryFor(query);
        return jamo.length === 1 ? [jamo] : jamoPairs(jamo);
    }

    function poolFor(keys, lists) {
        const key = selectKey(keys, key => lists[key]?.length);
        return key ? lists[key] : [];
    }

    function selectKey(keys, size) {
        let selected;
        let smallest = Infinity;
        for (const key of keys) {
            const length = size(key);
            if (!length) return;
            if (length < smallest) {
                selected = key;
                smallest = length;
            }
        }
        return selected;
    }

    // 두 후보 목록 모두 행 번호 순서여서 같은 카드를 한 번만 평가합니다.
    function* mergePostings(primary, jamo) {
        const primaryIds = primary[Symbol.iterator]();
        const jamoIds = jamo[Symbol.iterator]();
        let a = primaryIds.next(), b = jamoIds.next();
        while (!a.done && !b.done) {
            const id = Math.min(a.value, b.value);
            yield id;
            if (a.value === id) a = primaryIds.next();
            if (b.value === id) b = jamoIds.next();
        }
        if (!a.done) { yield a.value; yield* primaryIds; }
        if (!b.done) { yield b.value; yield* jamoIds; }
    }

    function* intersectPostings(smallest, nextSmallest) {
        const cursors = nextSmallest[Symbol.iterator]();
        let next = cursors.next();
        for (const id of smallest) {
            while (!next.done && next.value < id) next = cursors.next();
            if (next.done) return;
            if (next.value === id) yield id;
        }
    }

    function withJamoPostings(primary, query, readSize, readPosting) {
        const keys = jamoKeys(query).map(key => ({ key, size: readSize(key) }));
        if (!keys.length || keys.some(({ size }) => !size)) return primary;
        keys.sort((a, b) => a.size - b.size);
        const [smallest, nextSmallest] = keys;
        const jamo = readPosting(smallest.key);
        // 두 자소 쌍을 모두 가진 카드부터 확인하면 짧고 흔한 검색어의 자소 비교를 줄일 수 있습니다.
        const candidates = nextSmallest && smallest.size >= 128 && nextSmallest.size <= smallest.size * 4
            ? intersectPostings(jamo, readPosting(nextSmallest.key)) : jamo;
        return mergePostings(primary, candidates);
    }

    function makeCandidate(type, value, cid, date) {
        return { type, value, ...(cid ? { cid: String(cid) } : {}), ...(date ? { releaseDate: date } : {}) };
    }

    function jamoLookup(index) {
        if (!jamoLookupByIndex.has(index)) {
            const values = new Map();
            jamoLookupByIndex.set(index, name => {
                const cached = values.get(name);
                if (cached !== undefined) return cached;
                const jamo = decomposeHangul(name);
                values.set(name, jamo);
                return jamo;
            });
        }
        return jamoLookupByIndex.get(index);
    }

    function addRow(group, row, type, field, limit, hasReleaseDates) {
        const [value, , cid, releaseDate, dates] = row;
        const push = (id, date) => {
            if (group.length >= limit && (group.at(-1).releaseDate ?? 0) >= (date ?? 0)) return;
            const position = hasReleaseDates ? group.findIndex(candidate => (candidate.releaseDate ?? 0) < (date ?? 0)) : -1;
            const candidate = makeCandidate(type, value, id, date);
            if (position < 0) group.push(candidate);
            else group.splice(position, 0, candidate);
            if (group.length > limit) group.pop();
        };
        if (field === 'name' && Array.isArray(cid)) {
            cid.forEach((id, i) => push(id, dates?.[i]));
        } else {
            push(Array.isArray(cid) ? null : cid, releaseDate);
        }
    }

    const keyAt = (rows, id) => rows.keyAt ? rows.keyAt(id) : rows[id][1];
    const dateAt = (rows, id) => rows.dateAt ? rows.dateAt(id) : rows[id][3];

    // 포스팅의 행은 정규화 값, 표시 값 순입니다. 같은 매칭 단계에서만 발매일을 비교합니다.
    function topRows(rows, ids, type, field, rank, limit, hasReleaseDates) {
        const byRank = [[], [], []];
        for (const id of ids) {
            const group = byRank[rank(type, keyAt(rows, id))];
            if (!group || (group.length >= limit && (!hasReleaseDates
                || (group.at(-1).releaseDate ?? 0) >= (dateAt(rows, id) ?? 0)))) continue;
            addRow(group, rows.at(id), type, field, limit, hasReleaseDates);
            if (!hasReleaseDates && byRank[0].length === limit) break;
        }
        return byRank.flat().slice(0, limit);
    }

    function searchPools(query, field, limit, index, nameIds, numberIds) {
        const rank = suggestionRanker(query, jamoLookup(index));
        const names = field === 'no' ? [] : topRows(index.names, nameIds, 'name', field, rank, limit, index.hasReleaseDates);
        const numbers = field === 'name' ? [] : topRows(index.numbers, numberIds, 'number', field, rank, limit, index.hasReleaseDates);
        return field ? names.concat(numbers) : rankSuggestions(query, names.concat(numbers), limit);
    }

    function searchIndex(input, field, limit, index) {
        const query = normalize(input);
        if (!query) return [];
        const names = field === 'no' ? [] : withJamoPostings(poolFor(pairs(query, 'name'), index.namePairs), query,
            key => index.nameJamo[key]?.length, key => index.nameJamo[key]);
        const numbers = field === 'name' ? [] : poolFor(pairs(query, 'number'), index.numberPairs);
        return searchPools(query, field, limit, index, names, numbers);
    }

    function postingRow(table, key) {
        if (key.length > table.keyWidth) return -1;
        const first = ((key.charCodeAt(0) << 16) | key.charCodeAt(1)) >>> 0;
        const last = ((key.charCodeAt(2) << 16) | key.charCodeAt(3)) >>> 0;
        let low = 0;
        let high = table.keyCount - 1;
        while (low <= high) {
            const row = (low + high) >>> 1;
            const offset = row * table.keyWidth * 2;
            const difference = first - table.dictionary.getUint32(offset)
                || (table.keyWidth === 4 ? last - table.dictionary.getUint32(offset + 4) : 0);
            if (difference === 0) return row;
            if (difference < 0) high = row - 1;
            else low = row + 1;
        }
        return -1;
    }

    function postingSize(table, key) {
        if (table.keys) return table.keys[key]?.[2];
        const row = postingRow(table, key);
        if (row >= 0) return table.ranges.getUint32((table.keyCount + row) * 4, true);
    }

    function* decodePostings(index, key) {
        if (!key) return;
        let start, end;
        if (index.keys) {
            [start, end] = index.keys[key];
        } else {
            const row = postingRow(index, key);
            if (row < 0) return;
            start = index.ranges.getUint32(row * 4, true);
            end = row + 1 < index.keyCount ? index.ranges.getUint32((row + 1) * 4, true) : index.bytes.length;
        }
        let id = 0;
        let delta = 0, shift = 0;
        for (let i = start; i < end; i++) {
            const byte = index.bytes[i];
            delta += (byte & 127) << shift;
            if (byte & 128) {
                shift += 7;
            } else {
                id += delta;
                yield id;
                delta = 0;
                shift = 0;
            }
        }
    }

    function searchPackedIndex(input, field, limit, index) {
        const query = normalize(input);
        if (!query) return [];
        const read = (postings, keys) => decodePostings(postings, selectKey(keys, key => postingSize(postings, key)));
        const names = field === 'no' ? [] : withJamoPostings(read(index.namePostings, pairs(query, 'name')), query,
            key => postingSize(index.nameJamoPostings, key), key => decodePostings(index.nameJamoPostings, key));
        const numbers = field === 'name' ? [] : read(index.numberPostings, pairs(query, 'number'));
        return searchPools(query, field, limit, index, names, numbers);
    }

    function exactRows(rows, term) {
        let start = 0, end = rows.length;
        while (start < end) {
            const center = Math.floor((start + end) / 2);
            if (compareText(keyAt(rows, center), term) < 0) start = center + 1;
            else end = center;
        }
        const exact = [];
        for (let i = start; i < rows.length && keyAt(rows, i) === term; i++) exact.push(rows.at(i));
        return exact;
    }

    function prepareSearchCountCandidates(index, counts) {
        const groupedNames = [], registeredNames = [], numbers = [];
        const boosts = { name: new Map(), number: new Map() };
        const active = counts.map(([term, windows]) => [term, windows, exactRows(index.names, term), exactRows(index.numbers, term)])
            .filter(([, , names, printings]) => names.length || printings.length);
        function scale(window) {
            const values = active.map(([, windows]) => windows[window]).filter(value => value > 0).sort((a, b) => a - b);
            return Math.log1p(Math.max(10, values[Math.ceil(values.length * 0.95) - 1] ?? 0));
        }
        const weekScale = scale(0), earlierScale = scale(1);
        for (const [term, [week, earlier], names, printings] of active) {
            const searchBoost = 12 * Math.min(1, Math.log1p(week) / weekScale)
                + 6 * Math.min(1, Math.log1p(earlier) / earlierScale);
            if (names.length) boosts.name.set(term, searchBoost);
            if (printings.length) boosts.number.set(term, searchBoost);
            for (const [value, , cid, date, dates] of names) {
                const group = { ...makeCandidate('name', value, Array.isArray(cid) ? null : cid, date), searchBoost };
                groupedNames.push(group);
                if (Array.isArray(cid)) {
                    cid.forEach((id, i) => registeredNames.push({
                        ...makeCandidate('name', value, id, dates?.[i]), searchBoost,
                    }));
                } else registeredNames.push(group);
            }
            for (const [value, , cid, date] of printings) {
                numbers.push({ ...makeCandidate('number', value, cid, date), searchBoost });
            }
        }
        return { groupedNames, registeredNames, numbers, boosts };
    }

    function checkCounts(packed, counts) {
        if (!Array.isArray(packed?.names) || !Array.isArray(packed?.numbers)
            || packed.names.length !== counts.names || packed.numbers.length !== counts.numbers) {
            throw Error('카드 추천 색인 후보 수가 일치하지 않습니다.');
        }
    }

    function readRows(table, expectedCount, take, layout) {
        if (table?.count !== expectedCount) throw Error('카드 추천 색인 후보 수가 일치하지 않습니다.');
        const length = table.count;
        const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const compact = layout === 3;
        const prefixStride = compact ? (table.prefixStride ?? 0) : 0;
        if (prefixStride !== 0 && (!Number.isSafeInteger(prefixStride) || prefixStride < 2)) {
            throw Error('카드 추천 색인 문자열 묶음을 확인할 수 없습니다.');
        }
        const deriveKey = compact || layout === 2;
        const lengths = compact ? view(take(length * 2)) : null;
        const columns = view(take(length * (compact ? 8 : deriveKey ? 12 : 16)));
        const strings = take(table.stringLength);
        const stringView = compact ? null : view(strings);
        const variants = view(take(table.variantLength));
        const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
        const values = [], keys = [];
        let offsets;
        if (lengths) {
            offsets = new Uint32Array(length + 1);
            let offset = 0;
            for (let row = 0; row < length; row++) {
                offset += prefixStride ? lengths.getUint8(row * 2) : lengths.getUint16(row * 2, true);
                offsets[row + 1] = offset;
            }
            if (offset !== strings.length) throw Error('카드 추천 색인 문자열 길이가 일치하지 않습니다.');
        }
        function textAt(offset) {
            const end = offset + 4 + stringView.getUint32(offset, true);
            if (end > strings.length) throw Error('카드 추천 색인 문자열 길이가 일치하지 않습니다.');
            return decoder.decode(strings.subarray(offset + 4, end));
        }
        const numberAt = (row, column) => columns.getInt32((length * column + row) * 4, true);
        function compactValueAt(row) {
            const suffix = decoder.decode(strings.subarray(offsets[row], offsets[row + 1]));
            const prefix = prefixStride ? lengths.getUint8(row * 2 + 1) : 0;
            if (!prefix) return suffix;
            const distance = row % prefixStride;
            if (!distance) throw Error('카드 추천 색인 공통 앞부분을 확인할 수 없습니다.');
            return valueAt(row - distance).slice(0, prefix) + suffix;
        }
        const valueAt = compact ? row => values[row] ??= compactValueAt(row)
            : row => values[row] ??= textAt(numberAt(row, 0));
        function keyAt(row) {
            if (keys[row] !== undefined) return keys[row];
            if (deriveKey) return keys[row] = normalize(valueAt(row));
            const offset = numberAt(row, 1);
            return keys[row] = offset < 0 ? valueAt(row).toLowerCase() : textAt(offset);
        }
        const dateAt = row => numberAt(row, compact ? 1 : deriveKey ? 2 : 3);
        function at(row) {
            const cid = numberAt(row, compact ? 0 : deriveKey ? 1 : 2);
            const date = dateAt(row);
            const result = [valueAt(row), keyAt(row), cid || null];
            if (date) result.push(date);
            if (cid < 0) {
                const start = (-cid - 1) * 4;
                const count = variants.getUint32(start, true);
                // 길이 1은 단일 음수 CID다. 여러 이름 후보로 취급하면 통합 검색에서 ID가 빠진다.
                if (count === 1) {
                    result[2] = variants.getInt32(start + 4, true);
                    return result;
                }
                const ids = [], dates = [];
                for (let i = 0, offset = start + 4; i < count; i++, offset += 8) {
                    ids.push(variants.getInt32(offset, true));
                    dates.push(variants.getUint32(offset + 4, true));
                }
                result[2] = ids;
                if (date) result.push(dates);
            }
            return result;
        }
        return { length, keyAt, dateAt, at };
    }

    function unpackBinaryIndex(buffer, counts, columnIndex) {
        const bytes = ArrayBuffer.isView(buffer) ? buffer : new Uint8Array(buffer);
        const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const metadataEnd = 4 + header.getUint32(0, true);
        if (metadataEnd > bytes.length) throw Error('카드 추천 색인 메타데이터를 확인할 수 없습니다.');
        const packed = JSON.parse(new TextDecoder().decode(bytes.subarray(4, metadataEnd)));
        let start = metadataEnd;
        function take(length) {
            if (!Number.isSafeInteger(length) || length < 0 || length > bytes.length - start) {
                throw Error('카드 추천 색인 행 목록을 확인할 수 없습니다.');
            }
            const segment = bytes.subarray(start, start + length);
            start += length;
            return segment;
        }
        if (columnIndex) {
            packed.names = readRows(packed.names, counts.names, take, packed.rowLayout);
            packed.numbers = readRows(packed.numbers, counts.numbers, take, packed.rowLayout);
        } else {
            checkCounts(packed, counts);
        }
        for (const table of [packed.namePostings, packed.nameJamoPostings, packed.numberPostings]) {
            if (!table?.keys) {
                if (!Number.isInteger(table?.keyCount) || table.keyCount < 0 || ![2, 4].includes(table.keyWidth)) {
                    throw Error('카드 추천 색인 행 목록을 확인할 수 없습니다.');
                }
                const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                table.dictionary = view(take(table.keyCount * table.keyWidth * 2));
                table.ranges = view(take(table.keyCount * 8));
            }
            const segment = take(table.length);
            table.bytes = columnIndex ? segment : segment.slice();
        }
        if (start !== bytes.length) throw Error('카드 추천 색인 파일 길이가 일치하지 않습니다.');
        return packed;
    }

    return { buildPairPostings, buildJamoPostings, withJamoPostings, searchIndex, searchPools, searchPackedIndex,
        prepareSearchCountCandidates, unpackBinaryIndex, checkCounts };
});
