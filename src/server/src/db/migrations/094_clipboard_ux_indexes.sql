-- 094: UX modernization list / search / incremental sync indexes and updated_at maintenance
-- Idempotent: safe to run multiple times; tracked by full filename in schema_migrations (migrate.js).

-- 0) Column prerequisites: archived lives in migrate.js postMigrations which run AFTER .sql files,
--    so ensure both columns exist here first (fresh database safety).
ALTER TABLE clipboard_items ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE clipboard_items ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();

-- 1) Composite index aligned with main list filters and ORDER BY:
--    WHERE user_id = $1 AND archived = FALSE
--    ORDER BY (COALESCE(metadata->>'pinned', 'false'))::boolean DESC, created_at DESC, id DESC
CREATE INDEX IF NOT EXISTS idx_clipboard_items_user_archived_pinned_created
  ON clipboard_items (
    user_id,
    archived,
    ((COALESCE(metadata->>'pinned', 'false'))::boolean) DESC,
    created_at DESC,
    id DESC
  );

-- 2) Incremental sync (updated_at > since) supporting index
CREATE INDEX IF NOT EXISTS idx_clipboard_items_user_updated_at
  ON clipboard_items (user_id, updated_at);

-- 3) pg_trgm extension + trigram indexes. Permission or privilege failures must warn, never abort migration.
DO $$
BEGIN
  BEGIN
    EXECUTE 'CREATE EXTENSION IF NOT EXISTS pg_trgm';
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '094: CREATE EXTENSION pg_trgm failed (non-fatal): %', SQLERRM;
  END;

  BEGIN
    CREATE INDEX IF NOT EXISTS idx_clipboard_items_content_preview_trgm
      ON clipboard_items USING GIN (content_preview gin_trgm_ops);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '094: content_preview trigram index failed (non-fatal): %', SQLERRM;
  END;

  BEGIN
    CREATE INDEX IF NOT EXISTS idx_clipboard_items_ocr_text_trgm
      ON clipboard_items USING GIN (ocr_text gin_trgm_ops);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '094: ocr_text trigram index failed (non-fatal): %', SQLERRM;
  END;
END $$;

-- 4) Keep updated_at fresh on every UPDATE so /api/clipboard/changes captures favorite/sensitive/archive changes.
CREATE OR REPLACE FUNCTION fn_clipboard_items_touch_updated_at()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_clipboard_items_touch_updated_at ON clipboard_items;
CREATE TRIGGER trg_clipboard_items_touch_updated_at
  BEFORE UPDATE ON clipboard_items
  FOR EACH ROW EXECUTE FUNCTION fn_clipboard_items_touch_updated_at();
