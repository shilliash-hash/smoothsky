-- 0172 · CR-80 · SC flow guard: one shared anti-laundering module for every SC flow between two players
-- Manual, replayable migration (Supabase SQL Editor, whole file, one transaction). A second run changes nothing.
-- Requires on the target database: 0028 (used market), 0138 (CR-54 guest MRO: mx_perform), public.is_admin(), public.act_as().
-- Function changes on existing objects are anchor patches on the LIVE definitions (whitespace-tolerant, must match exactly once):
-- a missing anchor aborts the whole transaction and nothing changes. Every UPDATE/DELETE carries a WHERE clause (pg_safeupdate).
--
-- Why (audit 2026-12-17, audits/cr45-commercial-fbo-2026-12-17/RAPORT_CR45_CR80.md):
--   * SC may move between two players through several doors: CR-54 guest MRO share (0138), the P2P used market (asking price
--     0.90–1.10 × market value, 0028 + 0127), stakes (0025), and soon CR-45 commercial FBO concessions and CR-81 alliance
--     commissions. Each door had its own (or no) limit, none knew about linked accounts or brand-new accounts.
--   * Laundering goes through multi-accounts, so a pair is two USERS (companies.user_id), never two companies.
--
-- What this adds:
--   * sc_flow_channels   — one row per door: enabled, log_only, pair_weekly_cap, payee_weekly_cap (admin-editable).
--   * sc_pair_flows      — append-only log of every flow (requested vs allowed + reason), UNIQUE (channel, ref) = idempotency.
--   * sc_linked_users    — admin-marked linked accounts (same person / household / farm). Linked pair = 0 on every channel.
--   * sc_flow_eligible(user)  — account age >= sc_flow_min_account_days and >= sc_flow_min_acars_flights settled ACARS flights.
--   * sc_flow_guard(channel, payer_user, payee_user, amount, ref, payer_company, payee_company) -> allowed amount.
--       Called by SECURITY DEFINER code in the same transaction BEFORE company_post. Never raises for business reasons
--       (only for an unknown channel / missing ref); the part that is not allowed stays in the sink. Same (channel, ref) again
--       returns the first answer without a new row. Pair advisory lock (sc_flow_pair_lock_key) serializes one pair.
--       Reasons: SAME_USER, UNKNOWN_USER, CHANNEL_OFF, LINKED, PAYER_NEW, PAYEE_NEW, PAIR_CAP, ALL_PAIR_CAP, PAYEE_CAP;
--       log_only channels always return the full amount and store the would-be reason as WOULD_CUT:<reason>.
--   * Admin: admin_sc_link_users, admin_sc_unlink_users, admin_sc_channel_set, admin_sc_flow_pairs (keyset), admin_sc_flow_pair.
--   * Wiring of the existing doors:
--       GUEST_MRO    — mx_perform (0138): the owner share also passes the guard (CR-54 caps stay as they are).
--       P2P_AIRCRAFT — buy_used_aircraft (0028): the spread |asking − market value| is a transfer between buyer and seller;
--                      a sale whose spread the guard would cut is refused (nothing is bought), at market value it always works.
--   * Channels created for later callers: FBO_GUEST (CR-45, 0173), ALLIANCE_COMMISSION (CR-81, disabled until its migration),
--     STAKE (log only, not wired yet).
--
-- Not touched: settle_flight, quotes, frozen estimates, settled flights, existing ledger rows, broker sales, stakes.
--
-- Rollback (manual): re-create mx_perform from 0138 and buy_used_aircraft from the pre-0172 pg_get_functiondef (or remove the
--   /*CR80:...*/ inserts by hand). Tables may stay. Switching a channel off: SELECT admin_sc_channel_set('P2P_AIRCRAFT', false, ...)
--   does NOT reopen the door: a disabled channel returns 0 (CHANNEL_OFF). To stop enforcing, set log_only = true instead.

BEGIN;

DO $pre$ BEGIN
  IF to_regprocedure('public.is_admin()') IS NULL THEN RAISE EXCEPTION '0172 needs public.is_admin()'; END IF;
  IF to_regprocedure('public.act_as(uuid)') IS NULL THEN RAISE EXCEPTION '0172 needs public.act_as(uuid) (0025)'; END IF;
  IF to_regprocedure('public.mx_perform(uuid,text,uuid)') IS NULL THEN RAISE EXCEPTION '0172 needs 0138 (CR-54 mx_perform) first'; END IF;
  IF to_regprocedure('public.buy_used_aircraft(uuid)') IS NULL THEN RAISE EXCEPTION '0172 needs buy_used_aircraft (0028)'; END IF;
