'use strict';

// 발매 지역은 검색·수록판 API의 기존 코드 그대로 유지한다.
const YgoLocales = (() => {
    // 표시 언어와 원어 표기
    const regions = {
        ko: ['ko', '한국어'], ja: ['ja', '日本語'], ae: ['en', 'Asia'],
        cn: ['zh-Hans', '简体中文'], en: ['en', 'English'], de: ['de', 'Deutsch'],
        fr: ['fr', 'Français'], it: ['it', 'Italiano'], es: ['es', 'Español'], pt: ['pt', 'Português']
    };
    // Asia와 English는 카드 지역만 다르고 같은 화면 사전을 사용한다.
    const uiLanguages = [...new Set(Object.values(regions).map(([locale]) => locale))];
    function uiLanguage(region) {
        return regions[region]?.[0] ?? 'ko';
    }
    function resolve(saved, languages = []) {
        if (Object.hasOwn(regions, saved)) return saved;
        for (const tag of languages) {
            const code = tag.toLowerCase().split('-')[0];
            if (code === 'zh' && !/-(hant|tw|hk|mo)\b/i.test(tag)) return 'cn';
            if (Object.hasOwn(regions, code) && !['ae', 'cn'].includes(code)) return code;
        }
        return 'ko';
    }
    // 같은 영어 번역이라도 아시아판과 서구권 판본의 게임 명칭이 다르다.
    function gameForRegion(region) {
        return ['ko', 'ja', 'ae', 'cn'].includes(region) ? 'OCG' : 'TCG';
    }
    return { regions, resolve, gameForRegion, uiLanguages, uiLanguage };
})();
if (typeof module !== 'undefined') module.exports = YgoLocales;
