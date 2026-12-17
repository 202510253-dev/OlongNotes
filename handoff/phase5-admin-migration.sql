-- =========================================================
-- OlongNotes — Phase 5 admin migration (idempotent, transactional)
-- Run in the Supabase SQL editor.
--
-- NOT a bootstrap script: public.reports and public.users must already
-- exist. Do not run this on the live project without a backup.
--
-- Checked 2026-12-17 against the live project (through PostgREST):
--   * reports.resolved_by (bigint, FK -> users.id) already exists
--   * reports.resolved_at (timestamptz) already exists
-- The allowed values of the reports.status CHECK constraint cannot be
-- read through PostgREST. This script normalizes it to the three values
-- the admin endpoints use: pending, resolved, dismissed.
--
-- Safe to run more than once. Everything runs in one transaction: if a
-- step fails (for example an existing row has an unexpected status),
-- the transaction rolls back and the old constraint remains.
-- =========================================================

BEGIN;

-- 0. Refuse to proceed if any existing non-null status is outside the
--    allowed set. The RAISE rolls the transaction back and keeps the
--    old CHECK constraint.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.reports
    WHERE status IS NOT NULL
      AND status NOT IN ('pending', 'resolved', 'dismissed')
  ) THEN
    RAISE EXCEPTION 'public.reports has status values outside pending/resolved/dismissed; fix them before running this migration.';
  END IF;
END $$;

-- 1. Resolver audit columns (no-op when they already exist).
ALTER TABLE public.reports
  ADD COLUMN IF NOT EXISTS resolved_by bigint REFERENCES public.users(id);

ALTER TABLE public.reports
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz;

-- 2. Normalize the status CHECK constraint to allow only
--    pending / resolved / dismissed. Drop the known constraint name
--    first, then any other status-only CHECK on reports. Checks that
--    mention other columns are left alone.
ALTER TABLE public.reports
  DROP CONSTRAINT IF EXISTS reports_status_check;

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
      AND pg_get_constraintdef(oid) !~* '(target_type|target_id|reporter_id|reason|resolved_by|resolved_at|created_at)'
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

COMMIT;