END $pre$;

-- 1) Settings ------------------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('sc_flow_min_acars_flights',  '5',     'CR-80: settled ACARS flights a player needs before SC may flow to or from them through any player-to-player channel.'),
 ('sc_flow_min_account_days',   '7',     'CR-80: account age (days) a player needs before SC may flow to or from them through any player-to-player channel.'),
 ('sc_flow_window_days',        '7',     'CR-80: rolling window (days) of every SC flow cap.'),
 ('sc_flow_pair_weekly_cap_all','75000', 'CR-80: max SC one pair of players may move between them in the window, all enforced channels together.')
ON CONFLICT (key) DO NOTHING;

-- Reader with hard bounds: a mistyped admin value can never switch the protection off or make it absurd.
CREATE OR REPLACE FUNCTION public.sc_flow_cfg(k text, d numeric) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v numeric;
BEGIN
  BEGIN
    SELECT (e.value #>> '{}')::numeric INTO v FROM economy_config e WHERE e.key = k;
  EXCEPTION WHEN others THEN v := NULL;
  END;
  v := coalesce(v, d);
  RETURN CASE k
    WHEN 'sc_flow_min_acars_flights'   THEN least(greatest(v, 0), 100)
    WHEN 'sc_flow_min_account_days'    THEN least(greatest(v, 0), 90)
    WHEN 'sc_flow_window_days'         THEN least(greatest(v, 1), 30)
    WHEN 'sc_flow_pair_weekly_cap_all' THEN least(greatest(v, 0), 10000000)
    ELSE v END;
END $$;
REVOKE ALL ON FUNCTION public.sc_flow_cfg(text, numeric) FROM PUBLIC, anon, authenticated;

-- 2) Tables --------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sc_flow_channels (
  channel          text PRIMARY KEY CHECK (channel ~ '^[A-Z][A-Z0-9_]{2,31}$'),
  enabled          boolean NOT NULL DEFAULT true,
  log_only         boolean NOT NULL DEFAULT false,
  pair_weekly_cap  numeric NOT NULL CHECK (pair_weekly_cap >= 0),
  payee_weekly_cap numeric NOT NULL CHECK (payee_weekly_cap >= 0),
  description      text,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid
);
INSERT INTO public.sc_flow_channels (channel, enabled, log_only, pair_weekly_cap, payee_weekly_cap, description) VALUES
 ('FBO_GUEST',           true,  false, 15000,  120000, 'CR-45: commercial FBO concession paid to the host for a guest movement (payer = guest owner).'),
 ('GUEST_MRO',           true,  false, 60000,  150000, 'CR-54: owner share of a guest check in a public Maintenance Bay (payer = guest owner).'),
 ('P2P_AIRCRAFT',        true,  false, 50000,  250000, 'Used market P2P sale: |asking price - market value| moves from buyer to seller (or back).'),
 ('ALLIANCE_COMMISSION', false, false, 20000,  100000, 'CR-81: alliance commission (switched on by the alliance migration).'),
 ('STAKE',               true,  true,  100000, 300000, 'Stakes / dividends between players (log only, not wired yet).')
ON CONFLICT (channel) DO NOTHING;
ALTER TABLE public.sc_flow_channels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sc_flow_channels FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.sc_linked_users (
  user_lo    uuid NOT NULL,
  user_hi    uuid NOT NULL,
  reason     text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_lo, user_hi),
  CHECK (user_lo < user_hi)
);
ALTER TABLE public.sc_linked_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sc_linked_users FROM PUBLIC, anon, authenticated;

