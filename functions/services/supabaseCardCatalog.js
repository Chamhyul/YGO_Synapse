'use strict';

const { Pool } = require('pg');
const { isCatalogCid } = require('./publicCardContract');
const unavailable = () => Object.assign(Error('CARD_READ_UNAVAILABLE'), {status:503,code:'CARD_READ_UNAVAILABLE'});
const locales = ['ko','ja','ae','cn','en','de','fr','it','es','pt'];
const normalize = value => value.replace(/[\u200B-\u200D\uFEFF]/g,'').replace(/\s+/g,' ').trim().normalize('NFC');

function selected(env = process.env) {
  const backend = env.CARD_CATALOG_BACKEND || 'legacy';
  if (backend === 'legacy' && !env.CARD_CATALOG_SUPABASE_URL) return false;
  if (backend !== 'supabase') throw unavailable();
  return true;
}
function configuration(env = process.env) {
  if (!selected(env) || !env.K_SERVICE || !env.K_REVISION || env.GOOGLE_APPLICATION_CREDENTIALS
      || Object.entries(env).some(([key,value])=>key.includes('EMULATOR') && value)) throw unavailable();
  const ref = env.SUPABASE_PROJECT_REF;
  let url;
  try { url = new URL(env.CARD_CATALOG_SUPABASE_URL); } catch (_) { throw unavailable(); }
  const role = 'synapse_catalog_reader_api';
  const direct = url.hostname === `db.${ref}.supabase.co` && url.username === role;
  const pooled = url.hostname.endsWith('.pooler.supabase.com') && url.username === `${role}.${ref}`;
  if (!/^[a-z0-9]{20}$/.test(ref || '') || (!direct && !pooled) || !['postgres:','postgresql:'].includes(url.protocol)
      || url.pathname !== '/postgres' || url.searchParams.size !== 1 || url.searchParams.get('sslmode') !== 'verify-full'
      || url.hash) throw unavailable();
  return {databaseUrl:url.href};
}

