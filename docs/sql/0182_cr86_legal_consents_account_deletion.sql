-- =====================================================================================================================
-- 0182_cr86_legal_consents_account_deletion.sql  (CR-86, 2026-12-18)
-- Legal documents (versioned acceptance), RODO/GDPR data export (art. 15/20) and account deletion (art. 17)
-- implemented as ANONYMISATION: settled flights, frozen quotes, company_ledger and pilot_ledger are never touched.
--
-- MANUAL, REPLAYABLE. Run in the Supabase SQL editor as one script. Requires: 0157 (beta_access), 0143 (pilot_applications),
-- 0144 (discord_feed_outbox), is_admin(), new_acars_key(), pgcrypto in schema "extensions" (Supabase default).
-- Never run automatically on production.
--
-- What it does NOT do (by design):
--   * no DELETE on flights / company_ledger / pilot_ledger / fleet_aircraft / lease_contracts / company_stakes;
--   * no SC moves (no ledger entry, no CR-80 flow) - the deleted player's balances are simply frozen and orphaned;
--   * no cron: tombstone hashes are purged lazily inside account_deletion_request / account_deletion_execute;
--   * auth.users is soft-deleted by the server function (Admin API deleteUser(id, true)), never by SQL.
-- =====================================================================================================================
BEGIN;

-- ---------------------------------------------------------------------------------------------------------------------
-- 0. Private settings (pepper for e-mail tombstones, grace period, retention). No grants: read only by DEFINER code.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.legal_settings (
  key   text PRIMARY KEY,
  value text NOT NULL
);
ALTER TABLE public.legal_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.legal_settings FROM PUBLIC, anon, authenticated;
INSERT INTO public.legal_settings(key, value) VALUES
  ('email_pepper',              encode(extensions.gen_random_bytes(32), 'hex')),  -- never rotate: old hashes stop matching
  ('deletion_grace_days',       '7'),
  ('tombstone_retention_days',  '365'),
  ('export_cooldown_hours',     '24')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.legal_setting_int(p_key text, p_default int)
RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT nullif(value, '')::int FROM public.legal_settings WHERE key = p_key), p_default)
$$;
REVOKE ALL ON FUNCTION public.legal_setting_int(text, int) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Document versions. The TEXT lives in the repo (src/lib/legal-content.tsx); the DB only knows which version is current.
--    Publishing a new version = INSERT a row here + change LEGAL_VERSIONS in src/lib/legal.ts in the same deploy.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.legal_versions (
  doc                 text        NOT NULL CHECK (doc IN ('terms', 'privacy')),
  version             text        NOT NULL CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[a-z]?$'),
  effective_at        timestamptz NOT NULL DEFAULT now(),
  requires_acceptance boolean     NOT NULL DEFAULT true,  -- false = editorial fix: no re-accept modal
  summary             text        CHECK (summary IS NULL OR length(summary) <= 500),
  PRIMARY KEY (doc, version)
);
CREATE INDEX IF NOT EXISTS legal_versions_current ON public.legal_versions (doc, effective_at DESC);
ALTER TABLE public.legal_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.legal_versions FROM PUBLIC, anon, authenticated;
INSERT INTO public.legal_versions(doc, version, effective_at, requires_acceptance, summary) VALUES
  ('terms',   '2026-12-18', '2026-12-18T00:00:00Z', true, 'First version of the Terms of Service.'),
  ('privacy', '2026-12-18', '2026-12-18T00:00:00Z', true, 'First version of the Privacy Policy.')
ON CONFLICT (doc, version) DO NOTHING;

-- current version per document = newest effective_at <= now()
CREATE OR REPLACE FUNCTION public.legal_current_versions()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_object_agg(doc, jsonb_build_object('version', version, 'requires_acceptance', requires_acceptance,
                                                            'effective_at', effective_at, 'summary', summary)), '{}'::jsonb)
  FROM (SELECT DISTINCT ON (doc) doc, version, requires_acceptance, effective_at, summary
        FROM public.legal_versions WHERE effective_at <= now()
        ORDER BY doc, effective_at DESC, version DESC) v
