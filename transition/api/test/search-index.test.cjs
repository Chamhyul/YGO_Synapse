'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createRepository } = require('../repository.cjs');

// 후보 인덱스를 쓰지 않는 기존 전체 검색을 기준으로 필드·정렬·커서를 대조한다.
const referenceSql = `select c.cid::text,coalesce(l.name,fallback.name) as name,c.card_type as type,
  c.atk,c.def,c.properties,c.lv,c.attribute,c.race,c.pendulum_scale as "pendulumScale",c.revision::text,
  (select jsonb_agg(jsonb_build_object('locale',n.locale,'name',n.name) order by n.locale) from catalog.card_localizations n where n.cid=c.cid) as localizations,
  array(select n.name from catalog.card_localizations n where n.cid=c.cid and ($1='' or lower(regexp_replace(n.name,'[[:space:]]','','g')) ~ $5) order by n.locale) as "matchedNames",
  array(select distinct p.number from catalog.card_printings p where p.cid=c.cid and p.number is not null and $1<>'' and position($1 in lower(p.number))>0 order by p.number) as "matchedNumbers"
  from catalog.cards c
  left join catalog.card_localizations l on l.cid=c.cid and l.locale=$2
  left join lateral(select name from catalog.card_localizations where cid=c.cid order by locale limit 1) fallback on true
  where c.cid>$3::integer and ($1='' or c.cid::text=$1
    or exists(select from catalog.card_localizations n where n.cid=c.cid and lower(regexp_replace(n.name,'[[:space:]]','','g')) ~ $5)
    or exists(select from catalog.card_printings p where p.cid=c.cid and position($1 in lower(p.number))>0))
  order by c.cid limit $4`;

test('일반 검색은 기존 전체 검색과 초성·중간 번호·언어·정렬·모든 커서 응답이 같다', async t => {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, 'database-test'); assert.equal(url.pathname, '/demo_synapse_transition_test');
  assert.equal(url.username, 'synapse_transition_api');
  const pool = new Pool({ connectionString: url.href }); t.after(() => pool.end());
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const repository = createRepository({ pool: client });
    let comparisons = 0;
    for (const locale of ['ko', 'ja', 'en']) for (const q of [
      '', '푸', '푸른', '푸른누', 'ㄴㄴ', 'ㅍㄹㄴㅇㅂㄹ', 'ㅍ른누', '눈 의 백룡',
      '4007', '04007', 'qcac', '1-00', '.*', '[', '없는표본', '竜', 'blue-eyes',
    ]) {
      let after = '0';
      do {
        let parameters;
        await createRepository({ pool: { query: async (_sql, args) => { parameters = args; return { rows: [] }; } } }).search(q, locale, after, 2);
        const { rows } = await client.query(referenceSql, parameters.slice(0, 5));
        const cards = rows.slice(0, 2), next = rows.length > 2 ? cards.at(-1).cid : null;
        assert.deepEqual(await repository.search(q, locale, after, 2), { cards, next }, JSON.stringify({ q, locale, after }));
        comparisons++; after = next;
      } while (after);
    }
    t.diagnostic(JSON.stringify({ referenceComparisons: comparisons, role: url.username }));
    await client.query('ROLLBACK');
  } finally { await client.query('ROLLBACK').catch(() => {}); client.release(); }
});
