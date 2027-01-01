'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { brotliCompressSync, constants, gzipSync } = require('node:zlib');
const { assemble, disassemble } = require('../public/vendor/ui/1c892e8a26f8b37e51cd118e4cc61d864de6e4fc1f1df5d3386bdfe5277a0b7f.js');
const { parseCsv } = require('../public/data-transfer.js');
const matching = require('../public/card-name-autocomplete.js');
const { buildPairPostings, buildJamoPostings, withJamoPostings, searchIndex, searchPools } = require('../public/card-suggestion-index-data.js');

const limit = 10;
const validCid = value => /^-?[1-9]\d{0,9}$/.test(value) && Number(value) >= -2147483648 && Number(value) <= 2147483647;
const longHotQueries = ['kr', ...Array.from({ length: 10 }, (_, i) => 'kr' + i),
    ...Array.from({ length: 100 }, (_, i) => String(i).padStart(2, '0'))];

// CID별 한 글자만 저장한다. 음수와 멀리 떨어진 CID도 사용 중인 블록만 할당한다.
function readCardTypes(file) {
    if (!fs.existsSync(file)) return undefined;
    const [header, ...rows] = parseCsv(fs.readFileSync(file, 'utf8'));
    if (header?.join(',') !== 'cid,cardType') throw Error('card_types.csv 헤더 오류');
    const blocks = Object.create(null);
    for (const [cid, type, extra] of rows) {
        if (!validCid(cid) || !['Monster', 'Spell', 'Trap'].includes(type) || extra !== undefined) {
            throw Error('card_types.csv 카드 종류 오류');
        }
        const key = Math.floor(Number(cid) / 256);
        const block = blocks[key] ??= Array(256).fill('-');
        const offset = Number(cid) - key * 256;
        if (block[offset] !== '-') throw Error('card_types.csv CID 중복');
        block[offset] = type[0];
    }
    for (const key of Object.keys(blocks)) blocks[key] = blocks[key].join('');
    return blocks;
}

function readReleaseDates(file, type) {
    const dates = new Map();
    if (!fs.existsSync(file)) return dates;
    const [header, ...rows] = parseCsv(fs.readFileSync(file, 'utf8'));
    const expected = type === 'name' ? ['cid', 'releaseDate'] : ['value', 'cid', 'releaseDate'];
    if (header?.join(',') !== expected.join(',')) throw Error('카드 발매일 CSV 헤더를 확인해 주세요.');
    for (const row of rows) {
        const [value, cid, date] = type === 'name' ? ['', ...row] : row;
        const parsed = new Date(date + 'T00:00:00Z');
        if (row.length !== expected.length || !validCid(cid) || (type === 'number' && !value)
            || !/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(parsed) || parsed.toISOString().slice(0, 10) !== date) {
            throw Error('카드 발매일 원본 행의 형식이 잘못되었습니다.');
        }
        const key = type === 'name' ? cid : JSON.stringify([value, cid]);
        dates.set(key, Math.max(dates.get(key) || 0, Number(date.replaceAll('-', ''))));
    }
    return dates;
}

function readRows(file, type, releaseDates) {
    const [header, ...rows] = parseCsv(fs.readFileSync(file, 'utf8'));
    if (header?.length !== 2 || header[0] !== 'value' || header[1] !== 'cid' || rows.length === 0) {
        throw Error('카드 추천 원본 CSV 헤더 또는 결과를 확인해 주세요.');
    }
    const candidates = new Map();
    for (const [value, rawCid, extra] of rows) {
        const cid = Number(rawCid);
        if (typeof value !== 'string' || !value.trim() || !validCid(rawCid) || extra !== undefined) {
            throw Error('카드 추천 원본 행의 이름·번호 또는 CID 형식이 잘못되었습니다.');
        }
        const cids = candidates.get(value) ?? new Set();
        cids.add(cid);
        candidates.set(value, cids);
    }
    return Array.from(candidates, ([value, cids]) => {
        const ids = [...cids].sort((a, b) => a - b);
        const dates = ids.map(id => releaseDates.get(type === 'name' ? String(id) : JSON.stringify([value, String(id)])) || 0);
        const latest = dates.reduce((maximum, date) => Math.max(maximum, date), 0);
        const cid = ids.length === 1 ? ids[0] : type === 'name' ? ids : null;
        const row = [value, matching.normalize(value), cid];
        if (latest) {
            row.push(latest);
            if (Array.isArray(cid)) row.push(dates);
        }
        return row;
    }).sort((a, b) => matching.compareText(a[1], b[1]) || matching.compareText(a[0], b[0]));
}