$$;
REVOKE ALL ON FUNCTION public.legal_current_versions() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Consent log: append-only proof of acceptance (art. 7(1) GDPR style accountability). No FK to auth.users:
--    rows survive account deletion as pseudonymous evidence (art. 17(3)(e) - defence of legal claims).
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_consents (
  id          bigserial   PRIMARY KEY,
  user_id     uuid        NOT NULL,
  doc         text        NOT NULL,
  version     text        NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  source      text        NOT NULL CHECK (source IN ('SIGNUP', 'REACCEPT')),
  FOREIGN KEY (doc, version) REFERENCES public.legal_versions(doc, version),
  UNIQUE (user_id, doc, version)
);
ALTER TABLE public.user_consents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_consents FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.user_consents_id_seq FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.user_consents_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN RAISE EXCEPTION 'Consent records are append-only'; END $$;
DROP TRIGGER IF EXISTS user_consents_immutable ON public.user_consents;
CREATE TRIGGER user_consents_immutable BEFORE UPDATE OR DELETE ON public.user_consents
  FOR EACH ROW EXECUTE FUNCTION public.user_consents_immutable();

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Deletion requests / tombstones, export cooldown, closed companies.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.account_deletions (
  user_id         uuid        PRIMARY KEY,
  status          text        NOT NULL CHECK (status IN ('SCHEDULED', 'CANCELLED', 'DONE')),
  requested_at    timestamptz NOT NULL DEFAULT now(),
  scheduled_for   timestamptz NOT NULL,
  cancelled_at    timestamptz,
  executed_at     timestamptz,
  executed_by     uuid,
  auth_deleted_at timestamptz,          -- set after the Admin API soft-delete succeeded (server function)
  email_hmac      text                  -- HMAC-SHA256(lower(email), pepper); NULL after tombstone_retention_days
);
-- keyset for the admin queue: (status, scheduled_for, user_id)
CREATE INDEX IF NOT EXISTS account_deletions_queue ON public.account_deletions (status, scheduled_for, user_id);
CREATE INDEX IF NOT EXISTS account_deletions_hmac  ON public.account_deletions (email_hmac) WHERE email_hmac IS NOT NULL;
ALTER TABLE public.account_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_deletions FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.account_data_exports (
  user_id        uuid        PRIMARY KEY,
  last_export_at timestamptz NOT NULL
);
ALTER TABLE public.account_data_exports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_data_exports FROM PUBLIC, anon, authenticated;

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS closed_at timestamptz;  -- metadata-only change, no rewrite

