BEGIN;
DO $$ BEGIN
  IF current_database() <> 'demo_synapse_transition_test' THEN RAISE EXCEPTION 'LOCAL_DATABASE_REQUIRED'; END IF;
END $$;
DELETE FROM catalog.printing_variants v USING catalog.card_printings p
 WHERE v.printing_id=p.id AND (p.cid IN (990001,990002,990003) OR p.cid BETWEEN 100001 AND 102500);
DELETE FROM catalog.card_printings WHERE cid IN (990001,990002,990003) OR cid BETWEEN 100001 AND 102500;
DELETE FROM catalog.pack_cards WHERE pid LIKE 'detail-%';
DELETE FROM catalog.packs WHERE pid LIKE 'detail-%';
DELETE FROM catalog.artwork_sources WHERE cid IN (990001,990002,990003);
DELETE FROM catalog.artworks WHERE cid IN (990001,990002,990003);
DELETE FROM catalog.card_localizations WHERE cid IN (990001,990002,990003) OR cid BETWEEN 100001 AND 102500;
DELETE FROM catalog.cards WHERE cid IN (990001,990002,990003) OR cid BETWEEN 100001 AND 102500;
DELETE FROM catalog.rarity_labels l USING catalog.rarities r WHERE l.rarity_id=r.id AND r.display_code LIKE 'DETAIL-%';
DELETE FROM catalog.rarities WHERE display_code LIKE 'DETAIL-%';
ANALYZE catalog.cards;
ANALYZE catalog.card_localizations;
ANALYZE catalog.card_printings;
ANALYZE catalog.printing_variants;
COMMIT;
