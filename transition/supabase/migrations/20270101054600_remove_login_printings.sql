BEGIN;
SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '5s';

-- 사용 중인 원본에 잠금 대기열을 만들지 않는다. 충돌 시 전체 작업을 취소한다.
LOCK TABLE catalog.packs, catalog.card_printings IN ACCESS EXCLUSIVE MODE NOWAIT;
LOCK TABLE catalog.login_pending_v1 IN SHARE ROW EXCLUSIVE MODE NOWAIT;
LOCK TABLE catalog.login_printings_v1 IN ACCESS EXCLUSIVE MODE NOWAIT;

-- 번호 중복 집계용 login_number_change는 계속 사용한다.
DROP TRIGGER login_pack_change ON catalog.packs;
DROP TRIGGER login_printing_change ON catalog.card_printings;
DELETE FROM catalog.login_pending_v1 WHERE kind='pack';

CREATE OR REPLACE FUNCTION catalog.queue_login_detail_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE k text; old_k text;
BEGIN
  IF TG_TABLE_NAME='rarities' THEN
    IF TG_OP<>'INSERT' THEN old_k:=OLD.id::text; END IF;
    IF TG_OP<>'DELETE' THEN k:=NEW.id::text; END IF;
  ELSE
    IF TG_OP<>'INSERT' THEN old_k:=OLD.rarity_id::text; END IF;
    IF TG_OP<>'DELETE' THEN k:=NEW.rarity_id::text; END IF;
  END IF;
  -- 기존 키도 잠가 변경 커밋 직전의 재생성을 막는다.
  INSERT INTO catalog.login_pending_v1(kind,key,locale)
    SELECT DISTINCT 'rarity',id,'' FROM (VALUES(old_k),(k)) x(id)
    WHERE id IS NOT NULL ORDER BY 2
    ON CONFLICT(kind,key,locale) DO UPDATE SET key=excluded.key WHERE false;
  RETURN NULL;
END $$;

-- 자동 수집기의 호출 규약과 기존 실행 권한을 유지한다.
CREATE OR REPLACE FUNCTION catalog.refresh_login_details_v1() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE done integer:=0; task record;
BEGIN
  FOR task IN DELETE FROM catalog.login_pending_v1 WHERE (kind,key,locale) IN
    (SELECT kind,key,locale FROM catalog.login_pending_v1 WHERE kind='rarity'
     ORDER BY key,locale LIMIT 32 FOR UPDATE SKIP LOCKED)
    RETURNING key
  LOOP
    DELETE FROM catalog.login_rarities_v1 WHERE id=task.key::integer;
    INSERT INTO catalog.login_rarities_v1
      SELECT r.id,r.sort_order,json_build_array(r.id::text,r.display_code,r.sort_order,
        coalesce(jsonb_object_agg(l.locale,l.label) FILTER(WHERE l.label IS NOT NULL),'{}'),
        coalesce(jsonb_object_agg(l.locale,l.display_code) FILTER(WHERE l.display_code IS NOT NULL),'{}'))
      FROM catalog.rarities r LEFT JOIN catalog.rarity_labels l ON l.rarity_id=r.id AND l.is_preferred
      WHERE r.id=task.key::integer GROUP BY r.id;
    done:=done+1;
  END LOOP;
  RETURN done;
END $$;

DROP TABLE catalog.login_printings_v1 RESTRICT;
COMMIT;