function singleNameAliases() {
    const aliases = new Map();
    for (let code = 0xac00; code <= 0xd7a3; code += 28) {
        const query = String.fromCodePoint(code);
        const initial = matching.initials[Math.floor((code - 0xac00) / 588)];
        for (const variant of matching.variants(query)) {
            for (let end = 0; end < 28; end++) {
                const character = String.fromCodePoint(variant.codePointAt(0) + end);
                const keys = aliases.get(character) ?? new Set([character]);
                keys.add(query);
                keys.add(initial);
                aliases.set(character, keys);
            }
        }
    }
    return aliases;
}

function singles(rows, aliases) {
    const postings = Object.create(null);
    for (let i = 0; i < rows.length; i++) {
        const keys = new Set();
        for (const character of rows[i][1]) {
            for (const key of aliases?.get(character) ?? [character]) keys.add(key);
        }
        for (const key of keys) (postings[key] ??= []).push(i);
    }
    return postings;
}

function hotResults(index) {
    const nameSingles = singles(index.names, singleNameAliases());
    const numberSingles = singles(index.numbers);
    const hot = Object.create(null);
    const vowels = Object.keys(index.nameJamo).filter(key => key.length === 1);
    for (const query of new Set([...Object.keys(nameSingles), ...Object.keys(numberSingles), ...vowels])) {
        const numbers = numberSingles[query] ?? [];
        hot[query] = [undefined, 'name', 'no'].map(field => {
            const names = field === 'no' ? [] : withJamoPostings(nameSingles[query] ?? [], query,
                key => index.nameJamo[key]?.length, key => index.nameJamo[key]);
            return searchPools(query, field, limit, index, names, numbers);
        });
    }
    for (const query of longHotQueries) {
        hot[query] = [undefined, 'name', 'no'].map(field => searchIndex(query, field, limit, index));
    }
    return hot;
}

function prefixResults(index, hot) {
    const prefixCounts = new Map();
    let previous;
    for (const [, name] of index.names) {
        if (name === previous || !/^[가-힣]/u.test(name)) continue;
        previous = name;
        const jamo = disassemble(name).slice(0, 48);
        const prefixes = new Set();
        for (let i = 3; i <= jamo.length; i++) {
            // 실제 두벌식 중간 값도 사전에 포함합니다. 예를 들어 매지의 ㅁㅐㅈ은 맺으로 표시됩니다.
            const query = assemble(jamo.slice(0, i));
            if (query.length >= 2 && query.length <= 12 && !Object.hasOwn(hot, query)) prefixes.add(query);
        }
        for (const query of prefixes) prefixCounts.set(query, (prefixCounts.get(query) ?? 0) + 1);
    }
    const frequent = [...prefixCounts].filter(([, count]) => count >= 3)
        .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || matching.compareText(a[0], b[0]))
        .slice(0, 8000);
    const lists = [];
    const listIds = new Map();
    const queries = Object.fromEntries(frequent.map(([query]) => {
        const candidates = [undefined, 'name', 'no'].map(field => searchIndex(query, field, limit, index));
        const signature = JSON.stringify(candidates);
        if (!listIds.has(signature)) {
            listIds.set(signature, lists.length);
            lists.push(candidates);
        }
        return [query, listIds.get(signature)];
    }));
    return { queries, lists };
}

function priorityRows(hot, prefixes) {
    const rows = [], lists = [], groups = [];
    const rowIds = new Map(), listIds = new Map(), groupIds = new Map();
    function intern(values, ids, value) {
        const key = JSON.stringify(value);
        if (!ids.has(key)) {
            ids.set(key, values.length);
            values.push(value);
        }
        return ids.get(key);
    }
    function groupId(group) {
        const listReferences = group.map(list => {
            const rowReferences = list.map(candidate => intern(rows, rowIds, [
                candidate.type === 'name' ? 0 : 1, candidate.value, Number(candidate.cid) || 0, candidate.releaseDate || 0,
            ]));
            return intern(lists, listIds, rowReferences);
        });
        return intern(groups, groupIds, listReferences);
    }
    const prefixGroups = prefixes.lists.map(groupId);
    const queries = Object.fromEntries([
        ...Object.entries(hot).map(([query, group]) => [query, groupId(group)]),
        ...Object.entries(prefixes.queries).map(([query, index]) => [query, prefixGroups[index]]),
    ]);
    return { queries, groups, lists, rows };
}

