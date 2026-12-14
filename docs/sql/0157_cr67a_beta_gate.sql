-- 0157_cr67a_beta_gate.sql — CR-67a: closed-beta gate in the database (manual, replayable).
-- WHY: Supabase "Forgot your password?" confirms an unconfirmed e-mail, so the "no link in the Confirm template" trick is
-- NOT a gate. This file adds a real one: Auth Hook "Before User Created" accepts only e-mails approved in public.beta_access.
-- Existing accounts are untouched (the hook only fires when a user is CREATED); no flight / ledger / settled data is touched.
-- Requires: public.is_admin() (used by later admin RPCs, not by the hook). Run in Supabase SQL Editor, then enable the hook (see bottom).

CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE IF NOT EXISTS public.beta_access (
  email       citext PRIMARY KEY,
  status      text   NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  note        text   CHECK (note IS NULL OR length(note) <= 300),
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz,
  decided_by  uuid
);
-- keyset-friendly list for the future admin tab (status filter + created_at, email)
CREATE INDEX IF NOT EXISTS beta_access_status_created_idx ON public.beta_access (status, created_at, email);

CREATE TABLE IF NOT EXISTS public.beta_settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);
INSERT INTO public.beta_settings(key, value) VALUES ('open_signups', 'false'::jsonb) ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.beta_access   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.beta_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.beta_access, public.beta_settings FROM PUBLIC, anon, authenticated;   -- no policies: server-only / RPC-only

-- Everybody who already has an account stays approved (so a later re-registration after an admin delete is not blocked by accident).
INSERT INTO public.beta_access(email, status, note, decided_at)
SELECT lower(u.email), 'APPROVED', 'CR-67a seed: existing account', now()
FROM auth.users u WHERE u.email IS NOT NULL
ON CONFLICT (email) DO NOTHING;

-- The hook. Supabase calls it as supabase_auth_admin with {"user": {...}, "metadata": {...}}; it must return '{}' to allow
-- or {"error": {"message", "http_code"}} to reject. Applies to e-mail sign-up, invites, magic link AND OAuth (Google).
CREATE OR REPLACE FUNCTION public.hook_before_user_created(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_email text := lower(btrim(coalesce(event #>> '{user,email}', '')));
  v_open  boolean;
BEGIN
  SELECT (value)::text = 'true' INTO v_open FROM public.beta_settings WHERE key = 'open_signups';
  IF coalesce(v_open, false) THEN RETURN '{}'::jsonb; END IF;
  IF v_email <> '' AND EXISTS (SELECT 1 FROM public.beta_access WHERE email = v_email::citext AND status = 'APPROVED') THEN
    RETURN '{}'::jsonb;
  END IF;
  RETURN jsonb_build_object('error', jsonb_build_object(
    'message', 'SmoothSky is in closed beta. Ask for access on our Discord and use the e-mail address that was approved.',
    'http_code', 403));
END $$;

REVOKE ALL ON FUNCTION public.hook_before_user_created(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hook_before_user_created(jsonb) TO supabase_auth_admin;

-- ---------------------------------------------------------------------------------------------------------------------
-- AFTER RUNNING (manual, Supabase dashboard):
--   Authentication -> Hooks -> "Before User Created" -> Postgres function -> public.hook_before_user_created -> Enable.
--
-- DAILY USE (SQL Editor, replace the address; lower-case it):
--   approve:  INSERT INTO public.beta_access(email, status, decided_at) VALUES ('name@example.com','APPROVED', now())
--             ON CONFLICT (email) DO UPDATE SET status='APPROVED', decided_at=now();
--   block:    UPDATE public.beta_access SET status='REJECTED', decided_at=now() WHERE email='name@example.com';
--   open the beta to everyone on the Live day:  UPDATE public.beta_settings SET value='true'::jsonb WHERE key='open_signups';
--   close again:                                UPDATE public.beta_settings SET value='false'::jsonb WHERE key='open_signups';
-- A player now registers with an approved e-mail; an un-approved e-mail gets the 403 message above and no account is created.
-- ROLLBACK (instant): Authentication -> Hooks -> disable the hook. Nothing else depends on it.
