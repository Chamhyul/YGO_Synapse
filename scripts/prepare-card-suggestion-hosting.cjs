'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gunzipSync, brotliCompressSync, brotliDecompressSync, constants } = require('node:zlib');
const { isPrioritySnapshot } = require('../public/card-name-autocomplete.js');

const workerDependencies = [
    'vendor/ui/1c892e8a26f8b37e51cd118e4cc61d864de6e4fc1f1df5d3386bdfe5277a0b7f.js',
    'card-name-autocomplete.js',
    'card-suggestion-index-data.js',
];
const immutable = 'public, max-age=31536000, immutable';
const marker = '<script id="published-card-suggestion-index" type="application/json">null</script>';
const startupPartCount = 4;
const partEstimateOptions = { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } };

function compactPostings(table, postings) {
    const keys = Object.keys(table.keys).sort();
    const keyWidth = keys.some(key => key.length > 2) ? 4 : 2;
    const dictionary = Buffer.alloc(keys.length * keyWidth * 2);
    const ranges = Buffer.allocUnsafe(keys.length * 8);
    const reordered = Buffer.allocUnsafe(postings.length);
    let offset = 0;
    for (let row = 0; row < keys.length; row++) {
        const key = keys[row];
        if (!key.length || key.length > keyWidth || key.includes('\0')) return;
        for (let unit = 0; unit < key.length; unit++) {
            dictionary.writeUInt16BE(key.charCodeAt(unit), (row * keyWidth + unit) * 2);
        }
        const [start, end, count] = table.keys[key];
        ranges.writeUInt32LE(offset, row * 4);
        ranges.writeUInt32LE(count, (keys.length + row) * 4);
        offset += postings.copy(reordered, offset, start, end);
    }
    if (offset !== postings.length) throw Error('카드 추천 포스팅 길이가 일치하지 않습니다.');
    return { metadata: { length: table.length, keyCount: keys.length, keyWidth }, parts: [dictionary, ranges, reordered] };
}

function shareRowPrefixes(lengths, strings, count, stride) {
    const packed = Buffer.allocUnsafe(lengths.length);
    const tails = Buffer.allocUnsafe(strings.length);
    let anchor = '', start = 0, end = 0;
    for (let row = 0; row < count; row++) {
        const size = lengths.readUInt16LE(row * 2);
        const value = strings.toString('utf8', start, start += size);
        let prefix = 0;
        if (row % stride === 0) {
            anchor = value;
        } else {
            const limit = Math.min(anchor.length, value.length, 255);
            while (prefix < limit && value.charCodeAt(prefix) === anchor.charCodeAt(prefix)) prefix++;
            const last = value.charCodeAt(prefix - 1);
            if (last >= 0xd800 && last <= 0xdbff) prefix--;
        }
        const suffix = value.slice(prefix);
        const sizeLeft = Buffer.byteLength(suffix);
        if (sizeLeft > 255) return;
        packed.writeUInt16LE(prefix * 256 + sizeLeft, row * 2);
        end += tails.write(suffix, end, sizeLeft);
    }
    return { lengths: packed, strings: tails.subarray(0, end), stride };
}

