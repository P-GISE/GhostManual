ALTER TABLE revision_questions ADD COLUMN answer_generation bigint NOT NULL DEFAULT 0
  CHECK (answer_generation >= 0);

CREATE TABLE followup_reservations (
  question_id uuid PRIMARY KEY REFERENCES revision_questions(id) ON DELETE CASCADE,
  source_id uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  revision_id uuid NOT NULL REFERENCES source_revisions(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  session_id uuid REFERENCES sessions(id) ON DELETE SET NULL,
  answer_generation bigint NOT NULL CHECK (answer_generation >= 0),
  fence bigint NOT NULL CHECK (fence > 0),
  status text NOT NULL CHECK (status IN ('reserved','dispatched','complete','cancelled','outcome_unknown')),
  charged_day date NOT NULL,
  charged_workspace_id uuid NOT NULL,
  charged_generation bigint NOT NULL CHECK (charged_generation >= 0),
  lease_until timestamptz NOT NULL,
  dispatched_at timestamptz,
  finished_at timestamptz,
  error_code text CHECK (error_code IS NULL OR error_code IN ('invalidated','interrupted','not_allowed','expired','ai_failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'reserved' OR dispatched_at IS NULL),
  CHECK (status NOT IN ('dispatched','complete','outcome_unknown') OR dispatched_at IS NOT NULL),
  CHECK ((status IN ('complete','cancelled','outcome_unknown')) = (finished_at IS NOT NULL))
);
CREATE INDEX followup_reservations_source ON followup_reservations(source_id);

CREATE FUNCTION followup_answer_generation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.answer_generation := 0;
  ELSE
    NEW.answer_generation := OLD.answer_generation;
    IF ROW(NEW.answer,NEW.skipped) IS DISTINCT FROM ROW(OLD.answer,OLD.skipped) THEN
      NEW.answer_generation := OLD.answer_generation + 1;
      UPDATE public.followup_reservations SET
        status=CASE WHEN status='dispatched' THEN 'outcome_unknown' ELSE 'cancelled' END,
        fence=fence+1,finished_at=now(),updated_at=now(),error_code='invalidated'
        WHERE question_id=OLD.id AND status IN ('reserved','dispatched');
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER followup_answer_generation BEFORE INSERT OR UPDATE ON revision_questions
  FOR EACH ROW EXECUTE FUNCTION followup_answer_generation();

CREATE FUNCTION invalidate_moved_followup() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id THEN
    UPDATE public.followup_reservations SET
      status=CASE WHEN status='dispatched' THEN 'outcome_unknown' ELSE 'cancelled' END,
      fence=fence+1,finished_at=now(),updated_at=now(),error_code='invalidated'
      WHERE source_id=OLD.id AND status IN ('reserved','dispatched');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invalidate_moved_followup BEFORE UPDATE OF workspace_id ON sources
  FOR EACH ROW EXECUTE FUNCTION invalidate_moved_followup();
