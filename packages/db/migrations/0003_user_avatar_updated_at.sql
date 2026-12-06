-- Migración 0003 (D1 / SQLite · ADR 0015, Issue #330): marca temporal del avatar privado en R2 para invalidación de caché.
-- Reversión (SQLite): ALTER TABLE user DROP COLUMN avatar_updated_at;
ALTER TABLE user ADD COLUMN avatar_updated_at TEXT;