function compactStartupIndex(source) {
    const metadataEnd = 4 + source.readUInt32LE(0);
    const metadata = JSON.parse(source.toString('utf8', 4, metadataEnd));
    if (metadata.rowLayout !== 2) return source;
    let cursor = metadataEnd;
    const parts = [];
    for (const name of ['names', 'numbers']) {
        const table = metadata[name];
        const { count, stringLength, variantLength } = table;
        const columns = source.subarray(cursor, cursor += count * 12);
        const strings = source.subarray(cursor, cursor += stringLength);
        const variants = source.subarray(cursor, cursor += variantLength);
        const lengths = Buffer.allocUnsafe(count * 2);
        const values = Buffer.allocUnsafe(stringLength - count * 4);
        let end = 0;
        for (let row = 0; row < count; row++) {
            const offset = columns.readUInt32LE(row * 4);
            const size = strings.readUInt32LE(offset);
            if (size > 0xffff) return source;
            lengths.writeUInt16LE(size, row * 2);
            end += strings.copy(values, end, offset + 4, offset + 4 + size);
        }
        if (end !== values.length) throw Error('카드 추천 열의 문자열 길이가 일치하지 않습니다.');
        const prefixed = shareRowPrefixes(lengths, values, count, name === 'names' ? 8 : 32);
        if (prefixed) table.prefixStride = prefixed.stride;
        table.stringLength = prefixed?.strings.length ?? end;
        parts.push(prefixed?.lengths ?? lengths, columns.subarray(count * 4), prefixed?.strings ?? values, variants);
    }
    const postingsStart = cursor;
    const tables = ['namePostings', 'nameJamoPostings', 'numberPostings'];
    const packed = tables.map(name => {
        const table = metadata[name];
        return compactPostings(table, source.subarray(cursor, cursor += table.length));
    });
    if (packed.every(Boolean)) {
        tables.forEach((name, i) => {
            metadata[name] = packed[i].metadata;
            parts.push(...packed[i].parts);
        });
    } else {
        parts.push(source.subarray(postingsStart));
    }
    metadata.rowLayout = 3;
    const json = Buffer.from(JSON.stringify(metadata));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(json.length);
    return Buffer.concat([header, json, ...parts]);
}

function splitStartupIndex(source) {
    if (source.length < 256 * 1024) return [];
    const estimate = part => brotliCompressSync(part, partEstimateOptions).length;
    // 해제 후의 길이보다 실제 전송량이 비슷하도록 경계를 정합니다.
    const equalParts = Array.from({ length: startupPartCount }, (_, i) => source.subarray(
        Math.floor(source.length * i / startupPartCount), Math.floor(source.length * (i + 1) / startupPartCount)));
    let target = Math.round(equalParts.reduce((total, part) => total + estimate(part), 0) / startupPartCount);
    let parts;
    for (let pass = 0; pass < 3; pass++) {
        parts = [];
        let start = 0;
        for (let i = 1; i < startupPartCount; i++) {
            let low = start + 1;
            let high = source.length - startupPartCount + i;
            let closest = Math.floor((low + high) / 2);
            let closestError = Infinity;
            while (high - low > 2048) {
                const end = Math.floor((low + high) / 2);
                const delta = estimate(source.subarray(start, end)) - target;
                if (Math.abs(delta) < closestError) {
                    closest = end;
                    closestError = Math.abs(delta);
                }
                if (delta < 0) low = end + 1;
                else high = end;
            }
            parts.push(source.subarray(start, closest));
            start = closest;
        }
        parts.push(source.subarray(start));
        const lastDelta = estimate(parts.at(-1)) - target;
        if (Math.abs(lastDelta) < target * 0.02) break;
        target += Math.round(lastDelta / startupPartCount);
    }
    return parts;
}

