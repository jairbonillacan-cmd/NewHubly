-- Migración 0008 (D1 / SQLite · PRD Módulo 2.4, Issue #387): marca temporal de onboarding completado o descartado por usuario.
-- Reversión (SQLite): ALTER TABLE user_preferences DROP COLUMN onboarding_completed_at;
ALTER TABLE user_preferences ADD COLUMN onboarding_completed_at TEXT CHECK (onboarding_completed_at IS NULL OR length(trim(onboarding_completed_at)) > 0);