// 기존 공개 카드 응답만 구성한다. 사용자 테이블이나 임의 SQL은 입력으로 받지 않는다.
function createCatalogReader(pool) {
  async function manifest() {
    const client=await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const {rows:[role]}=await client.query(`select current_user='synapse_catalog_reader_api'
        and not rolsuper and not rolbypassrls as allowed from pg_roles where rolname=current_user`);
      if(role?.allowed!==true)throw unavailable();
      const {rows:names}=await client.query(`select cid::text,name from catalog.card_localizations
        order by cid,array_position(ARRAY['ko','ja','ae','cn','en','de','fr','it','es','pt']::text[],locale)`);
      const {rows:numbers}=await client.query(`select distinct p.number from catalog.card_printings p
        where p.number is not null and exists(select from catalog.printing_variants v
          where v.printing_id=p.id and v.is_active) order by p.number`);
      const {rows:[count]}=await client.query('select count(*)::int as total from catalog.cards');
      await client.query('COMMIT');
      const cids=Object.create(null);
      for(const row of names){cids[row.cid] ||= {names:[]};const value=normalize(row.name);if(value&&!cids[row.cid].names.includes(value))cids[row.cid].names.push(value);}
      return {names:[...new Set(names.map(row=>normalize(row.name)).filter(n=>n&&!n.startsWith('##')))].sort(),
        numbers:[...new Set(numbers.map(row=>row.number.trim().toUpperCase()).filter(n=>n&&!n.startsWith('##')))].sort(),cids,totalCards:count.total};
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }
  async function readCards(input) {
    const batch = Array.isArray(input?.cids);
    const query = !batch && ['names','numbers'].includes(input?.field)
      && typeof input.value === 'string' && input.value.length > 0 && input.value.length <= 200;
    if (!batch && !query || batch && (input.cids.length > 100 || input.cids.some(cid=>typeof cid !== 'string' || !/^-?[1-9]\d{0,9}$/.test(cid)))) throw unavailable();
    const limit = input.limit ?? 101;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 101) throw unavailable();
    // 기존 호환 조회에서는 정수 범위 밖의 10자리 CID를 미발견으로 처리한다.
    const ids = batch ? [...new Set(input.cids)].filter(isCatalogCid) : null;
    if (batch && !ids.length) return [];
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const {rows:[role]} = await client.query(`select current_user='synapse_catalog_reader_api'
        and not rolsuper and not rolbypassrls as allowed from pg_roles where rolname=current_user`);
      if (role?.allowed !== true) throw unavailable();
      const condition = batch ? 'c.cid=any($1::integer[])' : input.field === 'names'
        ? `exists(select 1 from catalog.card_localizations n where n.cid=c.cid
            and trim(regexp_replace(translate(normalize(n.name,NFC),'​‌‍﻿',''),'[[:space:]]+',' ','g'))=$1)`
        : `exists(select from catalog.card_printings p join catalog.printing_variants v on v.printing_id=p.id
            where p.cid=c.cid and upper(p.number)=$1 and v.is_active)`;
      const value = batch ? ids : input.field === 'names' ? normalize(input.value) : input.value.trim().toUpperCase();
      const {rows:cards} = await client.query(`select c.cid::text,c.card_type,c.properties,c.lv,c.attribute,c.race,
        c.atk,c.def,c.pendulum_scale from catalog.cards c where ${condition} order by c.cid limit $2`,[value,limit]);
      const cids = cards.map(card=>card.cid);
      const {rows:translations} = await client.query(`select cid::text,locale,name,card_text,pendulum_text
        from catalog.card_localizations where cid=any($1::integer[]) order by cid,locale`,[cids]);
      const {rows:artworks} = await client.query(`select cid::text,locale,coalesce(display_ciid,official_ciid) as ciid from catalog.artwork_sources
        where cid=any($1::integer[]) order by cid,locale,ciid`,[cids]);
      const {rows:printings} = await client.query(`select p.cid::text,p.locale,p.number,pk.name as pack_name,
        coalesce(l.label,r.display_code) as rarity from catalog.card_printings p
        join catalog.packs pk on pk.pid=p.pid and pk.locale=p.locale
        join catalog.printing_variants v on v.printing_id=p.id and v.is_active
        left join catalog.rarities r on r.id=v.rarity_id
        left join catalog.rarity_labels l on l.rarity_id=r.id and l.locale=p.locale and l.is_preferred
        where p.cid=any($1::integer[]) order by p.cid,p.locale,p.id,r.sort_order,r.id`,[cids]);
      const result = cards.map(card=>{
        const info = {};
        for (const key of ['card_type','properties','lv','attribute','race','atk','def','pendulum_scale']) {
          if (card[key] !== null) info[key] = ['atk','def','pendulum_scale'].includes(key) && card[key] === -1 ? '?' : card[key];
        }
        for (const locale of locales) {
          const translation = translations.find(t=>t.cid===card.cid && t.locale===locale);
          if (!translation) continue;
          const ciid = [...new Set(artworks.filter(a=>a.cid===card.cid && a.locale===locale).map(a=>a.ciid))];
          const packs = Object.create(null);
          for (const printing of printings.filter(p=>p.cid===card.cid && p.locale===locale && p.number !== null)) {
            packs[printing.number] ||= [printing.pack_name];
            if (printing.rarity && !packs[printing.number].slice(1).includes(printing.rarity)) packs[printing.number].push(printing.rarity);
          }
          info[locale] = {name:translation.name,ciid:ciid.length?ciid:null,packs,
            text:translation.card_text ?? '',text_pen:translation.pendulum_text ?? ''};
        }
        return {cid:card.cid,data:{info,names:[...new Set(locales.flatMap(locale=>info[locale]?[normalize(info[locale].name)]:[]))],
          numbers:[...new Set(printings.filter(p=>p.cid===card.cid && p.number!==null).map(p=>p.number.toUpperCase()))]}};
      });
      await client.query('COMMIT');
      if (batch) { const byId=new Map(result.map(card=>[card.cid,card])); return ids.map(cid=>byId.get(cid)).filter(Boolean); }
      return result;
    } catch (error) { await client.query('ROLLBACK').catch(()=>{}); throw error; }
    finally { client.release(); }
  }
  return {readCards,manifest};
}
let current;
function getCatalogReader(env = process.env) {
  const config = configuration(env);
  if (current && current.databaseUrl !== config.databaseUrl) throw unavailable();
  if (!current) {
    const pool = new Pool({connectionString:config.databaseUrl,max:4,connectionTimeoutMillis:5000,statement_timeout:10000});
    pool.on('error',()=>{});
    current = {...config,...createCatalogReader(pool)};
  }
  return current;
}
module.exports = {selected,configuration,createCatalogReader,getCatalogReader};
