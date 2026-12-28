-- 013 (Dec 28 2026): drop autocomplete_cache.
-- It held Google Places results (names, coordinates); Google's terms allow storing the place ID only.
-- The search box now memoises results in Lambda memory for 10 minutes and never writes them to the DB.
-- Applied automatically: recommendations runs this once per container (dropOldAutocompleteCache).
-- Rollback: none needed. The table is not read anywhere; recreating it would only store Google content again.
DROP TABLE IF EXISTS autocomplete_cache;
