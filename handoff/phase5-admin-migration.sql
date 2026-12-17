-- =========================================================
-- OlongNotes — Phase 5 admin migration (idempotent)
-- Run in the Supabase SQL editor. Safe to run more than once.
--
-- Checked 2026-12-17 against the live project (through PostgREST):
--   * reports.resolved_by (bigint, FK -> users.id) already exists
--   * reports.resolved_at (timestamptz) already exists
-- The allowed values of the reports.status CHECK constraint cannot be
-- read through PostgREST. This script normalizes it to the three values
-- the admin endpoints use: pending, resolved, dismissed.
-- =========================================================

-- 1. Resolver audit columns (no-op when they already exist).
ALTER TABLE public.reports
  ADD COLUMN IF NOT EXISTS resolved_by bigint REFERENCES public.users(id);

ALTER TABLE public.reports
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz;

-- 2. Normalize the status CHECK constraint to allow only
--    pending / resolved / dismissed. Drops any existing CHECK on
--    reports that mentions "status" first, so the script can re-run.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.reports'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.reports DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.reports
  ADD CONSTRAINT reports_status_check
  CHECK (status IN ('pending', 'resolved', 'dismissed'));

-- 3. Make sure the status column has a default.
ALTER TABLE public.reports
  ALTER COLUMN status SET DEFAULT 'pending';