-- No foreign keys on purpose: an FK insert takes KEY SHARE on companies, which would wait behind the FOR UPDATE locks that
-- settlement and mx_perform hold (and could deadlock with the pair advisory lock).
CREATE TABLE IF NOT EXISTS public.sc_pair_flows (
  id            bigserial PRIMARY KEY,
  created_at    timestamptz NOT NULL DEFAULT now(),
  channel       text NOT NULL,
  ref           text NOT NULL,
  payer_user    uuid NOT NULL,
  payee_user    uuid NOT NULL,
  user_lo       uuid NOT NULL,
  user_hi       uuid NOT NULL,
  payer_company uuid,
  payee_company uuid,
  requested     numeric NOT NULL CHECK (requested > 0),
  allowed       numeric NOT NULL CHECK (allowed >= 0 AND allowed <= requested),
  reason        text,
  CONSTRAINT sc_pair_flows_channel_ref UNIQUE (channel, ref)
);
CREATE INDEX IF NOT EXISTS idx_sc_pair_flows_pair  ON public.sc_pair_flows (user_lo, user_hi, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sc_pair_flows_payee ON public.sc_pair_flows (payee_user, channel, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sc_pair_flows_time  ON public.sc_pair_flows (created_at DESC);
ALTER TABLE public.sc_pair_flows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sc_pair_flows FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.sc_pair_flows_id_seq FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sc_pair_flows_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN RAISE EXCEPTION 'sc_pair_flows is append-only'; END $$;
DROP TRIGGER IF EXISTS sc_pair_flows_append_only ON public.sc_pair_flows;
CREATE TRIGGER sc_pair_flows_append_only BEFORE UPDATE OR DELETE ON public.sc_pair_flows
  FOR EACH ROW EXECUTE FUNCTION public.sc_pair_flows_append_only();

-- 3) Core ----------------------------------------------------------------------------------------------------------------------
-- The advisory key of a pair. Callers that must take several locks (CR-45 accrual) sort these keys with their own and lock
-- them in ascending order before calling the guard, so the guard's own lock is re-entrant and nothing can deadlock.
CREATE OR REPLACE FUNCTION public.sc_flow_pair_lock_key(a uuid, b uuid) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT hashtextextended('sc_flow:' || least(a, b)::text || ':' || greatest(a, b)::text, 0) $$;
REVOKE ALL ON FUNCTION public.sc_flow_pair_lock_key(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sc_flow_linked(a uuid, b uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM sc_linked_users WHERE user_lo = least(a, b) AND user_hi = greatest(a, b)) $$;
REVOKE ALL ON FUNCTION public.sc_flow_linked(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Airline flights of the user's own companies + flights the user flew as a Roster/Freelance pilot. Stops counting at the threshold.
CREATE OR REPLACE FUNCTION public.sc_flow_eligible(p_user uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE born timestamptz; need int := sc_flow_cfg('sc_flow_min_acars_flights', 5)::int; n int;
BEGIN
  IF p_user IS NULL THEN RETURN false; END IF;
  SELECT u.created_at INTO born FROM auth.users u WHERE u.id = p_user;
  IF born IS NULL OR born > now() - make_interval(days => sc_flow_cfg('sc_flow_min_account_days', 7)::int) THEN RETURN false; END IF;
  IF need <= 0 THEN RETURN true; END IF;
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM flights f JOIN companies c ON c.id = f.company_id
     WHERE c.user_id = p_user AND f.status = 'COMPLETED' AND f.execution_source = 'ACARS_AGENT'
     LIMIT need) x;
  IF n >= need THEN RETURN true; END IF;
  SELECT n + count(*) INTO n FROM (
    SELECT 1 FROM flights f JOIN companies c ON c.id = f.company_id
     WHERE f.pilot_id = p_user AND c.user_id <> p_user AND f.status = 'COMPLETED' AND f.execution_source = 'ACARS_AGENT'
     LIMIT need - n) y;
  RETURN n >= need;
END $$;
REVOKE ALL ON FUNCTION public.sc_flow_eligible(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sc_flow_guard(p_channel text, p_payer_user uuid, p_payee_user uuid, p_amount numeric, p_ref text,
                                                p_payer_company uuid DEFAULT NULL, p_payee_company uuid DEFAULT NULL) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ch sc_flow_channels%ROWTYPE; amt numeric := round(coalesce(p_amount, 0), 2); prev numeric;
        lo uuid; hi uuid; win interval; ok numeric; why text; used_pair numeric; used_all numeric; used_payee numeric;
        r_pair numeric; r_all numeric; r_payee numeric; room numeric;
BEGIN
  IF amt <= 0 THEN RETURN 0; END IF;
  IF p_ref IS NULL OR length(p_ref) = 0 THEN RAISE EXCEPTION 'sc_flow_guard: ref is required'; END IF;
  SELECT * INTO ch FROM sc_flow_channels WHERE channel = p_channel;
  IF NOT FOUND THEN RAISE EXCEPTION 'sc_flow_guard: unknown channel %', p_channel; END IF;
  SELECT allowed INTO prev FROM sc_pair_flows WHERE channel = p_channel AND ref = p_ref;
  IF FOUND THEN RETURN prev; END IF;

  IF p_payer_user IS NULL OR p_payee_user IS NULL THEN
    ok := 0; why := 'UNKNOWN_USER';
    lo := coalesce(p_payer_user, p_payee_user, '00000000-0000-0000-0000-000000000000'::uuid); hi := lo;
  ELSE
    lo := least(p_payer_user, p_payee_user); hi := greatest(p_payer_user, p_payee_user);
    PERFORM pg_advisory_xact_lock(sc_flow_pair_lock_key(lo, hi));
    SELECT allowed INTO prev FROM sc_pair_flows WHERE channel = p_channel AND ref = p_ref;      -- same ref raced in while we waited
    IF FOUND THEN RETURN prev; END IF;
    ok := amt;
    IF p_payer_user = p_payee_user THEN ok := 0; why := 'SAME_USER';
    ELSIF NOT ch.enabled THEN ok := 0; why := 'CHANNEL_OFF';
    ELSIF sc_flow_linked(lo, hi) THEN ok := 0; why := 'LINKED';
    ELSIF NOT sc_flow_eligible(p_payer_user) THEN ok := 0; why := 'PAYER_NEW';
    ELSIF NOT sc_flow_eligible(p_payee_user) THEN ok := 0; why := 'PAYEE_NEW';
    ELSE
      win := make_interval(days => sc_flow_cfg('sc_flow_window_days', 7)::int);
      SELECT coalesce(sum(x.allowed) FILTER (WHERE x.channel = p_channel), 0),
             coalesce(sum(x.allowed) FILTER (WHERE NOT k.log_only), 0)
        INTO used_pair, used_all
        FROM sc_pair_flows x JOIN sc_flow_channels k ON k.channel = x.channel
       WHERE x.user_lo = lo AND x.user_hi = hi AND x.created_at > now() - win;
      SELECT coalesce(sum(x.allowed), 0) INTO used_payee FROM sc_pair_flows x
       WHERE x.payee_user = p_payee_user AND x.channel = p_channel AND x.created_at > now() - win;
      r_pair  := ch.pair_weekly_cap - used_pair;
      r_all   := sc_flow_cfg('sc_flow_pair_weekly_cap_all', 75000) - used_all;
      r_payee := ch.payee_weekly_cap - used_payee;
      room := least(r_pair, r_all, r_payee);
      IF room < amt THEN
        ok := greatest(0, round(room, 2));
        why := CASE WHEN room = r_pair THEN 'PAIR_CAP' WHEN room = r_all THEN 'ALL_PAIR_CAP' ELSE 'PAYEE_CAP' END;
      END IF;
    END IF;
  END IF;

  IF ch.log_only THEN
    why := CASE WHEN why IS NOT NULL THEN 'WOULD_CUT:' || why END;
    ok := amt;
  END IF;
  INSERT INTO sc_pair_flows (channel, ref, payer_user, payee_user, user_lo, user_hi, payer_company, payee_company, requested, allowed, reason)
  VALUES (p_channel, p_ref, coalesce(p_payer_user, lo), coalesce(p_payee_user, lo), lo, hi, p_payer_company, p_payee_company, amt, ok, why)
  ON CONFLICT (channel, ref) DO NOTHING;
  IF NOT FOUND THEN
    SELECT allowed INTO ok FROM sc_pair_flows WHERE channel = p_channel AND ref = p_ref;
  END IF;
  RETURN ok;
END $$;
REVOKE ALL ON FUNCTION public.sc_flow_guard(text, uuid, uuid, numeric, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sc_flow_guard(text, uuid, uuid, numeric, text, uuid, uuid) TO service_role;

-- 4) Admin ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_sc_link_users(p_a uuid, p_b uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF p_a IS NULL OR p_b IS NULL OR p_a = p_b THEN RAISE EXCEPTION 'Choose two different players'; END IF;
  IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'Give a reason'; END IF;
  INSERT INTO sc_linked_users (user_lo, user_hi, reason, created_by)
  VALUES (least(p_a, p_b), greatest(p_a, p_b), left(trim(p_reason), 300), auth.uid())
  ON CONFLICT (user_lo, user_hi) DO UPDATE SET reason = EXCLUDED.reason, created_by = EXCLUDED.created_by, created_at = now();
  RETURN jsonb_build_object('user_lo', least(p_a, p_b), 'user_hi', greatest(p_a, p_b), 'linked', true);
END $$;

CREATE OR REPLACE FUNCTION public.admin_sc_unlink_users(p_a uuid, p_b uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  DELETE FROM sc_linked_users WHERE user_lo = least(p_a, p_b) AND user_hi = greatest(p_a, p_b);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('removed', n);
END $$;

CREATE OR REPLACE FUNCTION public.admin_sc_channel_set(p_channel text, p_enabled boolean, p_log_only boolean,
                                                       p_pair_cap numeric, p_payee_cap numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r sc_flow_channels%ROWTYPE;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  UPDATE sc_flow_channels SET enabled = coalesce(p_enabled, enabled), log_only = coalesce(p_log_only, log_only),
         pair_weekly_cap = coalesce(greatest(p_pair_cap, 0), pair_weekly_cap), payee_weekly_cap = coalesce(greatest(p_payee_cap, 0), payee_weekly_cap),
         updated_at = now(), updated_by = auth.uid()
   WHERE channel = p_channel RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown channel %', p_channel; END IF;
  RETURN to_jsonb(r);
END $$;

-- Pairs ranked by SC requested in the window (cut included), keyset on (requested, user_lo, user_hi). ≤ 50 rows, ~6 KB.
CREATE OR REPLACE FUNCTION public.admin_sc_flow_pairs(p_days int DEFAULT 7, p_limit int DEFAULT 25, p_before_requested numeric DEFAULT NULL,
                                                      p_before_lo uuid DEFAULT NULL, p_before_hi uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE res jsonb;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  WITH agg AS (
    SELECT x.user_lo, x.user_hi, sum(x.requested) AS requested, sum(x.allowed) AS allowed, count(*) AS flows,
           jsonb_object_agg(DISTINCT x.channel, true) AS channels,
           count(*) FILTER (WHERE x.reason IS NOT NULL) AS cut_flows, max(x.created_at) AS last_at
      FROM sc_pair_flows x
     WHERE x.created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 90))
     GROUP BY x.user_lo, x.user_hi
  ), page AS (
    SELECT * FROM agg
     WHERE p_before_requested IS NULL OR (agg.requested, agg.user_lo, agg.user_hi) < (p_before_requested, p_before_lo, p_before_hi)
     ORDER BY agg.requested DESC, agg.user_lo DESC, agg.user_hi DESC
     LIMIT least(greatest(coalesce(p_limit, 25), 1), 50)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'user_lo', p.user_lo, 'user_hi', p.user_hi,
           'name_lo', (SELECT c.name FROM companies c WHERE c.user_id = p.user_lo AND NOT c.is_personal LIMIT 1),
           'name_hi', (SELECT c.name FROM companies c WHERE c.user_id = p.user_hi AND NOT c.is_personal LIMIT 1),
           'requested', p.requested, 'allowed', p.allowed, 'flows', p.flows, 'cut_flows', p.cut_flows,
           'channels', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(p.channels) k),
           'linked', sc_flow_linked(p.user_lo, p.user_hi), 'last_at', p.last_at)
         ORDER BY p.requested DESC, p.user_lo DESC, p.user_hi DESC), '[]'::jsonb)
    INTO res FROM page p;
  RETURN jsonb_build_object('days', least(greatest(coalesce(p_days, 7), 1), 90), 'pairs', res,
                            'channels', (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.channel) FROM sc_flow_channels k));
END $$;

-- Last 50 flows of one pair (opened from the list).
CREATE OR REPLACE FUNCTION public.admin_sc_flow_pair(p_a uuid, p_b uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('at', x.created_at, 'channel', x.channel, 'ref', x.ref, 'payer', x.payer_user,
                    'payee', x.payee_user, 'requested', x.requested, 'allowed', x.allowed, 'reason', x.reason) ORDER BY x.created_at DESC), '[]'::jsonb)
            FROM (SELECT * FROM sc_pair_flows WHERE user_lo = least(p_a, p_b) AND user_hi = greatest(p_a, p_b)
                   ORDER BY created_at DESC LIMIT 50) x);
