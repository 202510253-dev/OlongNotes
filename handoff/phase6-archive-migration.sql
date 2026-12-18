-- Phase 6 archive migration
BEGIN;
ALTER TABLE public.notes ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.notes ADD COLUMN IF NOT EXISTS archived_by bigint REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS archived_by bigint REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE public.answers ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.answers ADD COLUMN IF NOT EXISTS archived_by bigint REFERENCES public.users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS notes_archived_at_idx ON public.notes (archived_at) WHERE archived_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS questions_archived_at_idx ON public.questions (archived_at) WHERE archived_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS answers_archived_at_idx ON public.answers (archived_at) WHERE archived_at IS NOT NULL;
COMMIT;