function atomicWrite(destination, value) {
    const staging = destination + '.' + process.pid + '.tmp';
    fs.writeFileSync(staging, value);
    fs.renameSync(staging, destination);
}

function writeCompressed(directory, label, data) {
    const bytes = gzipSync(JSON.stringify(data));
    // 현재 5005 정적 서버가 텍스트를 그대로 제공하므로 워커에서 gzip을 푼다.
    const encoded = bytes.toString('base64');
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 20);
    const name = label + '-' + digest + '.txt';
    const destination = path.join(directory, name);
    if (!fs.existsSync(destination)) atomicWrite(destination, encoded);
    return { name, bytes: encoded.length };
}

function writeBinaryIndex(directory, asset, index) {
    const name = asset.name.replace(/^index-/, 'index-binary-');
    const destination = path.join(directory, name);
    if (!fs.existsSync(destination)) {
        const tables = [index.namePostings, index.nameJamoPostings, index.numberPostings];
        const postings = tables.map(table => Buffer.from(table.bytes, 'base64'));
        const metadata = tables.map((table, i) => ({ keys: table.keys, length: postings[i].length }));
        const json = Buffer.from(JSON.stringify({ ...index,
            namePostings: metadata[0], nameJamoPostings: metadata[1], numberPostings: metadata[2] }));
        const header = Buffer.alloc(4);
        header.writeUInt32LE(json.length);
        atomicWrite(destination, gzipSync(Buffer.concat([header, json, ...postings])));
    }
    return { name, bytes: fs.statSync(destination).size };
}

function packRows(rows) {
    const strings = [], variants = [];
    let stringLength = 0;
    function store(value) {
        const size = Buffer.byteLength(value);
        const entry = Buffer.allocUnsafe(4 + size);
        entry.writeUInt32LE(size);
        entry.write(value, 4);
        const offset = stringLength;
        stringLength += entry.length;
        strings.push(entry);
        return offset;
    }
    const columns = Buffer.allocUnsafe(rows.length * 12);
    rows.forEach(([value, , cid, date, dates], row) => {
        columns.writeInt32LE(store(value), row * 4);
        // 주 열의 음수는 기존처럼 목록 위치다. 음수 CID 하나도 길이 1의 목록으로 보관한다.
        let cardId = cid || 0;
        if (Array.isArray(cid) || cid < 0) {
            cardId = -variants.length - 1;
            const ids = Array.isArray(cid) ? cid : [cid];
            variants.push(ids.length);
            ids.forEach((id, i) => variants.push(id, ids.length === 1 ? date || 0 : dates?.[i] || 0));
        }
        columns.writeInt32LE(cardId, (rows.length + row) * 4);
        columns.writeUInt32LE(date || 0, (rows.length * 2 + row) * 4);
    });
    const variantBytes = Buffer.allocUnsafe(variants.length * 4);
    variants.forEach((value, i) => variantBytes.writeInt32LE(value, i * 4));
    return { count: rows.length, stringLength, variantLength: variantBytes.length,
        bytes: [columns, Buffer.concat(strings, stringLength), variantBytes] };
}

function writeColumnIndex(directory, asset, index) {
    const name = asset.name.replace(/^index-/, 'index-columns-v2-');
    const destination = path.join(directory, name);
    const brotli = name.replace(/^index-columns-/, 'index-columns-br-');
    const brotliPath = path.join(directory, brotli);
    const needsGzip = !fs.existsSync(destination);
    const needsBrotli = !fs.existsSync(brotliPath);
    if (needsGzip || needsBrotli) {
        const { bytes: nameRows, ...names } = packRows(index.names);
        const { bytes: numberRows, ...numbers } = packRows(index.numbers);
        const tables = [index.namePostings, index.nameJamoPostings, index.numberPostings];
        const postings = tables.map(table => Buffer.from(table.bytes, 'base64'));
        const [namePostings, nameJamoPostings, numberPostings] = tables.map((table, i) => ({
            keys: table.keys, length: postings[i].length,
        }));
        const json = Buffer.from(JSON.stringify({ rowLayout: 2, names, numbers, hasReleaseDates: index.hasReleaseDates,
            namePostings, nameJamoPostings, numberPostings }));
        const header = Buffer.alloc(4);
        header.writeUInt32LE(json.length);
        const contents = Buffer.concat([header, json, ...nameRows, ...numberRows, ...postings]);
        if (needsGzip) atomicWrite(destination, gzipSync(contents));
        if (needsBrotli) {
            atomicWrite(brotliPath, brotliCompressSync(contents, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }));
        }
    }
    return { name, bytes: fs.statSync(destination).size, brotliBytes: fs.statSync(brotliPath).size };
}

