-- =========================================================
-- OlongNotes - Phase 6 archive counter migration
-- Run after handoff/phase6-archive-migration.sql.
-- Makes questions.answers_count count non-archived answers.
-- =========================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.update_question_answers_count()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.archived_at IS NULL THEN
      UPDATE public.questions
      SET answers_count = answers_count + 1
      WHERE id = NEW.question_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.archived_at IS NULL THEN
      UPDATE public.questions
      SET answers_count = GREATEST(answers_count - 1, 0),
          status = CASE
            WHEN OLD.is_accepted THEN
              CASE WHEN EXISTS (
                SELECT 1 FROM public.answers
                WHERE question_id = OLD.question_id
                  AND is_accepted = TRUE
                  AND archived_at IS NULL
                  AND id <> OLD.id
              ) THEN 'answered' ELSE 'unanswered' END
            ELSE status
          END
      WHERE id = OLD.question_id;
    ELSIF OLD.is_accepted THEN
      UPDATE public.questions
      SET status = CASE WHEN EXISTS (
        SELECT 1 FROM public.answers
        WHERE question_id = OLD.question_id
          AND is_accepted = TRUE
          AND archived_at IS NULL
      ) THEN 'answered' ELSE 'unanswered' END
      WHERE id = OLD.question_id;
    END IF;
    RETURN OLD;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
      UPDATE public.questions
      SET answers_count = GREATEST(answers_count - 1, 0),
          status = CASE
            WHEN OLD.is_accepted THEN
              CASE WHEN EXISTS (
                SELECT 1 FROM public.answers
                WHERE question_id = NEW.question_id
                  AND is_accepted = TRUE
                  AND archived_at IS NULL
                  AND id <> NEW.id
              ) THEN 'answered' ELSE 'unanswered' END
            ELSE status
          END
      WHERE id = NEW.question_id;
    ELSIF OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN
      UPDATE public.questions
      SET answers_count = answers_count + 1,
          status = CASE
            WHEN NEW.is_accepted THEN 'answered'
            ELSE status
          END
      WHERE id = NEW.question_id;
    END IF;
    RETURN NEW;
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS question_answers_count_trigger ON public.answers;
CREATE TRIGGER question_answers_count_trigger
AFTER INSERT OR UPDATE OF archived_at OR DELETE ON public.answers
FOR EACH ROW
EXECUTE FUNCTION public.update_question_answers_count();

-- Recompute existing rows.
UPDATE public.questions q
SET answers_count = (
  SELECT COUNT(*)::int
  FROM public.answers a
  WHERE a.question_id = q.id
    AND a.archived_at IS NULL
);

UPDATE public.questions q
SET status = CASE WHEN EXISTS (
  SELECT 1 FROM public.answers a
  WHERE a.question_id = q.id
    AND a.is_accepted = TRUE
    AND a.archived_at IS NULL
) THEN 'answered' ELSE 'unanswered' END;

COMMIT;
