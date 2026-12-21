'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { regions, uiLanguages } = require('../public/i18n/locales.js');
const root = path.resolve(__dirname, '../public');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function catalog(source, name) {
    const data = JSON.parse(source);
    const keys = [...source.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/g)].map(match => match[1]);
    const seen = new Set();
    for (const key of keys) {
        if (['one','other','zero','two','few','many'].includes(key)) continue;
        assert(!seen.has(key), name + ' 중복 키 ' + key);
        seen.add(key);
    }
    for (const [key, value] of Object.entries(data)) {
        const forms = typeof value === 'string' ? [value] : Object.values(value);
        if (typeof value !== 'string') assert.ok(value.other, name + ' 복수형 누락 ' + key);
        for (const form of forms) {
            assert.ok(typeof form === 'string' && form.trim(), name + ' 빈 문구 ' + key);
        }
    }
    return data;
}

function compare(base, target, name) {
    assert.deepEqual(Object.keys(target).sort(), Object.keys(base).sort(), name + ' 번역 키 불일치');
    const tokens = text => [...text.matchAll(/\{\w+\}|\[\/?(?:youtube|discord|membership|strong)\]/g)].map(m => m[0]).sort();
    for (const [key, value] of Object.entries(target)) {
        assert.equal(typeof value, typeof base[key], name + ' 번역 형식 ' + key);
        const expected = tokens(base[key].other ?? base[key]);
        for (const text of typeof value === 'string' ? [value] : Object.values(value)) {
            assert.deepEqual(tokens(text), expected, name + ' 변수 또는 링크 불일치 ' + key);
        }
    }
}

function validate() {
    const keys = new Set();
    for (const group of ['common','home','faq']) {
        const load = locale => {
            const file = 'i18n/messages/' + locale + '/' + group + '.json';
            return catalog(read(file), file);
        };
        const base = load('ko');
        for (const key of Object.keys(base)) {
            assert(!keys.has(key), '중복 키 ' + key);
            keys.add(key);
        }
        for (const locale of uiLanguages) {
            if (locale !== 'ko') compare(base, load(locale), locale + '/' + group);
        }
    }
    const html = read('index.html');
    for (const page of [html, read('landing/index.html')]) {
        for (const [,key] of page.matchAll(/data-i18n(?:-aria-label|-placeholder|-title)?="([^"]+)"/g)) {
            assert(keys.has(key), 'HTML 번역 누락 ' + key);
        }
    }
    for (const file of ['script.js', 'help-button.js', 'inquiries.js', 'backend/supabase.js', 'i18n/browser.js']) {
        for (const [,key] of read(file).matchAll(/['"]((?:nav|auth|notice|common|home|errors)\.\w+)['"]/g)) {
            assert(keys.has(key), file + ' 번역 누락 ' + key);
        }
    }
    const options = [...html.matchAll(/<li\b([^>]+\bdata-region="([^"]+)"[^>]*)>([^<]+)<\/li>/g)];
    assert.deepEqual(options.map(option => option[2]), Object.keys(regions), '지역 순서 불일치');
    for (const [, attrs, code, label] of options) {
        const [locale, name] = regions[code];
        assert.equal(label, name);
        assert.ok(attrs.includes('lang="' + locale + '"'), '언어 선택지와 지역 정의 불일치 ' + code);
    }
    assert.equal((html.match(/class="home-resources__language"/g) || []).length, 1);
    let ui;
    const slots = text => (text.match(/\{\d+\}/g) || []).sort();
    for (const locale of uiLanguages) {
        if (locale === 'ko') continue;
        const name = locale + '/interface';
        const target = catalog(read('i18n/messages/' + name + '.json'), name);
        if (ui) compare(ui, target, name);
        else ui = target;
        for (const [source, translation] of Object.entries(target)) {
            assert.equal(typeof translation, 'string');
            assert.deepEqual(slots(translation), slots(source), name + ' 화면 문구 보간값 불일치 ' + source);
            assert.doesNotMatch(translation, /[<>"]/, name + ' HTML 속성에 사용할 수 없는 문구 ' + source);
        }
    }
    return keys.size + Object.keys(ui).length;
}

// 기능별 이관 후보 목록. 저장 형식, 원문 데이터, 주석 등은 검토 후 구분한다.
function inventory(dir = '') {
    for (const file of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const relative = path.join(dir, file.name);
        if (file.isDirectory()) {
            if (!['vendor', 'i18n', 'palette', 'legal', '_local-card-suggestions'].includes(file.name)) inventory(relative);
        } else if (/\.(js|html|css)$/.test(file.name) && !/^(admin|card-suggestion-index-data)/.test(file.name)) {
            read(relative).split('\n').forEach((line, i) => {
                if (/[가-힣]/.test(line) && !/^\s*(\/\/|\/\*|\*|<!--)/.test(line) && !line.includes('data-i18n')) {
                    console.log(relative + ':' + (i + 1) + ' ' + line.trim().slice(0, 160));
                }
            });
        }
    }
}

if (require.main === module) {
    if (process.argv.includes('--inventory')) inventory();
    else console.log('국제화 검사 통과', validate(), '개 키');
}
module.exports = { validate, compare, catalog };
