'use strict';
// 6쿼리 기준 구현. 최적화 경로와 독립적으로 기존 응답을 대조한다.
const fail = (code, status = 400) => Object.assign(Error(code), { status });
const id = value => typeof value === 'string' && /^[1-9]\d{0,17}$/.test(value);
const locales = ['ko','ja','ae','cn','en','de','fr','it','es','pt'];
module.exports = function referenceCard(db) {
  async function catalog(query, locale = 'ko') {
    if (typeof query !== 'string' || query.length > 100 || !locales.includes(locale)) throw fail('INVALID_QUERY');
    const { rows } = await db.pool.query(`select c.cid::text,coalesce(l.name, fallback.name) as name,c.card_type as type,
      c.atk,c.def,c.properties,c.lv,c.attribute,c.race,c.pendulum_scale as "pendulumScale",c.revision::text from catalog.cards c
      left join catalog.card_localizations l on l.cid=c.cid and l.locale=$2
      left join lateral (select name from catalog.card_localizations where cid=c.cid order by locale limit 1) fallback on true
      where $1='' or c.cid::text=$1 or exists(select from catalog.card_localizations n where n.cid=c.cid and position(lower($1) in lower(n.name))>0)
      or exists(select from catalog.card_printings p where p.cid=c.cid and position(upper($1) in p.number)>0)
      order by c.cid limit 50`, [query.normalize('NFC').trim(), locale]);
    return rows;
  }
  async function details(cards, locale, { combine = false } = {}) {
    if (!cards.length) return [];
    const ids = cards.map(c=>c.cid);
    const printingsTable = combine ? 'selected_printings' : 'catalog.card_printings';
    const variantsTable = combine ? 'selected_variants' : 'catalog.printing_variants';
    const raritySource = combine ? 'selected_variants v'
      : 'catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id where p.cid=any($1::integer[])';
    const printingsSql = `select p.cid::text,p.id::text as id,p.pid,p.locale,p.number,p.number_status as "numberStatus",pk.name as "packName",pk.reported_card_count as "reportedCardCount"
      from ${printingsTable} p join catalog.packs pk on pk.pid=p.pid and pk.locale=p.locale
      where p.cid=any($1::integer[])
      order by p.locale,p.id`;
    const variantsSql = `select p.cid::text,v.id::text as id,v.printing_id::text as "printingId",v.rarity_id::text as "rarityId",coalesce(src.artwork_id::text,'source:'||src.id::text) as "artworkId", src.id::text as "artworkSourceId",
      coalesce(rl.label,native_rl.label,r.display_code,'미확인') as rarity,coalesce(rl.display_code,native_rl.display_code,r.display_code) as "displayCode",
      src.official_ciid as "sourceCiid"
      from ${variantsTable} v join ${printingsTable} p on p.id=v.printing_id
      join catalog.artwork_sources src on src.id=v.artwork_source_id
      join catalog.rarities r on r.id=v.rarity_id
      left join catalog.rarity_labels rl on rl.rarity_id=r.id and rl.locale=$2 and rl.is_preferred
      left join catalog.rarity_labels native_rl on native_rl.rarity_id=r.id and native_rl.locale=p.locale and native_rl.is_preferred
      where p.cid=any($1::integer[]) and v.is_active order by p.id,r.sort_order,src.id`;
    const sourcesSql = `select s.cid::text,s.id::text as id,s.locale,s.official_ciid as ciid,s.artwork_id::text as "groupId",s.image_ciid as "imageCiid",s.image_variant as "imageVariant",
      exists(select from catalog.printing_variants v join catalog.card_printings p on p.id=v.printing_id where v.artwork_source_id=s.id and v.is_active) as released
      from catalog.artwork_sources s where s.cid=any($1::integer[]) order by s.id`;
    const localizationsSql = 'select cid::text,locale,name,card_text as "text",pendulum_text as "pendulumText" from catalog.card_localizations where cid=any($1::integer[])';
    const raritiesSql = `select r.id::text,r.display_code as "displayCode",r.sort_order as "sortOrder",coalesce(jsonb_object_agg(l.locale,l.label) filter(where l.label is not null),'{}') as labels,coalesce(jsonb_object_agg(l.locale,l.display_code) filter(where l.display_code is not null),'{}') as "displayCodes" from catalog.rarities r left join catalog.rarity_labels l on l.rarity_id=r.id and l.is_preferred
      where r.id in (select v.rarity_id from ${raritySource}) group by r.id order by r.sort_order,r.id`;
    const queries = [
      [printingsSql, [ids]], [variantsSql, [ids, locale]], [sourcesSql, [ids]],
      [localizationsSql, [ids]], [raritiesSql, [ids]],
    ];
    const results = [];
    if (combine) {
      // 레어도 목록에는 비활성 변형도 필요하므로 활성 조건은 상세 변형 조회에만 적용한다.
      const columns = queries.map(([sql], index) =>
        `(select coalesce(json_agg(detail),'[]'::json) from (${sql}) detail) as detail_${index}`);
      const {rows:[page]} = await db.pool.query(`
        with selected_printings as materialized (
          select * from catalog.card_printings where cid=any($1::integer[])
        ), selected_variants as materialized (
          select v.* from selected_printings p join catalog.printing_variants v on p.id=v.printing_id
        )
        select ${columns.join(', ')}`, [ids, locale]);
      queries.forEach((_, index) => results.push(page[`detail_${index}`]));
    } else {
      for (const [sql, params] of queries) results.push((await db.pool.query(sql, params)).rows);
    }
    const [printings, variants, sourceRows, localizations, rarities] = results;
    const grouped=new Map();for(const source of sourceRows){const id=source.groupId||'source:'+source.id;const key=source.cid+':'+id;
      if(!grouped.has(key))grouped.set(key,{cid:source.cid,id,locales:[],sources:[]});const art=grouped.get(key);art.sources.push(source);if(source.released&&!art.locales.includes(source.locale))art.locales.push(source.locale);}
    const artworks=[...grouped.values()];
    return cards.map(selected=>({...selected,localizations:localizations.filter(l=>l.cid===selected.cid),rarities,printings:printings.filter(p=>p.cid===selected.cid),
      variants:variants.filter(v=>v.cid===selected.cid),artworks:artworks.filter(a=>a.cid===selected.cid)}));
  }
  async function card(cid, locale = 'ko') {
    if (!id(cid) || BigInt(cid)>2147483647n || !locales.includes(locale)) throw fail('INVALID_QUERY');
    const cards = (await catalog(cid, locale)).filter(c=>c.cid===cid);
    if (!cards.length) throw fail('NOT_FOUND',404);
    return (await details(cards,locale))[0];
  }
  return card;
};
