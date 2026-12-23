BEGIN;
-- 보유 여부와 무관한 공개 수록·레어도만 저장한다. 변경과 같은 트랜잭션에서 대기 키를 기록한다.
CREATE TABLE catalog.login_pending_v1 (
  kind text NOT NULL, key text NOT NULL, locale text NOT NULL, PRIMARY KEY(kind,key,locale)
);
CREATE TABLE catalog.login_printings_v1 (
  id bigint PRIMARY KEY, pid text NOT NULL, locale text NOT NULL, payload json NOT NULL
);
CREATE INDEX login_printings_pack ON catalog.login_printings_v1(pid,locale);
CREATE TABLE catalog.login_rarities_v1 (
  id integer PRIMARY KEY, sort_order integer NOT NULL, payload json NOT NULL
);
DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['login_pending_v1','login_printings_v1','login_rarities_v1'] LOOP
    EXECUTE format('ALTER TABLE catalog.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON catalog.%I FROM PUBLIC, synapse_transition_crawler',t);
    FOREACH r IN ARRAY ARRAY['synapse_transition_api','synapse_transition_prod'] LOOP
      IF to_regrole(r) IS NOT NULL THEN
        EXECUTE format('REVOKE ALL ON catalog.%I FROM %I',t,r);
        EXECUTE format('GRANT SELECT ON catalog.%I TO %I',t,r);
        EXECUTE format('CREATE POLICY %I ON catalog.%I FOR SELECT TO %I USING (true)',r,t,r);
      END IF;
    END LOOP;
  END LOOP;
END $$;

CREATE FUNCTION catalog.queue_login_detail_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE k text; l text; old_k text; old_l text;
BEGIN
  IF TG_ARGV[0]='pack' THEN
    IF TG_OP<>'INSERT' THEN old_k:=OLD.pid; old_l:=OLD.locale; END IF;
    IF TG_OP<>'DELETE' THEN k:=NEW.pid; l:=NEW.locale; END IF;
  ELSE
    old_l:=''; l:='';
    IF TG_TABLE_NAME='rarities' THEN
      IF TG_OP<>'INSERT' THEN old_k:=OLD.id::text; END IF;
      IF TG_OP<>'DELETE' THEN k:=NEW.id::text; END IF;
    ELSE
      IF TG_OP<>'INSERT' THEN old_k:=OLD.rarity_id::text; END IF;
      IF TG_OP<>'DELETE' THEN k:=NEW.rarity_id::text; END IF;
    END IF;
  END IF;
  -- 충돌 시 값은 쓰지 않아도 행 잠금은 유지해 변경 커밋 전의 재생성을 막는다.
  INSERT INTO catalog.login_pending_v1
    SELECT DISTINCT TG_ARGV[0],id,lang FROM (VALUES(old_k,old_l),(k,l)) x(id,lang)
    WHERE id IS NOT NULL ORDER BY 2,3 ON CONFLICT(kind,key,locale) DO UPDATE SET key=excluded.key WHERE false;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION catalog.queue_login_detail_v1() FROM PUBLIC;
CREATE TRIGGER login_pack_change AFTER INSERT OR DELETE OR UPDATE OF pid,locale,name,reported_card_count ON catalog.packs
 FOR EACH ROW EXECUTE FUNCTION catalog.queue_login_detail_v1('pack');
CREATE TRIGGER login_printing_change AFTER INSERT OR DELETE OR UPDATE OF id,pid,locale,cid,number,number_status ON catalog.card_printings
 FOR EACH ROW EXECUTE FUNCTION catalog.queue_login_detail_v1('pack');
CREATE TRIGGER login_rarity_change AFTER INSERT OR DELETE OR UPDATE OF id,display_code,sort_order ON catalog.rarities
 FOR EACH ROW EXECUTE FUNCTION catalog.queue_login_detail_v1('rarity');
CREATE TRIGGER login_label_change AFTER INSERT OR DELETE OR UPDATE ON catalog.rarity_labels
 FOR EACH ROW EXECUTE FUNCTION catalog.queue_login_detail_v1('rarity');

-- 대기 행을 먼저 삭제해 동시 변경은 완료 뒤 다시 등록되게 한다.
CREATE FUNCTION catalog.refresh_login_details_v1() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE done integer:=0; task record;
BEGIN
  FOR task IN DELETE FROM catalog.login_pending_v1 WHERE (kind,key,locale) IN
    (SELECT kind,key,locale FROM catalog.login_pending_v1 ORDER BY kind,key,locale LIMIT 32 FOR UPDATE SKIP LOCKED)
    RETURNING kind,key,locale
  LOOP
    IF task.kind='pack' THEN
      DELETE FROM catalog.login_printings_v1 WHERE pid=task.key AND locale=task.locale;
      INSERT INTO catalog.login_printings_v1
        SELECT p.id,p.pid,p.locale,json_build_array(p.cid::text,p.id::text,p.pid,p.locale,p.number,p.number_status,pk.name,pk.reported_card_count)
        FROM catalog.card_printings p JOIN catalog.packs pk USING(pid,locale)
        WHERE p.pid=task.key AND p.locale=task.locale
        ON CONFLICT(id) DO UPDATE SET pid=excluded.pid,locale=excluded.locale,payload=excluded.payload;
    ELSE
      DELETE FROM catalog.login_rarities_v1 WHERE id=task.key::integer;
      INSERT INTO catalog.login_rarities_v1
        SELECT r.id,r.sort_order,json_build_array(r.id::text,r.display_code,r.sort_order,
          coalesce(jsonb_object_agg(l.locale,l.label) FILTER(WHERE l.label IS NOT NULL),'{}'),
          coalesce(jsonb_object_agg(l.locale,l.display_code) FILTER(WHERE l.display_code IS NOT NULL),'{}'))
        FROM catalog.rarities r LEFT JOIN catalog.rarity_labels l ON l.rarity_id=r.id AND l.is_preferred
        WHERE r.id=task.key::integer GROUP BY r.id;
    END IF;
    done:=done+1;
  END LOOP;
  RETURN done;
END $$;
REVOKE ALL ON FUNCTION catalog.refresh_login_details_v1() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.refresh_login_details_v1() TO synapse_transition_crawler;
INSERT INTO catalog.login_pending_v1 SELECT 'pack',pid,locale FROM catalog.packs
 UNION ALL SELECT 'rarity',id::text,'' FROM catalog.rarities;
COMMIT;