END $$;

REVOKE ALL ON FUNCTION public.admin_sc_link_users(uuid, uuid, text), public.admin_sc_unlink_users(uuid, uuid),
  public.admin_sc_channel_set(text, boolean, boolean, numeric, numeric), public.admin_sc_flow_pairs(int, int, numeric, uuid, uuid),
  public.admin_sc_flow_pair(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_sc_link_users(uuid, uuid, text), public.admin_sc_unlink_users(uuid, uuid),
  public.admin_sc_channel_set(text, boolean, boolean, numeric, numeric), public.admin_sc_flow_pairs(int, int, numeric, uuid, uuid),
  public.admin_sc_flow_pair(uuid, uuid) TO authenticated, service_role;

-- 5) Anchor patches on the LIVE definitions ----------------------------------------------------------------------------------
-- Whitespace-tolerant: every run of blanks in the anchor matches any run of blanks in the live text; exactly one match required.
CREATE OR REPLACE FUNCTION pg_temp.cr80_patch(p_fn text, p_marker text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text; pat text; n int;
BEGIN
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*CR80:' || p_marker || '*/' IN d) > 0 THEN RETURN; END IF;
  pat := regexp_replace(regexp_replace(trim(p_old), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g'), '\s+', '\\s+', 'g');
  SELECT count(*) INTO n FROM regexp_matches(d, pat, 'g');
  IF n = 0 THEN RAISE EXCEPTION 'CR80: anchor % not found in %', p_marker, p_fn; END IF;
  IF n > 1 THEN RAISE EXCEPTION 'CR80: anchor % is not unique in % (% matches)', p_marker, p_fn, n; END IF;
  EXECUTE regexp_replace(d, pat, replace(replace(p_new, '\', '\\'), '&', '\&') || '/*CR80:' || p_marker || '*/');
END $$;

-- 5a) GUEST_MRO: the CR-54 owner share also passes the guard (linked / new accounts / shared pair cap). CR-54 caps stay.
SELECT pg_temp.cr80_patch('public.mx_perform(uuid,text,uuid)', 'mx',
  $a$share := greatest(0, least(share, mx_cfg('mx_guest_weekly_cap_per_fbo', 150000) - used_fob, mx_cfg('mx_guest_weekly_cap_per_pair', 60000) - used_pair));$a$,
  $n$share := greatest(0, least(share, mx_cfg('mx_guest_weekly_cap_per_fbo', 150000) - used_fob, mx_cfg('mx_guest_weekly_cap_per_pair', 60000) - used_pair));
     share := public.sc_flow_guard('GUEST_MRO', gc.user_id, oc.user_id, share, 'mx_guest:' || a.id || ':' || p_kind || ':' || a.mx_seq, gc.id, oc.id);$n$);

-- 5b) P2P_AIRCRAFT: the spread between asking price and market value at listing is a transfer; refuse what the guard would cut.
SELECT pg_temp.cr80_patch('public.buy_used_aircraft(uuid)', 'p2p',
  $a$IF seller.user_id = uid THEN RAISE EXCEPTION 'You cannot buy your own aircraft'; END IF;$a$,
  $n$IF seller.user_id = uid THEN RAISE EXCEPTION 'You cannot buy your own aircraft'; END IF;
    IF round(abs(l.asking_price - l.depreciated_value), 2) > 0
       AND public.sc_flow_guard('P2P_AIRCRAFT',
             CASE WHEN l.asking_price > l.depreciated_value THEN uid ELSE seller.user_id END,
             CASE WHEN l.asking_price > l.depreciated_value THEN seller.user_id ELSE uid END,
             round(abs(l.asking_price - l.depreciated_value), 2), 'p2p:' || l.id::text,
             CASE WHEN l.asking_price > l.depreciated_value THEN buyer.id ELSE seller.id END,
             CASE WHEN l.asking_price > l.depreciated_value THEN seller.id ELSE buyer.id END)
           < round(abs(l.asking_price - l.depreciated_value), 2) THEN
      RAISE EXCEPTION 'This sale would move too much value between you and the seller (weekly player-to-player limit or a new account). Ask the seller to relist at the market value of % SC.', round(l.depreciated_value, 2);
    END IF;$n$);

COMMIT;

-- Post-check (read-only, run after the migration):
-- SELECT proname, position('/*CR80:' IN prosrc) > 0 AS patched FROM pg_proc
--  WHERE pronamespace = 'public'::regnamespace AND proname IN ('mx_perform','buy_used_aircraft');                  -- 2 x true
-- SELECT channel, enabled, log_only, pair_weekly_cap, payee_weekly_cap FROM public.sc_flow_channels ORDER BY 1;       -- 5 rows
-- SELECT has_function_privilege('authenticated','public.sc_flow_guard(text,uuid,uuid,numeric,text,uuid,uuid)','EXECUTE'); -- false
-- SELECT has_table_privilege('authenticated','public.sc_pair_flows','SELECT');                                          -- false