function packPostings(lists) {
    const keys = Object.create(null);
    const bytes = [];
    for (const [key, ids] of Object.entries(lists)) {
        const begin = bytes.length;
        let last = 0;
        for (const id of ids) {
            let delta = id - last;
            last = id;
            while (delta >= 128) {
                bytes.push((delta & 127) | 128);
                delta >>>= 7;
            }
            bytes.push(delta);
        }
        keys[key] = [begin, bytes.length, ids.length];
    }
    return { keys, bytes: Buffer.from(bytes).toString('base64') };
}

function build(source, destination) {
    const cardTypes = readCardTypes(path.join(source, 'card_types.csv'));
    const names = readRows(path.join(source, 'names.csv'), 'name', readReleaseDates(path.join(source, 'release_names.csv'), 'name'));
    const numbers = readRows(path.join(source, 'numbers.csv'), 'number', readReleaseDates(path.join(source, 'release_numbers.csv'), 'number'));
    const dated = { names: names.filter(row => row[3]).length, numbers: numbers.filter(row => row[3]).length };
    const hasReleaseDates = Boolean(dated.names || dated.numbers);
    const index = { names, numbers, hasReleaseDates, namePairs: buildPairPostings(names, 'name'),
        nameJamo: buildJamoPostings(names), numberPairs: buildPairPostings(numbers, 'number') };
    const hot = hotResults(index);
    const prefixes = prefixResults(index, hot);
    fs.mkdirSync(destination, { recursive: true });
    const hotAsset = writeCompressed(destination, 'hot', hot);
    const prefixAsset = writeCompressed(destination, 'prefix', prefixes);
    const packed = { names, numbers, hasReleaseDates,
        namePostings: packPostings(index.namePairs), nameJamoPostings: packPostings(index.nameJamo),
        numberPostings: packPostings(index.numberPairs) };
    const asset = writeCompressed(destination, 'index', packed);
    const binary = writeBinaryIndex(destination, asset, packed);
    const columns = writeColumnIndex(destination, asset, packed);
    const priority = { version: 1, hot: hotAsset.name, prefix: prefixAsset.name, ...priorityRows(hot, prefixes), cardTypes };
    const priorityBytes = gzipSync(JSON.stringify(priority));
    // 5005가 읽을 수 있는 확장자로 원본 gzip을 제공하고, 기존 워커용 파일도 유지합니다.
    atomicWrite(path.join(destination, 'priority-gzip.txt'), priorityBytes);
    const priorityBody = priorityBytes.toString('base64');
    atomicWrite(path.join(destination, 'priority.txt'), priorityBody);
    const manifest = { version: 4, generatedAt: new Date().toISOString(), hot: hotAsset.name, index: asset.name,
        indexBinary: binary.name, indexColumns: columns.name, prefix: prefixAsset.name, priority: 1,
        counts: { names: names.length, numbers: numbers.length, hot: Object.keys(hot).length,
            prefix: Object.keys(prefixes.queries).length }, dated };
    atomicWrite(path.join(destination, 'manifest.json'), JSON.stringify(manifest) + '\n');
    return { ...manifest, bytes: { hot: hotAsset.bytes, index: asset.bytes, indexBinary: binary.bytes, indexColumns: columns.bytes,
        indexColumnsBrotli: columns.brotliBytes, prefix: prefixAsset.bytes,
        priority: priorityBody.length, priorityGzip: priorityBytes.length } };
}

if (require.main === module) {
    const [source, output = path.join(__dirname, '../public/_local-card-suggestions')] = process.argv.slice(2);
    if (!source) throw Error('사용법: node scripts/build-card-suggestion-index.cjs <카드 추천 CSV 폴더>');
    console.log(JSON.stringify(build(source, output)));
}
module.exports = { build };
