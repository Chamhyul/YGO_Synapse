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
  where ($3::integer=0 or c.cid>$3::integer) and ($1='' or c.cid::text=$1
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
      '4007', '04007', 'qcac', '1-00', '.*', '[', '없는표본', '竜', 'blue-eyes', '백룡-KR021',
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

test('한글 일반 검색은 인쇄를 한 번만 조회하고 번호만 일치하는 카드도 중복 없이 반환한다', async t => {
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname, 'database-test');
  assert.equal(url.pathname, '/demo_synapse_transition_test');
  const pool = new Pool({connectionString:url.href});
  t.after(() => pool.end());
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query("update catalog.card_printings set number='시험-01' where number in ('PC1-001','QCAC-KR021')");
    await client.query('set local role synapse_transition_api');
    const repo = createRepository({pool:{query(sql, args) {
      assert.equal(sql.match(/catalog\.card_printings\b/g)?.length, 1);
      return client.query(sql, args);
    }}});
    const first = await repo.search('시 험', 'ko', '0', 1);
    assert.equal(first.next, '4007');
    const second = await repo.search('시험', 'ko', first.next, 1);
    assert.equal(second.next, null);
    assert.deepEqual([...first.cards,...second.cards].map(c => [c.cid,c.matchedNumbers]),
      [['4007',['시험-01']],['4499',['시험-01']]]);
  } finally {
    await client.query('rollback');
    client.release();
  }
});

test('비활성 전용 인쇄는 검색·자동완성에 없고 과거 보유 상세에는 남는다', async () => {
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL);
  assert.equal(url.hostname,'database-test');
  assert.equal(url.pathname,'/demo_synapse_transition_test');
  const pool = new Pool({connectionString:url.href});
  const client = await pool.connect();
  try {
    await client.query('begin');
    // 같은 번호의 수록처가 두 곳인 카드, 한 인쇄 안에 판본이 여러 개인 카드를 함께 검사한다.
    await client.query(`update catalog.printing_variants v set is_active=false
      from catalog.card_printings p where v.printing_id=p.id and (
        p.number='LART-KR039' or (p.number='PC1-001' and p.pid='141402001')
        or (p.number='QCAC-KR021' and v.rarity_id=3))`);
    await client.query('set local role synapse_transition_api');
    const repo=createRepository({pool:client});
    const stale='LART-KR039';
    for (const q of [stale,'lar','l','-kr039','9']) {
      for (const opts of [{},{autocomplete:true},{autocomplete:true,field:'number',view:'suggestions'}]) {
        const {cards}=await repo.search(q,'ko','0',100,opts);
        assert.ok(cards.every(c=>!c.matchedNumbers.includes(stale)));
        if(q===stale)assert.equal(cards.length,0);
      }
      for (const field of [undefined,'number']) {
        const {suggestions}=await repo.search(q,'ko','0',25,{autocomplete:true,field,view:'candidates'});
        assert.ok(!suggestions.some(s=>s.value===stale));
      }
    }
    const byNumber=q=>repo.search(q,'ko','0',10,{autocomplete:true,field:'number',view:'number-cards'});
    assert.deepEqual((await byNumber(stale)).cards,[]);
    assert.deepEqual((await byNumber('PC1-001')).cards.map(c=>c.cid),['4499']);
    assert.deepEqual((await byNumber('QCAC-KR021')).cards.map(c=>c.cid),['4007']);
    assert.deepEqual(await repo.catalog(stale),[]);
    assert.equal((await repo.card('4538')).printings.some(p=>p.number===stale),false);
    const old=await repo.registrationCards({cids:['4538'],includeDetails:true,inventoryOnly:true});
    assert.equal(old.cards[0].printings.some(p=>p.number===stale),true);
  } finally {
    await client.query('rollback');
    client.release();
    await pool.end();
  }
});
