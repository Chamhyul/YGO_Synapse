'use strict';

// 브라우저와 정적 페이지 생성기가 같은 메시지와 서식 규칙을 사용한다.
function createTranslator(locale, catalogs, defaults = {}) {
    const numbers = new Intl.NumberFormat(locale);
    const plurals = new Intl.PluralRules(locale);
    const dates = new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Seoul' });
    function t(key, args = {}) {
        for (const catalog of catalogs) {
            if (!catalog || !Object.hasOwn(catalog, key)) continue;
            let value = catalog[key];
            if (value && typeof value === 'object') value = value[plurals.select(args.count)] ?? value.other;
            if (!value) continue;
            return value.replace(/\{(\w+)\}/g, (token, name) => {
                const source = Object.hasOwn(args, name) ? args : defaults;
                if (!Object.hasOwn(source, name)) return token;
                return typeof source[name] === 'number' ? numbers.format(source[name]) : String(source[name]);
            });
        }
        return key;
    }
    return { locale, t, number: numbers.format, date: dates.format };
}
if (typeof module !== 'undefined') module.exports = createTranslator;
