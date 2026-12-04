-- Apply only after reviewed 015, as the existing migration owner.
\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF current_database()<>'ghostmanual' OR current_user<>'ghostmanual' THEN
    RAISE EXCEPTION 'Dedicated migration owner required';
  END IF;
  IF NOT EXISTS (SELECT FROM schema_migrations WHERE name='015_followup_reservations.sql') THEN
    RAISE EXCEPTION 'Apply reviewed 015 first';
  END IF;
END $$;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.followup_reservations TO ghostmanual_app;
COMMIT;