CREATE OR REPLACE FUNCTION public.legal_email_hmac(p_email text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN coalesce(btrim(p_email), '') = '' THEN NULL ELSE
    encode(extensions.hmac(lower(btrim(p_email)), (SELECT value FROM public.legal_settings WHERE key = 'email_pepper'), 'sha256'), 'hex') END
$$;
REVOKE ALL ON FUNCTION public.legal_email_hmac(text) FROM PUBLIC, anon, authenticated;

-- lazy purge (no cron): forget e-mail hashes after the retention period
CREATE OR REPLACE FUNCTION public.legal_purge_tombstones()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.account_deletions SET email_hmac = NULL
  WHERE email_hmac IS NOT NULL
    AND executed_at < now() - make_interval(days => public.legal_setting_int('tombstone_retention_days', 365));
$$;
REVOKE ALL ON FUNCTION public.legal_purge_tombstones() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. legal_status(): ONE small read per session (staleTime 1 h on the client). Records the sign-up acceptance from
--    raw_user_meta_data the first time it is called (the browser has no session at sign-up time when e-mail
--    confirmation is on, so the checkbox values travel in signUp({ options: { data } })).
-- ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.legal_status()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_cur  jsonb := public.legal_current_versions();
  v_meta jsonb;
  v_created timestamptz;
  v_at   timestamptz;
  v_doc  text;
  v_need text[] := '{}';
  v_acc  jsonb;
  v_del  jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;

  IF NOT EXISTS (SELECT 1 FROM public.user_consents WHERE user_id = v_uid) THEN
    SELECT raw_user_meta_data, created_at INTO v_meta, v_created FROM auth.users WHERE id = v_uid;
    IF v_meta ? 'legal_accepted_at' THEN
      v_at := least(now(), greatest(v_created - interval '1 day',
                    coalesce(nullif(v_meta->>'legal_accepted_at', '')::timestamptz, now())));
      FOREACH v_doc IN ARRAY ARRAY['terms', 'privacy'] LOOP
        IF EXISTS (SELECT 1 FROM public.legal_versions WHERE doc = v_doc AND version = v_meta->>('legal_' || v_doc)) THEN
          INSERT INTO public.user_consents(user_id, doc, version, accepted_at, source)
          VALUES (v_uid, v_doc, v_meta->>('legal_' || v_doc), v_at, 'SIGNUP')
          ON CONFLICT (user_id, doc, version) DO NOTHING;
        END IF;
      END LOOP;
    END IF;
  END IF;

  SELECT coalesce(jsonb_object_agg(doc, version), '{}'::jsonb) INTO v_acc
  FROM (SELECT DISTINCT ON (doc) doc, version FROM public.user_consents WHERE user_id = v_uid ORDER BY doc, accepted_at DESC) a;

  -- a document needs (re)acceptance when the user accepted nothing at or after the newest version that requires it
  -- (accepting a later editorial version also counts)
  SELECT coalesce(array_agg(d.doc ORDER BY d.doc), '{}') INTO v_need
  FROM (SELECT DISTINCT ON (doc) doc, version, effective_at FROM public.legal_versions
        WHERE effective_at <= now() AND requires_acceptance ORDER BY doc, effective_at DESC, version DESC) d
  WHERE NOT EXISTS (SELECT 1 FROM public.user_consents c JOIN public.legal_versions lv ON lv.doc = c.doc AND lv.version = c.version
                    WHERE c.user_id = v_uid AND c.doc = d.doc AND lv.effective_at >= d.effective_at);

  SELECT jsonb_build_object('status', status, 'requested_at', requested_at, 'scheduled_for', scheduled_for)
  INTO v_del FROM public.account_deletions WHERE user_id = v_uid AND status = 'SCHEDULED';

  RETURN jsonb_build_object('current', v_cur, 'accepted', v_acc, 'needs', to_jsonb(v_need), 'deletion', v_del);
END $$;
REVOKE ALL ON FUNCTION public.legal_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.legal_status() TO authenticated;

-- Accept the CURRENT version of the given documents (re-accept modal). Unknown docs are rejected.
CREATE OR REPLACE FUNCTION public.legal_accept(p_docs text[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid(); v_cur jsonb := public.legal_current_versions(); v_doc text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  IF p_docs IS NULL OR cardinality(p_docs) = 0 OR cardinality(p_docs) > 2 THEN RAISE EXCEPTION 'Nothing to accept'; END IF;
  FOREACH v_doc IN ARRAY p_docs LOOP
    IF NOT v_cur ? v_doc THEN RAISE EXCEPTION 'Unknown document: %', v_doc; END IF;
    INSERT INTO public.user_consents(user_id, doc, version, source)
    VALUES (v_uid, v_doc, v_cur->v_doc->>'version', 'REACCEPT')
    ON CONFLICT (user_id, doc, version) DO NOTHING;
  END LOOP;
  RETURN public.legal_status();
END $$;
REVOKE ALL ON FUNCTION public.legal_accept(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.legal_accept(text[]) TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. Self-service deletion request (grace period) and cancellation.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_deletion_request(p_confirm text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid(); v_when timestamptz;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  IF p_confirm IS DISTINCT FROM 'DELETE' THEN RAISE EXCEPTION 'Type DELETE to confirm'; END IF;
  IF public.is_admin() THEN
    RAISE EXCEPTION 'Administrator accounts cannot be deleted from the profile. Remove the admin role first.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.legal_purge_tombstones();
  v_when := now() + make_interval(days => public.legal_setting_int('deletion_grace_days', 7));
  INSERT INTO public.account_deletions AS d (user_id, status, requested_at, scheduled_for)
  VALUES (v_uid, 'SCHEDULED', now(), v_when)
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'SCHEDULED', requested_at = now(), scheduled_for = v_when, cancelled_at = NULL
    WHERE d.status = 'CANCELLED';
  IF (SELECT status FROM public.account_deletions WHERE user_id = v_uid) = 'DONE' THEN
    RAISE EXCEPTION 'This account has already been deleted';
  END IF;
  RETURN (SELECT jsonb_build_object('status', status, 'requested_at', requested_at, 'scheduled_for', scheduled_for)
          FROM public.account_deletions WHERE user_id = v_uid);
END $$;
REVOKE ALL ON FUNCTION public.account_deletion_request(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_deletion_request(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.account_deletion_cancel()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  UPDATE public.account_deletions SET status = 'CANCELLED', cancelled_at = now()
  WHERE user_id = v_uid AND status = 'SCHEDULED';
  IF NOT FOUND THEN RAISE EXCEPTION 'No scheduled deletion to cancel'; END IF;
  RETURN jsonb_build_object('status', 'CANCELLED');
END $$;
REVOKE ALL ON FUNCTION public.account_deletion_cancel() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_deletion_cancel() TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. Execution = anonymisation. Callers: an administrator (any account but their own, request or not), or the user
--    themselves once the grace period has passed. Idempotent: a DONE row returns done=true so the server function can
--    retry the Auth step. Atomic: one transaction, per-user advisory lock + row locks on the user's companies.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_deletion_execute(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_admin  boolean := coalesce(public.is_admin(), false);
  v_row    public.account_deletions%ROWTYPE;
  v_email  text;
  v_cids   uuid[];
  v_n      int;
BEGIN
  IF v_caller IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  IF p_user_id IS NULL THEN RAISE EXCEPTION 'User required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cr86:delete:' || p_user_id::text, 0));

  SELECT * INTO v_row FROM public.account_deletions WHERE user_id = p_user_id FOR UPDATE;
  IF v_row.user_id IS NOT NULL AND v_row.status = 'DONE' THEN
    RETURN jsonb_build_object('user_id', p_user_id, 'done', true, 'already', true);
  END IF;

  IF v_admin THEN
    IF p_user_id = v_caller THEN RAISE EXCEPTION 'Cannot delete your own account' USING ERRCODE = '42501'; END IF;
  ELSE
    IF p_user_id <> v_caller THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
    IF v_row.user_id IS NULL OR v_row.status <> 'SCHEDULED' THEN RAISE EXCEPTION 'No scheduled deletion'; END IF;
    IF v_row.scheduled_for > now() THEN
      RAISE EXCEPTION 'Your account will be deleted on %. You can cancel until then.', to_char(v_row.scheduled_for AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"');
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_user_id AND role::text = 'admin') THEN
    RAISE EXCEPTION 'Remove the admin role before deleting this account' USING ERRCODE = '42501';
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = p_user_id;
  IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id)
     AND NOT EXISTS (SELECT 1 FROM public.companies WHERE user_id = p_user_id) THEN
    RAISE EXCEPTION 'Account not found';
  END IF;

  SELECT coalesce(array_agg(id ORDER BY id), '{}') INTO v_cids FROM public.companies WHERE user_id = p_user_id;
  PERFORM 1 FROM public.companies WHERE id = ANY(v_cids) ORDER BY id FOR UPDATE;

  -- Live operations must end first: no refund path is duplicated here (CR-51 / admin_cancel_cleanup_flights exist).
  IF EXISTS (SELECT 1 FROM public.flights
             WHERE status IN ('DISPATCHED', 'EN_ROUTE')
               AND (pilot_id = p_user_id OR company_id = ANY(v_cids))) THEN
    RAISE EXCEPTION 'ACTIVE_FLIGHTS: finish or cancel active flights before the account can be deleted';
  END IF;

  -- (a) companies, incl. the hidden personal hangar: anonymised and closed, rows and history stay
  UPDATE public.companies
     SET name = 'Closed airline ' || upper(left(md5(id::text), 6)),
         is_hiring = false, is_supporter = false, stake_offer_pct = 0,
         closed_at = coalesce(closed_at, now())
   WHERE id = ANY(v_cids);
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- (b) open market listings of the user's companies (no SC moves: listings are offers, not ledger)
  UPDATE public.used_aircraft_listings SET status = 'CANCELLED', closed_at = now()
   WHERE status = 'ACTIVE' AND NOT coalesce(is_broker, false) AND seller_company_id = ANY(v_cids);

  -- (c) free text written by the user (applications as pilot, replies as owner); pending ones are closed
  UPDATE public.pilot_applications
     SET status = CASE WHEN status = 'PENDING' THEN 'WITHDRAWN' ELSE status END,
         decided_at = CASE WHEN status = 'PENDING' THEN now() ELSE decided_at END,
         message = NULL
   WHERE pilot_id = p_user_id;
  UPDATE public.pilot_applications
     SET status = CASE WHEN status = 'PENDING' THEN 'EXPIRED' ELSE status END,
         decided_at = CASE WHEN status = 'PENDING' THEN now() ELSE decided_at END,
         owner_reply = NULL
   WHERE company_id = ANY(v_cids);

  -- (d) profile: identifiers and integrations wiped, ACARS key rotated (old installs stop working)
  UPDATE public.profiles
     SET callsign = NULL, simbrief_username = NULL, discord_feed_opt_out = true,
         acars_api_key = public.new_acars_key(), acars_last_seen = NULL,
         roster_company_id = NULL, roster_joined_at = NULL, recruit_unseen = 0
   WHERE id = p_user_id;
  UPDATE public.fleet_aircraft SET reserved_by = NULL, reserved_until = NULL WHERE reserved_by = p_user_id;

  -- (e) posts not yet sent to Discord that name this user or their airline (already-sent posts live on Discord)
  UPDATE public.discord_feed_outbox SET status = 'DROPPED', reason = 'account_deleted'
   WHERE status = 'PENDING' AND (subject_user = p_user_id OR company_id = ANY(v_cids));

  -- (f) access rows: beta allow-list e-mail and roles
  IF v_email IS NOT NULL THEN DELETE FROM public.beta_access WHERE email = lower(v_email)::citext; END IF;
  DELETE FROM public.user_roles WHERE user_id = p_user_id;

  -- (g) tombstone (HMAC of the e-mail kept for anti-abuse, purged after retention)
  INSERT INTO public.account_deletions AS d (user_id, status, requested_at, scheduled_for, executed_at, executed_by, email_hmac)
  VALUES (p_user_id, 'DONE', now(), now(), now(), v_caller, public.legal_email_hmac(v_email))
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'DONE', executed_at = now(), executed_by = v_caller, email_hmac = public.legal_email_hmac(v_email);

  PERFORM public.legal_purge_tombstones();
  RETURN jsonb_build_object('user_id', p_user_id, 'done', true, 'already', false, 'companies_closed', v_n);
END $$;
REVOKE ALL ON FUNCTION public.account_deletion_execute(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_deletion_execute(uuid) TO authenticated;

-- Called by the server function with the SERVICE ROLE after supabaseAdmin.auth.admin.deleteUser(id, true) succeeded.
CREATE OR REPLACE FUNCTION public.account_deletion_mark_auth_deleted(p_user_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.account_deletions SET auth_deleted_at = coalesce(auth_deleted_at, now())
   WHERE user_id = p_user_id AND status = 'DONE';
END $$;
REVOKE ALL ON FUNCTION public.account_deletion_mark_auth_deleted(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_mark_auth_deleted(uuid) TO service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 7. Admin queue (keyset on scheduled_for, user_id; 50 rows; no polling on the client)
-- ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_account_deletions(p_status text, p_after_at timestamptz DEFAULT NULL,
                                                          p_after_id uuid DEFAULT NULL, p_limit int DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('SCHEDULED', 'CANCELLED', 'DONE') THEN RAISE EXCEPTION 'Bad status'; END IF;
  RETURN jsonb_build_object(
    'rows', coalesce((SELECT jsonb_agg(r ORDER BY r.scheduled_for, r.user_id) FROM (
      SELECT d.user_id, d.status, d.requested_at, d.scheduled_for, d.executed_at, d.auth_deleted_at,
             CASE WHEN d.status = 'DONE' THEN NULL ELSE u.email::text END AS email,
             (SELECT c.name || ' · ' || c.icao_code FROM public.companies c WHERE c.user_id = d.user_id AND NOT c.is_personal LIMIT 1) AS company,
             EXISTS (SELECT 1 FROM public.flights f WHERE f.status IN ('DISPATCHED','EN_ROUTE')
                       AND (f.pilot_id = d.user_id OR f.company_id IN (SELECT c.id FROM public.companies c WHERE c.user_id = d.user_id))) AS active_flights
      FROM public.account_deletions d LEFT JOIN auth.users u ON u.id = d.user_id
      WHERE d.status = p_status
        AND (p_after_at IS NULL OR (d.scheduled_for, d.user_id) > (p_after_at, p_after_id))
      ORDER BY d.scheduled_for, d.user_id
      LIMIT least(greatest(coalesce(p_limit, 50), 1), 100)) r), '[]'::jsonb),
    'counts', (SELECT jsonb_build_object(
        'scheduled', count(*) FILTER (WHERE status = 'SCHEDULED'),
        'due',       count(*) FILTER (WHERE status = 'SCHEDULED' AND scheduled_for <= now()),
        'auth_pending', count(*) FILTER (WHERE status = 'DONE' AND auth_deleted_at IS NULL))
      FROM public.account_deletions));
END $$;
REVOKE ALL ON FUNCTION public.admin_account_deletions(text, timestamptz, uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_account_deletions(text, timestamptz, uuid, int) TO authenticated;

-- Anti-abuse signal for the admin (no automatic penalty): was this e-mail deleted in the retention window?
CREATE OR REPLACE FUNCTION public.admin_email_recently_deleted(p_email text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  RETURN EXISTS (SELECT 1 FROM public.account_deletions WHERE email_hmac = public.legal_email_hmac(p_email));
END $$;
REVOKE ALL ON FUNCTION public.admin_email_recently_deleted(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_email_recently_deleted(text) TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 8. Data export (art. 15 / 20). One JSON document, on click only, max 1 per export_cooldown_hours.
--    Heavy JSONB (telemetry, route_waypoints, estimate, settlement, acars_flight_json) is NOT included;
--    the policy says the full flight records are available on request.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_data_export()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid(); v_last timestamptz; v_cids uuid[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  SELECT last_export_at INTO v_last FROM public.account_data_exports WHERE user_id = v_uid FOR UPDATE;
  IF v_last IS NOT NULL AND v_last > now() - make_interval(hours => public.legal_setting_int('export_cooldown_hours', 24)) THEN
    RAISE EXCEPTION 'EXPORT_RATE_LIMIT: one export per % hours. Last export: %',
      public.legal_setting_int('export_cooldown_hours', 24), to_char(v_last AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"');
  END IF;
  INSERT INTO public.account_data_exports(user_id, last_export_at) VALUES (v_uid, now())
  ON CONFLICT (user_id) DO UPDATE SET last_export_at = now();

  SELECT coalesce(array_agg(id), '{}') INTO v_cids FROM public.companies WHERE user_id = v_uid;

  RETURN jsonb_build_object(
    'format', 'smoothsky-data-export/1',
    'generated_at', now(),
    'account', (SELECT jsonb_build_object('user_id', u.id, 'email', u.email, 'created_at', u.created_at,
                                          'last_sign_in_at', u.last_sign_in_at, 'email_confirmed_at', u.email_confirmed_at)
                FROM auth.users u WHERE u.id = v_uid),
    'profile', (SELECT to_jsonb(p) - 'acars_api_key' FROM public.profiles p WHERE p.id = v_uid),
    'consents', coalesce((SELECT jsonb_agg(jsonb_build_object('doc', doc, 'version', version, 'accepted_at', accepted_at, 'source', source) ORDER BY id)
                          FROM public.user_consents WHERE user_id = v_uid), '[]'::jsonb),
    'deletion_request', (SELECT to_jsonb(d) - 'email_hmac' FROM public.account_deletions d WHERE d.user_id = v_uid),
    'companies', coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.created_at) FROM public.companies c WHERE c.id = ANY(v_cids)), '[]'::jsonb),
    'fleet', coalesce((SELECT jsonb_agg(jsonb_build_object('registration', a.registration, 'aircraft_type_id', a.aircraft_type_id,
                         'ownership', a.ownership, 'status', a.status, 'location_icao', a.location_icao, 'airframe_hours', a.airframe_hours,
                         'leased_at', a.leased_at, 'returned_at', a.returned_at) ORDER BY a.registration)
                       FROM public.fleet_aircraft a WHERE a.company_id = ANY(v_cids)), '[]'::jsonb),
    'flights', coalesce((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'flight_number', f.flight_number, 'company_id', f.company_id,
                         'origin', f.origin_icao, 'destination', f.destination_icao, 'status', f.status, 'source', f.execution_source,
                         'distance_nm', f.distance_nm, 'passengers', f.passengers, 'created_at', f.created_at,
                         'departed_at', f.departed_at, 'completed_at', f.completed_at, 'as_pilot', f.pilot_id = v_uid) ORDER BY f.created_at)
                       FROM public.flights f WHERE f.company_id = ANY(v_cids) OR f.pilot_id = v_uid), '[]'::jsonb),
    'company_ledger', coalesce((SELECT jsonb_agg(jsonb_build_object('company_id', l.company_id, 'id', l.id, 'created_at', l.created_at,
                         'entry_type', l.entry_type, 'amount', l.amount, 'balance_after', l.balance_after, 'description', l.description,
                         'reference', l.reference) ORDER BY l.company_id, l.id)
                       FROM public.company_ledger l WHERE l.company_id = ANY(v_cids)), '[]'::jsonb),
    'pilot_ledger', coalesce((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'created_at', l.created_at, 'entry_type', l.entry_type,
                         'amount', l.amount, 'balance_after', l.balance_after, 'description', l.description) ORDER BY l.id)
                       FROM public.pilot_ledger l WHERE l.user_id = v_uid), '[]'::jsonb),
    'pilot_applications', coalesce((SELECT jsonb_agg(jsonb_build_object('company_id', a.company_id, 'mode', a.requested_mode, 'status', a.status,
                         'message', a.message, 'owner_reply', a.owner_reply, 'created_at', a.created_at, 'decided_at', a.decided_at) ORDER BY a.created_at)
                       FROM public.pilot_applications a WHERE a.pilot_id = v_uid), '[]'::jsonb),
    'stakes_held', coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.acquired_at) FROM public.company_stakes s WHERE s.holder_id = v_uid), '[]'::jsonb),
    'note', 'Full flight telemetry and route records are available on request (see Privacy Policy, section "Your rights").'
  );
END $$;
REVOKE ALL ON FUNCTION public.my_data_export() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_data_export() TO authenticated;

COMMIT;

-- =====================================================================================================================
-- AFTER RUNNING (read-only checks):
--   SELECT public.legal_current_versions();                    -- as postgres: terms + privacy 2026-12-18
--   SELECT count(*) FROM public.legal_settings;                -- 4
-- PUBLISHING A NEW VERSION LATER (example):
--   INSERT INTO public.legal_versions(doc, version, effective_at, requires_acceptance, summary)
--   VALUES ('terms', '2027-03-01', '2027-03-01T00:00:00Z', true, 'Section 5 added.');
--   ...and set LEGAL_VERSIONS.terms = '2027-03-01' in src/lib/legal.ts in the same deploy. Announce 14 days ahead.
-- ROLLBACK (functions only; tables keep the consent evidence):
--   DROP FUNCTION IF EXISTS public.my_data_export(), public.admin_email_recently_deleted(text),
--     public.admin_account_deletions(text,timestamptz,uuid,int), public.account_deletion_mark_auth_deleted(uuid),
--     public.account_deletion_execute(uuid), public.account_deletion_cancel(), public.account_deletion_request(text),
--     public.legal_accept(text[]), public.legal_status();
-- =====================================================================================================================
