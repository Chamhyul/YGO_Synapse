'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const createTranslator = require('../public/i18n/core.js');
const { regions, resolve, gameForRegion, uiLanguage } = require('../public/i18n/locales.js');
const { validate, compare, catalog } = require('./validate-i18n.cjs');

test('공통·홈·화면·FAQ 9개 언어와 HTML 번역 키', () => {
    assert.ok(validate() > 100);
    assert.throws(() => catalog('{"x":"a","x":"b"}', 'test'), /중복/);
    assert.throws(() => catalog('{"x":" "}', 'test'), /빈 문구/);
    assert.throws(() => compare({ x: '{a}' }, { x: '{b}' }, 'test'), /변수/);
    assert.throws(() => compare({ x: 'a' }, {}, 'test'), /번역 키/);
});

test('정적 생성 환경의 변수·숫자·복수형·한국 시간·대체 언어', () => {
    const en = require('../public/i18n/messages/en/common.json');
    const ko = require('../public/i18n/messages/ko/common.json');
    const enUI = createTranslator('en', [en, { test: '{name}' }]);
    assert.equal(enUI.t('common.cardCount', { count: 1 }), '1 card');
    assert.equal(enUI.t('common.cardCount', { count: 2000 }), '2,000 cards');
    assert.equal(enUI.t('test', { name: '$&' }), '$&');
    assert.equal(enUI.date(new Date('2026-01-01T16:00:00Z')), '1/2/2026');
    assert.equal(createTranslator('ko', [ko]).t('common.cardCount', { count: 2 }), '2장');
    const fallback = createTranslator('de', [{}, en, { other: '기타' }]);
    assert.equal(fallback.t('nav.home'), en['nav.home']);
    assert.equal(fallback.t('other'), '기타');
});

test('카드 매수는 언어별 단위와 복수형을 적용한다', () => {
    const units = {
        ko: ['장'], ja: ['枚'], 'zh-Hans': ['张'], en: [' card', ' cards'],
        de: [' Karte', ' Karten'], es: [' carta', ' cartas'], fr: [' carte', ' cartes'],
        it: [' carta', ' carte'], pt: [' carta', ' cartas']
    };
    for (const [lang, [one, other = one]] of Object.entries(units)) {
        const ui = createTranslator(lang, [require(`../public/i18n/messages/${lang}/common.json`)]);
        for (const count of [0, 1, 2, 10000]) {
            const singular = count === 1 || (count === 0 && ['fr', 'pt'].includes(lang));
            assert.equal(ui.t('common.cardCount', { count }), ui.number(count) + (singular ? one : other));
        }
    }
});

test('기존 지역 우선, 영어권 카드 지역 구분, 간체 및 기본 언어', () => {
    assert.equal(resolve('ae', ['en-US']), 'ae');
    assert.equal(regions.ae[0], regions.en[0]);
    assert.equal(resolve('unknown', ['zh-CN']), 'cn');
    assert.equal(resolve(null, ['en-GB']), 'en');
    assert.equal(resolve(null, ['ja-JP']), 'ja');
    assert.equal(uiLanguage('ja'), 'ja');
    assert.equal(uiLanguage('cn'), 'zh-Hans');
    for (const code of ['de', 'fr', 'it', 'es', 'pt']) {
        assert.equal(uiLanguage(code), code);
        assert.equal(gameForRegion(code), 'TCG');
    }
    assert.equal(uiLanguage('unknown'), 'ko');
    assert.equal(resolve(null, ['pt-BR']), 'pt');
    assert.equal(resolve(null, ['es-MX']), 'es');
    assert.equal(resolve(null, ['zh-Hans-CN']), 'cn');
    assert.equal(resolve(null, ['zh-TW', 'en-US']), 'en');
    assert.equal(resolve('__proto__', ['zh-Hant', 'ar']), 'ko');
});

test('영어를 공유하는 두 판본과 다른 언어의 소개에도 선택한 지역의 게임 명칭을 적용한다', () => {
    for (const [region, expected] of [['ja','OCG'], ['ae','OCG'], ['en','TCG'], ['de','TCG'], ['cn','OCG']]) {
        const terms = { game: gameForRegion(region) };
        const language = uiLanguage(region);
        const ui = createTranslator(language, [require('../public/i18n/messages/' + language + '/home.json')], terms);
        assert.deepEqual(ui.t('home.about').match(/OCG|TCG|\{game\}/g), [expected]);
    }
});

test('카드 등록은 안내 문구와 무관하게 조회 상태와 원본 값을 사용한다', async () => {
    const fs = require('node:fs');
    const vm = require('node:vm');
    const source = fs.readFileSync(require.resolve('../public/script.js'), 'utf8');
    const submit = source.slice(source.indexOf('async function submitPageEntries()'), source.indexOf('async function submitDiscardEntries()'));
    const input = { dataset: {}, placeholder: '검색 중' };
    const row = { dataset: {}, querySelector: () => input };
    const data = { name: '오류 확인하세요', cardNo: 'TEST-KR001', illustration: '기본', rarity: 'UR', loc: '보관함', qty: 2 };
    let posted, reason;
    const context = {
        document: { documentElement: { classList: { contains: () => false } },
            getElementById: () => ({ querySelectorAll: () => [row] }) },
        UserStore: { user: {} }, requireInventoryReady: () => true, getDesktopCardData: () => data,
        findCidByNameOrNo: () => '4007', requestManagementOperation: (_, body) => { posted = body.rows; },
        showManagementResult: (_, log) => { reason = log[0].failReason; }
    };
    vm.runInNewContext(submit, context);
    await context.submitPageEntries();
    assert.deepEqual([...posted[0]], [data.name, data.cardNo, 'UR', 2, '보관함', '기본', '4007']);
    posted = null;
    input.placeholder = 'Looking up card…';
    for (const [state, failure] of [['loading','loading'], ['error','invalid_no']]) {
        input.dataset.lookupState = state;
        await context.submitPageEntries();
        assert.equal(reason, failure);
        assert.equal(posted, null);
    }
});
