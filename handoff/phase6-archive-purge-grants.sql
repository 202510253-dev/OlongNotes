-- =========================================================
-- OlongNotes - Phase 6 archive purge grants
-- Run after handoff/phase6-archive-migration.sql.
-- Allows service_role to clean up question_tags rows during
-- permanent question purge in the admin Archive tab.
-- =========================================================

BEGIN;

GRANT SELECT, DELETE ON public.question_tags TO service_role;

COMMIT;