function prepare(snapshotRoot, webRoot, output) {
    const snapshot = name => fs.readFileSync(path.join(snapshotRoot, name));
    const web = name => fs.readFileSync(path.join(webRoot, name), 'utf8');
    const manifest = JSON.parse(snapshot('manifest.json'));
    const columns = manifest.indexColumns;
    if (manifest.version !== 4 || !/^index-columns-v2-[a-f0-9]{20}\.txt$/.test(columns)
        || !/^hot-[a-f0-9]{20}\.txt$/.test(manifest.hot) || !/^prefix-[a-f0-9]{20}\.txt$/.test(manifest.prefix)
        || !/^index-[a-f0-9]{20}\.txt$/.test(manifest.index) || !/^index-binary-[a-f0-9]{20}\.txt$/.test(manifest.indexBinary)) {
        throw Error('배포용 카드 추천 매니페스트가 올바르지 않습니다.');
    }
    const priority = snapshot('priority-gzip.txt');
    const priorityJson = gunzipSync(priority);
    const brotli = snapshot(columns.replace('index-columns-', 'index-columns-br-'));
    const gzip = snapshot(columns);
    const original = gunzipSync(gzip);
    if (!isPrioritySnapshot(JSON.parse(priorityJson), manifest)
        || !brotliDecompressSync(brotli).equals(original)) {
        throw Error('매니페스트와 압축 색인 내용이 일치하지 않습니다.');
    }
    const startup = compactStartupIndex(original);
    const parts = splitStartupIndex(startup);
    const lengths = parts.map(part => part.length);

    const html = web('index.html');
    if (html.split(marker).length !== 2) throw Error('운영 추천 색인 삽입 위치를 확인할 수 없습니다.');
    const dependencies = workerDependencies.map(web).join('\n;\n');
    const worker = web('card-suggestion-worker.js');
    const { generatedAt, ...publishedManifest } = manifest;
    const generation = createHash('sha256').update(JSON.stringify(publishedManifest)).update(priority)
        .update(startup).update(JSON.stringify(lengths)).update(dependencies).update(worker).digest('hex').slice(0, 24);
    const directory = `/_card-suggestions/${generation}/`;
    const published = JSON.stringify({ directory, manifest: publishedManifest, priorityJson: true }).replace(/</g, '\\u003c');
    let offset = 0;
    const segments = lengths.map((length, i) => {
        const segment = { file: `startup-index-part-${i}`, offset, length };
        offset += length;
        return segment;
    });
    const publishedParts = segments.length ? { generation, columns, total: startup.length, segments } : null;
    const bundle = `'use strict';\nconst publishedCardSuggestionDirectory = ${JSON.stringify(directory)};\n`
        + (publishedParts ? `const publishedCardSuggestionParts = ${JSON.stringify(publishedParts)};\n` : '')
        + `function loadBundledCardMatching() {\n${dependencies}\n}\n${worker}`;
    const destination = path.join(output, directory.slice(1));
    fs.mkdirSync(destination, { recursive: true });
    // Firebase CDN이 원본 열 데이터를 브라우저에 맞춰 압축 전송합니다.
    const assets = new Map([['worker.js', bundle], ['priority.bin', priority], ['priority.json', priorityJson], ['startup-index', startup], [columns, gzip],
        ['priority.txt', priority.toString('base64')]]);
    segments.forEach((segment, i) => assets.set(segment.file, parts[i]));
    for (const name of [manifest.hot, manifest.prefix, manifest.index, manifest.indexBinary]) assets.set(name, snapshot(name));
    for (const [name, bytes] of assets) fs.writeFileSync(path.join(destination, name), bytes);
    fs.writeFileSync(path.join(output, 'index.html'), html.replace(marker, marker.replace('>null<', `>${published}<`)));
    return { directory, files: ['/index.html', ...Array.from(assets.keys(), name => directory + name)], headers: [
        { glob: directory + '**', headers: { 'Cache-Control': immutable } },
        { glob: directory + 'startup-index', headers: { 'Content-Type': 'application/octet-stream',
            'X-Ygo-Suggestion-Index': columns } },
        ...(publishedParts ? [{ glob: directory + 'startup-index-part-*', headers: { 'Content-Type': 'application/octet-stream',
            'X-Ygo-Suggestion-Index': columns, 'X-Ygo-Suggestion-Generation': generation } }] : []),
    ] };
}

if (require.main === module) {
    const [snapshotRoot, webRoot, output] = process.argv.slice(2);
    if (!snapshotRoot || !webRoot || !output) throw Error('사용법: node scripts/prepare-card-suggestion-hosting.cjs <색인 폴더> <public 원본> <배포 폴더>');
    console.log(JSON.stringify(prepare(snapshotRoot, webRoot, output)));
}

module.exports = { prepare };
