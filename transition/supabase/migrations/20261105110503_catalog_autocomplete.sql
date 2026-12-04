-- Prefixes distinguish literal characters, Hangul initials and open syllables.
-- Each indexed key covers one character or two adjacent characters.
CREATE FUNCTION catalog.autocomplete_keys(value text, hangul boolean)
RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  WITH characters AS (
    SELECT substr(value, pos, 1) AS letter, pos
    FROM generate_series(1, char_length(value)) AS pos
  ), tokens AS MATERIALIZED (
    SELECT pos, 'e' || letter AS token FROM characters
    UNION ALL
    SELECT pos, 'i' || substr('ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ', (ascii(letter) - 44032) / 588 + 1, 1)
    FROM characters WHERE hangul AND ascii(letter) BETWEEN 44032 AND 55203
    UNION ALL
    SELECT pos, 'f' || chr(ascii(letter) - (ascii(letter) - 44032) % 28)
    FROM characters WHERE hangul AND ascii(letter) BETWEEN 44032 AND 55203
  )
  SELECT ARRAY(
    SELECT token FROM tokens
    UNION
    SELECT left_token.token || right_token.token
    FROM tokens left_token JOIN tokens right_token ON right_token.pos = left_token.pos + 1
  );
$$;

REVOKE EXECUTE ON FUNCTION catalog.autocomplete_keys(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.autocomplete_keys(text, boolean)
  TO synapse_transition_api, synapse_transition_crawler;

-- Expression indexes track inserts, edits and deletes in the same transaction.
CREATE INDEX card_localizations_autocomplete ON catalog.card_localizations USING gin
  (catalog.autocomplete_keys(lower(regexp_replace(name, '[[:space:]]', '', 'g')), true));
CREATE INDEX card_printings_autocomplete ON catalog.card_printings USING gin
  (catalog.autocomplete_keys(lower(number), false)) WHERE number IS NOT NULL;
CREATE INDEX card_printings_cid_number ON catalog.card_printings (cid, number) WHERE number IS NOT NULL;
