-- =========================================================
-- OlongNotes - Phase 6 archive question_tags grants
-- Run after handoff/phase6-archive-migration.sql.
-- Allows service_role to insert question_tags rows when creating
-- tagged questions and clean them up during permanent question purge
-- in the admin Archive tab.
-- =========================================================

BEGIN;

GRANT SELECT, INSERT, DELETE ON public.question_tags TO service_role;

COMMIT;
