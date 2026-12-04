CREATE INDEX printings_pack_cid ON catalog.card_printings(pid,locale,cid);
CREATE POLICY corrections_no_api_access ON catalog.catalog_corrections TO synapse_transition_api USING (false) WITH CHECK (false);
