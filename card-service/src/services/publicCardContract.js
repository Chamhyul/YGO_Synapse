const VERSION = '1';
// CID는 문자열, CIID는 숫자로 제공한다. 특수판을 포함해 0은 식별자로 사용하지 않는다.
const isCatalogNumber = value => Number.isInteger(value) && value !== 0 && value >= -2147483648 && value <= 2147483647;
const isCatalogCid = value => typeof value === 'string' && /^-?[1-9]\d{0,9}$/.test(value) && isCatalogNumber(Number(value));
function serializePublicCard(doc) {
  const data = doc.data();
  return { cid: doc.id, data: { names: data.names || [], numbers: data.numbers || [], info: data.info || {} } };
}
function validatePublicCards(result) {
  if (!result || result.success !== true || !Array.isArray(result.cards) || result.cards.length > 100 || result.cards.some(card =>
    !card || !isCatalogCid(card.cid)
    || !card.data || !Array.isArray(card.data.names) || !Array.isArray(card.data.numbers)
    || !card.data.info || typeof card.data.info !== 'object')) {
    throw new Error('운영 카드 조회 응답이 올바르지 않습니다.');
  }
  return result.cards;
}
module.exports = { VERSION, serializePublicCard, validatePublicCards, isCatalogNumber, isCatalogCid };
