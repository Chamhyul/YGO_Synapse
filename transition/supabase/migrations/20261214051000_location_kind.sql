ALTER TABLE app.storage_locations ADD COLUMN IF NOT EXISTS is_deck boolean NOT NULL DEFAULT false;
