-- 0154 — CR-64: League Seasons & Trophies (extension of CR-41 / CR-41b).
-- Manual, replayable migration (Supabase SQL Editor: DEV first, then PROD). Run it BEFORE deploying the frontend of CR-64.
-- Requires: 0114/0116/0118 (specialization_* tables, 11 leagues, league grid), 0128 (flight_career_facts), 0130+ (nothing else),
--           is_admin(), company_ledger, coop_cargo_legs (0117), and — for the Dossier patch — get_public_company_profile with the
--           0128 'leagues_as_of' key. The pre-check below aborts cleanly if something is missing.
--
-- What it does
--   * Seasons: public.league_seasons. One Beta Season (code BETA, no end date) is created now and covers the whole history
--     (= the all-time ranking). It is closed MANUALLY in /admin on the day Live starts (admin_close_beta_season). After that the
--     seasons are calendar quarters (economy_config.league_season_months = 3, or 1 = monthly), opened and closed by pg_cron
--     (league_season_tick, hourly). The first Live season runs to the end of the current period; if fewer than
--     league_season_min_first_days (45) remain, it runs to the end of the next one.
--   * Ranking per season: league_season_ranks / league_season_grid, the same 11 leagues and the same rules as 0118, computed ONLY
--     from the slim specialization_flight_facts of the season window (completed_at) — no JSONB, no flights scan. Rebuilt lazily
--     at most every 15 min (same rhythm and the same read path as the all-time snapshot) and once more before finalisation.
--   * Season-only anti-farming (the all-time ranking is untouched): at most league_season_pair_daily_cap (2) flights per company,
--     airport pair (either direction) and UTC day count in the counter/sum leagues (bush, ga, bizjet, regional, longhaul, cargo,
--     freighters, contracts); Butter Boss needs league_season_butter_min_landings (20) landings (tier grid keeps 5);
--     a medal needs league_season_trophy_min_flights (5) flights of the company in that league; ties share the medal (rank()).
--   * Closing: OPEN -> CLOSING at ends_at (the next season opens at once) -> CLOSED after league_season_finalize_hours (48):
--     final rebuild, TOP-3 per league -> league_trophies (name/ICAO snapshot, never rewritten; a revoke is a flag only).
--     The 48 h window is for late PIREP settlements and for the admin to void exploits. Finalisation is idempotent.
--     Beta Season finalisation also grants the BETA_PILOT badge to every pilot with >= beta_pilot_min_flights ACARS flights.
--   * Exploit handling (admin): void a single flight (league_fact_voids), exclude a company from one league or from all leagues of
--     a season (league_season_exclusions), revoke a trophy. CR-60 CLAWBACK voids the flight automatically (trigger on
--     company_ledger FLIGHT_CLAWBACK; it can never fail the ledger insert). A void sets specialization_flight_facts.is_acars=false
--     (the flight leaves ALL league rankings, all-time included, at the next rebuild) and remembers the old value for a revoke.
--   * Rewards are cosmetic only: nothing touches company_ledger, settled flights, quotes or the ACARS gateway.
--   * Client entry point: get_specialization_leaderboard(p_league, p_scope DEFAULT 'season') — one request, season counter and
--     own position included (no extra query, no polling). p_scope='alltime' returns exactly the 0118 payload.
--   * Dossier: get_public_company_profile gets 'season_trophies' (<= 50 rows) and 'beta_pilot' in the SAME request
--     (anchor patch /*CR64:trophies*/, same technique as 0128/0133).
--
-- Rollback (if ever needed; trophies and badges are data, export them first if you want to keep them):
--   SELECT cron.unschedule('smoothsky-league-season');
--   DROP TRIGGER IF EXISTS league_clawback_void ON public.company_ledger;
--   DROP TRIGGER IF EXISTS league_fact_icao ON public.specialization_flight_facts;
--   UPDATE specialization_flight_facts ff SET is_acars = v.was_acars FROM league_fact_voids v WHERE v.flight_id = ff.flight_id AND v.revoked_at IS NULL;
--   DROP FUNCTION public.get_specialization_leaderboard(text, text);  -- then re-run the get_specialization_leaderboard(text) block of 0118
--   (Dossier: re-run get_public_company_profile from 0139/0133 definitions)
--   DROP TABLE public.league_trophies, public.user_badges, public.league_season_exclusions, public.league_fact_voids,
--     public.league_season_grid, public.league_season_ranks, public.league_seasons;
--   ALTER TABLE economy_config DROP CONSTRAINT league_config_bounds; DELETE FROM economy_config WHERE key LIKE 'league\_season\_%' OR key = 'beta_pilot_min_flights';

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.specialization_flight_facts') IS NULL OR to_regclass('public.specialization_league_grid') IS NULL
    THEN RAISE EXCEPTION '0154 needs 0114 + 0118 (CR-41 / CR-41b) first'; END IF;
  IF to_regclass('public.flight_career_facts') IS NULL THEN RAISE EXCEPTION '0154 needs 0128 (flight_career_facts) first'; END IF;
  IF to_regclass('public.coop_cargo_legs') IS NULL THEN RAISE EXCEPTION '0154 needs 0117 (coop_cargo_legs) first'; END IF;
  IF to_regclass('public.company_ledger') IS NULL THEN RAISE EXCEPTION '0154 needs public.company_ledger'; END IF;
  IF to_regprocedure('public.is_admin()') IS NULL THEN RAISE EXCEPTION '0154 needs public.is_admin()'; END IF;
  IF to_regprocedure('public.refresh_specialization_leagues(boolean)') IS NULL THEN RAISE EXCEPTION '0154 needs refresh_specialization_leagues'; END IF;
END $$;

-- 1) Settings (change with UPDATE economy_config SET value = '<n>'::jsonb WHERE key = ...; bounds enforced by a CHECK) ------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('league_season_months',            '3',  'CR-64: season length in months (3 = calendar quarters, 1 = calendar months). Applies from the NEXT season; never shortens the running one.'),
 ('league_season_finalize_hours',    '48', 'CR-64: hours between a season''s end and its trophies (late PIREP settlements, admin voids).'),
 ('league_season_trophy_min_flights','5',  'CR-64: minimum flights of a company in a league during the season to earn a TOP-3 medal.'),
 ('league_season_butter_min_landings','20','CR-64: Butter Boss season ranking needs at least this many valid ACARS landings (the per-tier grid keeps 5).'),
 ('league_season_pair_daily_cap',    '2',  'CR-64: season counters count at most this many flights per company, airport pair (either direction) and UTC day.'),
 ('league_season_min_first_days',    '45', 'CR-64: if fewer days remain in the period when Live starts, the first Live season runs to the end of the next period.'),
 ('beta_pilot_min_flights',          '5',  'CR-64: ACARS flights in the Beta Season needed for the Beta Pilot badge.')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.league_config_ok(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN k NOT LIKE 'league\_season\_%' AND k <> 'beta_pilot_min_flights' THEN true
    WHEN v IS NULL OR jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,4}$' THEN false
    WHEN k = 'league_season_months'             THEN (v #>> '{}')::int IN (1, 3)
    WHEN k = 'league_season_finalize_hours'     THEN (v #>> '{}')::int BETWEEN 0 AND 168
    WHEN k = 'league_season_trophy_min_flights' THEN (v #>> '{}')::int BETWEEN 1 AND 200
    WHEN k = 'league_season_butter_min_landings' THEN (v #>> '{}')::int BETWEEN 5 AND 500
    WHEN k = 'league_season_pair_daily_cap'     THEN (v #>> '{}')::int BETWEEN 1 AND 50
    WHEN k = 'league_season_min_first_days'     THEN (v #>> '{}')::int BETWEEN 0 AND 120
    WHEN k = 'beta_pilot_min_flights'           THEN (v #>> '{}')::int BETWEEN 1 AND 500
    ELSE false END
$$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'league_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT league_config_bounds CHECK (public.league_config_ok(key, value));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.league_cfg(k text, d int) RETURNS int
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce((SELECT CASE WHEN jsonb_typeof(value) = 'number' AND (value #>> '{}') ~ '^[0-9]{1,4}$' THEN (value #>> '{}')::int END FROM public.economy_config WHERE key = k), d)
$$;

-- 2) Tables ------------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.league_seasons (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         text NOT NULL UNIQUE,
  name         text NOT NULL,
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz,
  status       text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSING','CLOSED')),
  refreshed_at timestamptz,
  closed_at    timestamptz,
  closed_by    uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS league_seasons_one_open ON public.league_seasons ((true)) WHERE status = 'OPEN';

CREATE TABLE IF NOT EXISTS public.league_season_ranks (
  season_id  uuid    NOT NULL REFERENCES public.league_seasons(id) ON DELETE CASCADE,
  league     text    NOT NULL,
  company_id uuid    NOT NULL,
  rank       integer NOT NULL,
  value      numeric NOT NULL,
  secondary  numeric NOT NULL DEFAULT 0,
  flights    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (season_id, league, company_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS league_season_ranks_rank ON public.league_season_ranks (season_id, league, rank);

CREATE TABLE IF NOT EXISTS public.league_season_grid (
  season_id  uuid     NOT NULL REFERENCES public.league_seasons(id) ON DELETE CASCADE,
  league     text     NOT NULL,
  slot       text     NOT NULL,
  sort       smallint NOT NULL DEFAULT 0,
  company_id uuid     NOT NULL,
  value      numeric  NOT NULL,
  flights    integer  NOT NULL,
  PRIMARY KEY (season_id, league, slot)
);

CREATE TABLE IF NOT EXISTS public.league_fact_voids (
  flight_id  uuid PRIMARY KEY,
  source     text NOT NULL CHECK (source IN ('CLAWBACK','ADMIN')),
  reason     text,
  was_acars  boolean NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.league_season_exclusions (
  id         bigserial PRIMARY KEY,
  season_id  uuid NOT NULL REFERENCES public.league_seasons(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  league     text,                                  -- NULL = every league of the season
  reason     text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS league_season_exclusions_season ON public.league_season_exclusions (season_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.league_trophies (
  id               bigserial PRIMARY KEY,
  season_id        uuid NOT NULL REFERENCES public.league_seasons(id),
  league           text NOT NULL,
  place            smallint NOT NULL CHECK (place BETWEEN 1 AND 3),
  company_id       uuid NOT NULL,
  company_name     text NOT NULL,
  icao_code        text,
  value            numeric NOT NULL,
  flights          integer NOT NULL,
  awarded_at       timestamptz NOT NULL DEFAULT now(),
  revoked_at       timestamptz,
  revoked_reason   text,
  UNIQUE (season_id, league, company_id)
);
CREATE INDEX IF NOT EXISTS league_trophies_company ON public.league_trophies (company_id, awarded_at DESC);

CREATE TABLE IF NOT EXISTS public.user_badges (
  user_id    uuid NOT NULL,
  badge      text NOT NULL,
  season_id  uuid REFERENCES public.league_seasons(id),
  awarded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, badge)
);

-- Trophies are history: only the revoke flag may change, nothing is ever deleted.
CREATE OR REPLACE FUNCTION public.league_trophies_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Trophies cannot be deleted (revoke instead)' USING ERRCODE = '42501'; END IF;
  IF (NEW.season_id, NEW.league, NEW.place, NEW.company_id, NEW.company_name, NEW.icao_code, NEW.value, NEW.flights, NEW.awarded_at)
     IS DISTINCT FROM (OLD.season_id, OLD.league, OLD.place, OLD.company_id, OLD.company_name, OLD.icao_code, OLD.value, OLD.flights, OLD.awarded_at)
    THEN RAISE EXCEPTION 'Trophies are frozen (only revoked_at / revoked_reason may change)' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS league_trophies_guard ON public.league_trophies;
CREATE TRIGGER league_trophies_guard BEFORE UPDATE OR DELETE ON public.league_trophies
  FOR EACH ROW EXECUTE FUNCTION public.league_trophies_guard();

ALTER TABLE public.league_seasons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.league_season_ranks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.league_season_grid ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.league_fact_voids ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.league_season_exclusions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.league_trophies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_badges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.league_seasons, public.league_season_ranks, public.league_season_grid, public.league_fact_voids,
  public.league_season_exclusions, public.league_trophies, public.user_badges FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.league_seasons, public.league_season_ranks, public.league_season_grid, public.league_fact_voids,
  public.league_season_exclusions, public.league_trophies, public.user_badges TO service_role;

-- 3) Facts: airport pair (for the season pair cap) — filled once for existing rows, by trigger for new ones -------------------------
ALTER TABLE public.specialization_flight_facts
  ADD COLUMN IF NOT EXISTS origin_icao text,
  ADD COLUMN IF NOT EXISTS dest_icao   text;
CREATE INDEX IF NOT EXISTS specialization_flight_facts_completed ON public.specialization_flight_facts (completed_at);

UPDATE public.specialization_flight_facts ff SET origin_icao = f.origin_icao, dest_icao = f.destination_icao
  FROM public.flights f WHERE f.id = ff.flight_id AND (ff.origin_icao IS NULL OR ff.dest_icao IS NULL);

CREATE OR REPLACE FUNCTION public.league_fact_icao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.origin_icao IS NULL OR NEW.dest_icao IS NULL THEN
    SELECT f.origin_icao, f.destination_icao INTO NEW.origin_icao, NEW.dest_icao FROM public.flights f WHERE f.id = NEW.flight_id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS league_fact_icao ON public.specialization_flight_facts;
CREATE TRIGGER league_fact_icao BEFORE INSERT ON public.specialization_flight_facts
  FOR EACH ROW EXECUTE FUNCTION public.league_fact_icao();

-- 4) Voids -------------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.league_void_apply(p_flight uuid, p_source text, p_reason text, p_by uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE was boolean;
BEGIN
  SELECT is_acars INTO was FROM public.specialization_flight_facts WHERE flight_id = p_flight;
  IF NOT FOUND THEN RETURN false; END IF;                       -- not a league fact (never counted) — nothing to void
  INSERT INTO public.league_fact_voids (flight_id, source, reason, was_acars, created_by)
    VALUES (p_flight, p_source, left(p_reason, 300), was, p_by)
    ON CONFLICT (flight_id) DO UPDATE SET revoked_at = NULL, source = excluded.source, reason = excluded.reason,
      created_by = excluded.created_by, created_at = now(), was_acars = CASE WHEN public.league_fact_voids.revoked_at IS NULL THEN public.league_fact_voids.was_acars ELSE excluded.was_acars END;
  UPDATE public.specialization_flight_facts SET is_acars = false WHERE flight_id = p_flight;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.league_clawback_void() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE fid uuid;
BEGIN
  BEGIN
    fid := substring(NEW.idempotency_key FROM 'flight:([0-9a-fA-F-]{36}):CLAWBACK')::uuid;
    IF fid IS NOT NULL THEN PERFORM public.league_void_apply(fid, 'CLAWBACK', 'CR-60 clawback', NULL); END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'league_clawback_void: %', SQLERRM;          -- never block a ledger insert
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS league_clawback_void ON public.company_ledger;
CREATE TRIGGER league_clawback_void AFTER INSERT ON public.company_ledger
  FOR EACH ROW WHEN (NEW.entry_type = 'FLIGHT_CLAWBACK') EXECUTE FUNCTION public.league_clawback_void();

-- backfill: clawbacks booked before this migration
SELECT public.league_void_apply(m.fid, 'CLAWBACK', 'CR-60 clawback (backfill)', NULL)
FROM (SELECT DISTINCT substring(idempotency_key FROM 'flight:([0-9a-fA-F-]{36}):CLAWBACK')::uuid AS fid
        FROM public.company_ledger WHERE entry_type = 'FLIGHT_CLAWBACK') m
WHERE m.fid IS NOT NULL;

-- 5) Period helpers ----------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.league_period_end(p_start timestamptz, p_months int) RETURNS timestamptz
LANGUAGE sql IMMUTABLE AS $$
  SELECT (date_trunc(CASE WHEN p_months = 3 THEN 'quarter' ELSE 'month' END, p_start AT TIME ZONE 'UTC')
          + make_interval(months => p_months)) AT TIME ZONE 'UTC'
$$;

CREATE OR REPLACE FUNCTION public.league_period_name(p_start timestamptz, p_months int) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_months = 3
    THEN ARRAY[to_char(p_start AT TIME ZONE 'UTC', 'YYYY"Q"Q'), 'Q' || to_char(p_start AT TIME ZONE 'UTC', 'Q YYYY')]
    ELSE ARRAY[to_char(p_start AT TIME ZONE 'UTC', 'YYYY"M"MM'), to_char(p_start AT TIME ZONE 'UTC', 'FMMonth YYYY')] END
$$;

CREATE OR REPLACE FUNCTION public.league_season_open_next(p_start timestamptz, p_first boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE m int := public.league_cfg('league_season_months', 3); e timestamptz; nm text[]; c text; id uuid;
BEGIN
  e := public.league_period_end(p_start, m);
  IF p_first AND e - p_start < make_interval(days => public.league_cfg('league_season_min_first_days', 45)) THEN
    e := public.league_period_end(e, m);
  END IF;
  nm := public.league_period_name(p_start, m);
  c := nm[1];
  IF EXISTS (SELECT 1 FROM public.league_seasons WHERE code = c) THEN c := c || '-' || to_char(p_start AT TIME ZONE 'UTC', 'MMDD'); END IF;
  INSERT INTO public.league_seasons (code, name, starts_at, ends_at, status) VALUES (c, nm[2], p_start, e, 'OPEN') RETURNING league_seasons.id INTO id;
  RETURN id;
END $$;

-- The Beta Season: one open season without end that covers the whole history.
INSERT INTO public.league_seasons (code, name, starts_at, ends_at, status)
SELECT 'BETA', 'Beta Season', timestamptz '2000-01-01 00:00:00+00', NULL, 'OPEN'
WHERE NOT EXISTS (SELECT 1 FROM public.league_seasons);

-- 6) Season ranking (internal) ---------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.league_season_refresh(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s public.league_seasons%ROWTYPE;
  cap int := public.league_cfg('league_season_pair_daily_cap', 2);
  bmin int := public.league_cfg('league_season_butter_min_landings', 20);
BEGIN
  SELECT * INTO s FROM public.league_seasons WHERE id = p_id;
  IF NOT FOUND OR s.status = 'CLOSED' THEN RETURN; END IF;

  DELETE FROM public.league_season_ranks WHERE season_id = p_id;
  DELETE FROM public.league_season_grid  WHERE season_id = p_id;

  IF to_regclass('pg_temp._lsf') IS NULL THEN
    CREATE TEMP TABLE _lsf (LIKE public.specialization_flight_facts, icao_code text, pair_rn bigint) ON COMMIT DROP;
  ELSE
    TRUNCATE _lsf;
  END IF;
  INSERT INTO _lsf
  SELECT ff.*, c.icao_code,
         CASE WHEN ff.origin_icao IS NULL OR ff.dest_icao IS NULL THEN 1
              ELSE row_number() OVER (PARTITION BY ff.company_id, least(ff.origin_icao, ff.dest_icao), greatest(ff.origin_icao, ff.dest_icao),
                                                   (ff.completed_at AT TIME ZONE 'UTC')::date
                                      ORDER BY ff.completed_at, ff.flight_id) END
    FROM public.specialization_flight_facts ff
    JOIN public.companies c ON c.id = ff.company_id AND NOT c.is_personal
   WHERE ff.is_acars AND ff.completed_at >= s.starts_at AND (s.ends_at IS NULL OR ff.completed_at < s.ends_at);

  INSERT INTO public.league_season_ranks (season_id, league, company_id, rank, value, secondary, flights)
  WITH facts AS (SELECT * FROM _lsf),
  fc AS (SELECT * FROM _lsf WHERE pair_rn <= cap),
  agg AS (
    SELECT 'bush'::text AS league, company_id, icao_code, count(*)::numeric AS value, sum(hours) AS secondary, count(*)::int AS flights
      FROM fc WHERE NOT is_ferry AND is_bush GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'globetrotter', g.company_id, g.icao_code, count(DISTINCT g.country), max(g.flights), max(g.flights)
      FROM (SELECT company_id, icao_code, x.country, count(*) OVER (PARTITION BY company_id) / 2 AS flights
              FROM facts CROSS JOIN LATERAL (VALUES (origin_country), (dest_country)) x(country)
             WHERE NOT is_ferry) g
     WHERE nullif(g.country, '') IS NOT NULL
     GROUP BY g.company_id, g.icao_code
    UNION ALL
    SELECT 'ga', company_id, icao_code, sum(hours), count(*), count(*)
      FROM fc WHERE NOT is_ferry AND tier IN (1, 2) GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'bizjet', company_id, icao_code, sum(vip_revenue), sum(hours), count(*)
      FROM fc WHERE NOT is_ferry AND tier = 4 GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'regional', company_id, icao_code, sum(passengers), count(*), count(*)
      FROM fc WHERE NOT is_ferry AND tier = 5 GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'longhaul', company_id, icao_code, sum(distance_nm), count(*), count(*)
      FROM fc WHERE NOT is_ferry AND (tier >= 6 OR distance_nm > 1500) GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'cargo', company_id, icao_code, sum(cargo_kg), count(*), count(*)
      FROM fc WHERE NOT is_ferry AND cargo_kg > 0 GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'butter', company_id, icao_code, round(avg(landing_vs_abs), 1), count(*), count(*)
      FROM facts WHERE landing_vs_abs >= 5 GROUP BY company_id, icao_code HAVING count(*) >= bmin
    UNION ALL
    SELECT 'freighters', company_id, icao_code, sum(freight_kg), count(*), count(*)
      FROM fc WHERE NOT is_ferry AND (is_freighter OR is_relay) AND freight_kg > 0 GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'contracts', company_id, icao_code, count(*), sum(mission_payout), count(*)
      FROM fc WHERE mission_kind IS NOT NULL AND NOT mission_late GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'coop', l.company_id, c.icao_code, count(*),
           (SELECT count(DISTINCT o.company_id) FROM public.coop_cargo_legs o
             JOIN public.companies oc ON oc.id = o.company_id AND NOT oc.is_personal AND oc.user_id <> c.user_id
            WHERE o.status = 'SETTLED' AND o.payout_amount > 0
              AND o.settled_at >= s.starts_at AND (s.ends_at IS NULL OR o.settled_at < s.ends_at)
              AND o.contract_id IN (SELECT m.contract_id FROM public.coop_cargo_legs m
                                     WHERE m.company_id = l.company_id AND m.status = 'SETTLED' AND m.payout_amount > 0
                                       AND m.settled_at >= s.starts_at AND (s.ends_at IS NULL OR m.settled_at < s.ends_at))),
           count(*)
      FROM public.coop_cargo_legs l
      JOIN public.companies c ON c.id = l.company_id AND NOT c.is_personal
     WHERE l.status = 'SETTLED' AND l.payout_amount > 0
       AND l.settled_at >= s.starts_at AND (s.ends_at IS NULL OR l.settled_at < s.ends_at)
     GROUP BY l.company_id, c.icao_code, c.user_id
  ),
  kept AS (
    SELECT a.* FROM agg a
     WHERE NOT EXISTS (SELECT 1 FROM public.league_season_exclusions x
                        WHERE x.season_id = p_id AND x.company_id = a.company_id AND x.revoked_at IS NULL
                          AND (x.league IS NULL OR x.league = a.league))
       AND (a.league = 'butter' OR (a.league = 'bizjet' AND (a.value > 0 OR a.secondary > 0)) OR a.value > 0)
  )
  SELECT p_id, league, company_id,
         row_number() OVER (PARTITION BY league ORDER BY CASE WHEN league = 'butter' THEN value ELSE -value END, secondary DESC, icao_code)::int,
         round(value, 2), round(coalesce(secondary, 0), 2), flights
    FROM kept;

  -- grids: Butter by tier (min 5 landings), Freighters by tier, Contract leaders by mission kind
  INSERT INTO public.league_season_grid (season_id, league, slot, sort, company_id, value, flights)
  SELECT DISTINCT ON (g.slot) p_id, 'butter', g.slot, g.sort, g.company_id, g.value, g.flights
    FROM (SELECT 'T' || f.tier AS slot, f.tier::smallint AS sort, f.company_id, f.icao_code,
                 round(avg(f.landing_vs_abs), 1) AS value, count(*)::int AS flights
            FROM _lsf f
           WHERE f.tier IS NOT NULL AND f.landing_vs_abs >= 5
             AND NOT EXISTS (SELECT 1 FROM public.league_season_exclusions x WHERE x.season_id = p_id AND x.company_id = f.company_id AND x.revoked_at IS NULL AND (x.league IS NULL OR x.league = 'butter'))
           GROUP BY f.tier, f.company_id, f.icao_code HAVING count(*) >= 5) g
   ORDER BY g.slot, g.value, g.flights DESC, g.icao_code;

  INSERT INTO public.league_season_grid (season_id, league, slot, sort, company_id, value, flights)
  SELECT DISTINCT ON (g.slot) p_id, 'freighters', g.slot, g.sort, g.company_id, g.value, g.flights
    FROM (SELECT 'T' || f.tier AS slot, f.tier::smallint AS sort, f.company_id, f.icao_code,
                 round(sum(f.freight_kg), 2) AS value, count(*)::int AS flights
            FROM _lsf f
           WHERE f.pair_rn <= cap AND NOT f.is_ferry AND f.tier IS NOT NULL AND (f.is_freighter OR f.is_relay) AND f.freight_kg > 0
             AND NOT EXISTS (SELECT 1 FROM public.league_season_exclusions x WHERE x.season_id = p_id AND x.company_id = f.company_id AND x.revoked_at IS NULL AND (x.league IS NULL OR x.league = 'freighters'))
           GROUP BY f.tier, f.company_id, f.icao_code) g
   ORDER BY g.slot, g.value DESC, g.flights DESC, g.icao_code;

  INSERT INTO public.league_season_grid (season_id, league, slot, sort, company_id, value, flights)
  SELECT DISTINCT ON (g.slot) p_id, 'contracts', g.slot, g.sort, g.company_id, g.value, g.flights
    FROM (SELECT f.mission_kind AS slot,
                 CASE f.mission_kind WHEN 'MEDEVAC' THEN 1 WHEN 'AOG' THEN 2 WHEN 'VIP' THEN 3 WHEN 'GROUP' THEN 4 WHEN 'RELIEF' THEN 5 ELSE 6 END::smallint AS sort,
                 f.company_id, f.icao_code, count(*)::numeric AS value, count(*)::int AS flights, sum(f.mission_payout) AS payout
            FROM _lsf f
           WHERE f.pair_rn <= cap AND f.mission_kind IS NOT NULL AND NOT f.mission_late
             AND NOT EXISTS (SELECT 1 FROM public.league_season_exclusions x WHERE x.season_id = p_id AND x.company_id = f.company_id AND x.revoked_at IS NULL AND (x.league IS NULL OR x.league = 'contracts'))
           GROUP BY f.mission_kind, f.company_id, f.icao_code) g
   ORDER BY g.slot, g.value DESC, g.payout DESC, g.icao_code;

  UPDATE public.league_seasons SET refreshed_at = now() WHERE id = p_id;
END $$;

-- Lazy refresh of the running seasons (at most every 15 min, one refresher at a time, never waits).
CREATE OR REPLACE FUNCTION public.league_season_refresh_due(p_force boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record;
BEGIN
  IF NOT pg_try_advisory_xact_lock(4141042) THEN RETURN; END IF;
  FOR r IN SELECT id FROM public.league_seasons
            WHERE status IN ('OPEN','CLOSING') AND (p_force OR refreshed_at IS NULL OR refreshed_at < now() - interval '15 minutes')
  LOOP
    PERFORM public.league_season_refresh(r.id);
  END LOOP;
END $$;

-- 7) Finalisation + tick -----------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.league_season_finalize(p_id uuid, p_by uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.league_seasons%ROWTYPE; tmin int := public.league_cfg('league_season_trophy_min_flights', 5); n_t int; n_b int := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(4141043);
  SELECT * INTO s FROM public.league_seasons WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown season' USING ERRCODE = '22023'; END IF;
  IF s.status = 'CLOSED' THEN RETURN jsonb_build_object('ok', true, 'already', true); END IF;
  IF s.status = 'OPEN' THEN RAISE EXCEPTION 'Season is still open' USING ERRCODE = '22023'; END IF;

  PERFORM public.refresh_specialization_leagues(true);          -- ingest every flight settled so far
  PERFORM public.league_season_refresh(p_id);

  INSERT INTO public.league_trophies (season_id, league, place, company_id, company_name, icao_code, value, flights)
  SELECT p_id, t.league, t.place::smallint, t.company_id, c.name, c.icao_code, t.value, t.flights
    FROM (SELECT r.*, rank() OVER (PARTITION BY r.league ORDER BY CASE WHEN r.league = 'butter' THEN r.value ELSE -r.value END, -r.secondary) AS place
            FROM public.league_season_ranks r WHERE r.season_id = p_id AND r.flights >= tmin) t
    JOIN public.companies c ON c.id = t.company_id
   WHERE t.place <= 3
  ON CONFLICT (season_id, league, company_id) DO NOTHING;
  GET DIAGNOSTICS n_t = ROW_COUNT;

  IF s.code = 'BETA' THEN
    INSERT INTO public.user_badges (user_id, badge, season_id)
    SELECT k.operator_id, 'BETA_PILOT', p_id
      FROM public.flight_career_facts k
     WHERE k.is_acars AND k.operator_id IS NOT NULL AND k.completed_at < coalesce(s.ends_at, now())
     GROUP BY k.operator_id HAVING count(*) >= public.league_cfg('beta_pilot_min_flights', 5)
    ON CONFLICT (user_id, badge) DO NOTHING;
    GET DIAGNOSTICS n_b = ROW_COUNT;
  END IF;

  UPDATE public.league_seasons SET status = 'CLOSED', closed_at = now(), closed_by = p_by WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'trophies', n_t, 'beta_pilots', n_b);
END $$;

CREATE OR REPLACE FUNCTION public.league_season_tick() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s record; it int := 0; closed int := 0; fin int := 0; hrs int := public.league_cfg('league_season_finalize_hours', 48);
BEGIN
  LOOP                                                              -- also catches up if the cron was down for a whole period
    SELECT * INTO s FROM public.league_seasons WHERE status = 'OPEN' AND ends_at IS NOT NULL AND ends_at <= now() LIMIT 1;
    EXIT WHEN NOT FOUND OR it >= 24;
    it := it + 1;
    UPDATE public.league_seasons SET status = 'CLOSING' WHERE id = s.id;
    PERFORM public.league_season_open_next(s.ends_at, false);
    closed := closed + 1;
  END LOOP;
  FOR s IN SELECT id FROM public.league_seasons WHERE status = 'CLOSING' AND ends_at + make_interval(hours => hrs) <= now() ORDER BY ends_at LOOP
    BEGIN
      PERFORM public.league_season_finalize(s.id, NULL);
      fin := fin + 1;
    EXCEPTION WHEN others THEN
      RAISE WARNING 'league_season_finalize % failed: %', s.id, SQLERRM;
    END;
  END LOOP;
  PERFORM public.league_season_refresh_due(false);
  RETURN jsonb_build_object('closed', closed, 'finalized', fin);
END $$;

-- 8) Client RPC ------------------------------------------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_specialization_leaderboard(text);
CREATE OR REPLACE FUNCTION public.get_specialization_leaderboard(p_league text, p_scope text DEFAULT 'season')
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid();
  my_company uuid;
  sid uuid; srow public.league_seasons%ROWTYPE;
  result jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501'; END IF;
  IF p_league IS NULL OR p_league NOT IN ('bush','globetrotter','ga','bizjet','regional','longhaul','cargo','butter','freighters','contracts','coop') THEN
    RAISE EXCEPTION 'Unknown league' USING ERRCODE = '22023';
  END IF;
  IF p_scope IS NULL OR p_scope NOT IN ('season','alltime') THEN RAISE EXCEPTION 'Unknown scope' USING ERRCODE = '22023'; END IF;

  PERFORM public.refresh_specialization_leagues(false);
  SELECT c.id INTO my_company FROM public.companies c WHERE c.user_id = uid AND NOT c.is_personal LIMIT 1;

  IF p_scope = 'season' THEN
    PERFORM public.league_season_refresh_due(false);
    SELECT * INTO srow FROM public.league_seasons WHERE status = 'OPEN' LIMIT 1;
    IF FOUND THEN sid := srow.id; END IF;
  END IF;

  IF p_scope = 'season' AND sid IS NOT NULL THEN
    SELECT jsonb_build_object(
      'league', p_league, 'scope', 'season',
      'season', jsonb_build_object('code', srow.code, 'name', srow.name, 'starts_at', srow.starts_at, 'ends_at', srow.ends_at, 'status', srow.status),
      'refreshed_at', srow.refreshed_at,
      'total', (SELECT count(*) FROM public.league_season_ranks r WHERE r.season_id = sid AND r.league = p_league),
      'rows', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'rank', r.rank, 'company_name', c.name, 'icao_code', c.icao_code, 'home_base_icao', c.home_base_icao,
                 'is_supporter', c.is_supporter, 'value', r.value, 'secondary', r.secondary, 'flights', r.flights,
                 'is_me', c.id = my_company) ORDER BY r.rank)
        FROM public.league_season_ranks r JOIN public.companies c ON c.id = r.company_id
        WHERE r.season_id = sid AND r.league = p_league AND r.rank <= 25), '[]'::jsonb),
      'me', CASE WHEN my_company IS NULL THEN NULL ELSE (
        SELECT jsonb_build_object(
                 'rank', r.rank, 'company_name', c.name, 'icao_code', c.icao_code, 'home_base_icao', c.home_base_icao,
                 'is_supporter', c.is_supporter, 'value', r.value, 'secondary', coalesce(r.secondary, 0),
                 'flights', coalesce(r.flights, 0), 'is_me', true)
        FROM public.companies c
        LEFT JOIN public.league_season_ranks r ON r.company_id = c.id AND r.league = p_league AND r.season_id = sid
        WHERE c.id = my_company) END,
      'tiers', '[]'::jsonb,
      'grid', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'slot', g.slot, 'company_name', c.name, 'icao_code', c.icao_code, 'is_supporter', c.is_supporter,
                 'value', g.value, 'flights', g.flights, 'is_me', c.id = my_company) ORDER BY g.sort, g.slot)
        FROM public.league_season_grid g JOIN public.companies c ON c.id = g.company_id
        WHERE g.season_id = sid AND g.league = p_league), '[]'::jsonb)
    ) INTO result;
    RETURN result;
  END IF;

  -- all-time = the 0118 payload (also the fallback if, impossibly, no season is open)
  SELECT jsonb_build_object(
    'league', p_league, 'scope', 'alltime',
    'refreshed_at', (SELECT refreshed_at FROM public.specialization_league_state WHERE id),
    'total', (SELECT count(*) FROM public.specialization_league_ranks r WHERE r.league = p_league),
    'rows', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'rank', r.rank, 'company_name', c.name, 'icao_code', c.icao_code, 'home_base_icao', c.home_base_icao,
               'is_supporter', c.is_supporter, 'value', r.value, 'secondary', r.secondary, 'flights', r.flights,
               'is_me', c.id = my_company) ORDER BY r.rank)
      FROM public.specialization_league_ranks r JOIN public.companies c ON c.id = r.company_id
      WHERE r.league = p_league AND r.rank <= 25), '[]'::jsonb),
    'me', CASE WHEN my_company IS NULL THEN NULL ELSE (
      SELECT jsonb_build_object(
               'rank', r.rank, 'company_name', c.name, 'icao_code', c.icao_code, 'home_base_icao', c.home_base_icao,
               'is_supporter', c.is_supporter, 'value', r.value, 'secondary', coalesce(r.secondary, 0),
               'flights', coalesce(r.flights, 0), 'is_me', true)
      FROM public.companies c
      LEFT JOIN public.specialization_league_ranks r ON r.company_id = c.id AND r.league = p_league
      WHERE c.id = my_company) END,
    'tiers', CASE WHEN p_league <> 'butter' THEN '[]'::jsonb ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'tier', b.tier, 'company_name', c.name, 'icao_code', c.icao_code, 'is_supporter', c.is_supporter,
               'avg_vs', b.avg_vs, 'flights', b.flights, 'is_me', c.id = my_company) ORDER BY b.tier)
      FROM public.specialization_butter_tiers b JOIN public.companies c ON c.id = b.company_id), '[]'::jsonb) END,
    'grid', CASE WHEN p_league = 'butter' THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'slot', 'T' || b.tier, 'company_name', c.name, 'icao_code', c.icao_code, 'is_supporter', c.is_supporter,
               'value', b.avg_vs, 'flights', b.flights, 'is_me', c.id = my_company) ORDER BY b.tier)
      FROM public.specialization_butter_tiers b JOIN public.companies c ON c.id = b.company_id), '[]'::jsonb)
    ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'slot', g.slot, 'company_name', c.name, 'icao_code', c.icao_code, 'is_supporter', c.is_supporter,
               'value', g.value, 'flights', g.flights, 'is_me', c.id = my_company) ORDER BY g.sort, g.slot)
      FROM public.specialization_league_grid g JOIN public.companies c ON c.id = g.company_id
      WHERE g.league = p_league), '[]'::jsonb) END
  ) INTO result;
  RETURN result;
END $$;

-- 9) Admin RPCs (is_admin() on every one; every write names the admin and a reason) -----------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_league_season_overview() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result jsonb;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  PERFORM public.league_season_refresh_due(false);
  SELECT jsonb_build_object(
    'now', now(),
    'seasons', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'code', s.code, 'name', s.name, 'starts_at', s.starts_at, 'ends_at', s.ends_at,
                'status', s.status, 'refreshed_at', s.refreshed_at,
                'trophies', (SELECT count(*) FROM public.league_trophies t WHERE t.season_id = s.id AND t.revoked_at IS NULL)) ORDER BY s.starts_at DESC)
              FROM (SELECT * FROM public.league_seasons ORDER BY starts_at DESC LIMIT 12) s), '[]'::jsonb),
    'boards', coalesce((
      SELECT jsonb_agg(jsonb_build_object('season_id', s.id, 'code', s.code, 'status', s.status, 'rows', coalesce((
        SELECT jsonb_agg(jsonb_build_object('league', r.league, 'rank', r.rank, 'company_id', r.company_id, 'company_name', c.name,
                 'icao_code', c.icao_code, 'value', r.value, 'secondary', r.secondary, 'flights', r.flights) ORDER BY r.league, r.rank)
          FROM public.league_season_ranks r JOIN public.companies c ON c.id = r.company_id
         WHERE r.season_id = s.id AND r.rank <= 5), '[]'::jsonb)))
      FROM public.league_seasons s WHERE s.status IN ('OPEN','CLOSING')), '[]'::jsonb),
    'exclusions', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'season_id', x.season_id, 'company_id', x.company_id, 'company_name', c.name,
                'league', x.league, 'reason', x.reason, 'created_at', x.created_at) ORDER BY x.created_at DESC)
              FROM public.league_season_exclusions x JOIN public.companies c ON c.id = x.company_id
              JOIN public.league_seasons s ON s.id = x.season_id AND s.status IN ('OPEN','CLOSING')
             WHERE x.revoked_at IS NULL), '[]'::jsonb),
    'voids', coalesce((SELECT jsonb_agg(jsonb_build_object('flight_id', v.flight_id, 'flight_number', f.flight_number, 'source', v.source,
                'reason', v.reason, 'created_at', v.created_at) ORDER BY v.created_at DESC)
              FROM (SELECT * FROM public.league_fact_voids WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 20) v
              LEFT JOIN public.flights f ON f.id = v.flight_id), '[]'::jsonb),
    'trophies', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'season', s.code, 'league', t.league, 'place', t.place,
                'company_name', t.company_name, 'icao_code', t.icao_code, 'awarded_at', t.awarded_at, 'revoked_at', t.revoked_at) ORDER BY t.awarded_at DESC, t.league, t.place)
              FROM (SELECT * FROM public.league_trophies ORDER BY awarded_at DESC, id LIMIT 60) t JOIN public.league_seasons s ON s.id = t.season_id), '[]'::jsonb)
  ) INTO result;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.admin_league_exclude(p_season uuid, p_company uuid, p_league text, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.league_seasons%ROWTYPE; xid bigint;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023'; END IF;
  IF p_league IS NOT NULL AND p_league NOT IN ('bush','globetrotter','ga','bizjet','regional','longhaul','cargo','butter','freighters','contracts','coop')
    THEN RAISE EXCEPTION 'Unknown league' USING ERRCODE = '22023'; END IF;
  SELECT * INTO s FROM public.league_seasons WHERE id = p_season;
  IF NOT FOUND OR s.status = 'CLOSED' THEN RAISE EXCEPTION 'Season is closed or unknown' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = p_company) THEN RAISE EXCEPTION 'Unknown company' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.league_season_exclusions (season_id, company_id, league, reason, created_by)
    VALUES (p_season, p_company, p_league, left(btrim(p_reason), 300), auth.uid()) RETURNING id INTO xid;
  PERFORM public.league_season_refresh(p_season);
  RETURN jsonb_build_object('ok', true, 'id', xid);
END $$;

CREATE OR REPLACE FUNCTION public.admin_league_exclude_revoke(p_id bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE sid uuid;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  UPDATE public.league_season_exclusions x SET revoked_at = now()
    WHERE x.id = p_id AND x.revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM public.league_seasons s WHERE s.id = x.season_id AND s.status <> 'CLOSED')
    RETURNING x.season_id INTO sid;
  IF sid IS NULL THEN RETURN jsonb_build_object('ok', true, 'already', true); END IF;
  PERFORM public.league_season_refresh(sid);
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.admin_league_void_flight(p_flight uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023'; END IF;
  IF NOT public.league_void_apply(p_flight, 'ADMIN', btrim(p_reason), auth.uid())
    THEN RAISE EXCEPTION 'Flight is not a league fact' USING ERRCODE = '22023'; END IF;
  PERFORM public.league_season_refresh_due(true);
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.admin_league_void_revoke(p_flight uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE was boolean;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  UPDATE public.league_fact_voids SET revoked_at = now() WHERE flight_id = p_flight AND revoked_at IS NULL RETURNING was_acars INTO was;
  IF was IS NULL THEN RETURN jsonb_build_object('ok', true, 'already', true); END IF;
  UPDATE public.specialization_flight_facts SET is_acars = was WHERE flight_id = p_flight;
  PERFORM public.league_season_refresh_due(true);
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.admin_trophy_revoke(p_id bigint, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023'; END IF;
  UPDATE public.league_trophies SET revoked_at = now(), revoked_reason = left(btrim(p_reason), 300) WHERE id = p_id AND revoked_at IS NULL;
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.admin_league_season_finalize(p_season uuid, p_confirm text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF p_confirm IS DISTINCT FROM 'FINALIZE' THEN RAISE EXCEPTION 'Type FINALIZE to confirm' USING ERRCODE = '22023'; END IF;
  RETURN public.league_season_finalize(p_season, auth.uid());
END $$;

CREATE OR REPLACE FUNCTION public.admin_close_beta_season(p_live_at timestamptz, p_confirm text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE b public.league_seasons%ROWTYPE; live_ts timestamptz := coalesce(p_live_at, now()); nid uuid;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF p_confirm IS DISTINCT FROM 'CLOSE BETA' THEN RAISE EXCEPTION 'Type CLOSE BETA to confirm' USING ERRCODE = '22023'; END IF;
  IF live_ts > now() + interval '1 hour' THEN RAISE EXCEPTION 'Live date cannot be in the future' USING ERRCODE = '22023'; END IF;
  SELECT * INTO b FROM public.league_seasons WHERE code = 'BETA' AND status = 'OPEN' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Beta Season is not open' USING ERRCODE = '22023'; END IF;
  UPDATE public.league_seasons SET ends_at = live_ts, status = 'CLOSING' WHERE id = b.id;
  nid := public.league_season_open_next(live_ts, true);
  PERFORM public.league_season_refresh_due(true);
  RETURN jsonb_build_object('ok', true, 'live_season', nid, 'beta_finalizes_after_hours', public.league_cfg('league_season_finalize_hours', 48));
END $$;

-- 10) Dossier: trophies + Beta Pilot in the same request as league_badges (anchor patch, replay-safe) ------------------------------
DO $cr64$
DECLARE d text; pos int; old_t text; new_t text; fn text := 'public.get_public_company_profile(text)';
BEGIN
  d := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR64:trophies*/' IN d) > 0 THEN RAISE NOTICE 'CR64: Dossier already patched'; RETURN; END IF;
  old_t := $a$'leagues_as_of', (SELECT$a$;
  new_t := $b$'season_trophies', coalesce((SELECT jsonb_agg(jsonb_build_object('season', s.code, 'season_name', s.name, 'league', t.league, 'place', t.place) ORDER BY t.awarded_at DESC, t.place, t.league) FROM (SELECT * FROM public.league_trophies t0 WHERE t0.company_id = c.id AND t0.revoked_at IS NULL ORDER BY t0.awarded_at DESC, t0.place LIMIT 50) t JOIN public.league_seasons s ON s.id = t.season_id), '[]') /*CR64:trophies*/,
    'beta_pilot', EXISTS (SELECT 1 FROM public.user_badges ub WHERE ub.user_id = c.user_id AND ub.badge = 'BETA_PILOT'),
    'leagues_as_of', (SELECT$b$;
  pos := position(old_t IN d);
  IF pos = 0 THEN RAISE EXCEPTION 'CR-64 Dossier patch: anchor ''leagues_as_of'' missing in %', fn; END IF;
  IF position(old_t IN substr(d, pos + 1)) > 0 THEN RAISE EXCEPTION 'CR-64 Dossier patch: anchor not unique in %', fn; END IF;
  BEGIN
    EXECUTE replace(d, old_t, new_t);
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'CR-64 Dossier patch failed: % [%]', SQLERRM, SQLSTATE;
  END;
END $cr64$;

-- 11) Grants -----------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.league_config_ok(text,jsonb), public.league_cfg(text,int), public.league_fact_icao(), public.league_void_apply(uuid,text,text,uuid),
  public.league_clawback_void(), public.league_period_end(timestamptz,int), public.league_period_name(timestamptz,int),
  public.league_season_open_next(timestamptz,boolean), public.league_season_refresh(uuid), public.league_season_refresh_due(boolean),
  public.league_season_finalize(uuid,uuid), public.league_season_tick(), public.league_trophies_guard()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.league_season_tick(), public.league_season_finalize(uuid,uuid), public.league_season_refresh_due(boolean) TO service_role;

REVOKE ALL ON FUNCTION public.get_specialization_leaderboard(text,text), public.admin_league_season_overview(),
  public.admin_league_exclude(uuid,uuid,text,text), public.admin_league_exclude_revoke(bigint), public.admin_league_void_flight(uuid,text),
  public.admin_league_void_revoke(uuid), public.admin_trophy_revoke(bigint,text), public.admin_league_season_finalize(uuid,text),
  public.admin_close_beta_season(timestamptz,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_specialization_leaderboard(text,text), public.admin_league_season_overview(),
  public.admin_league_exclude(uuid,uuid,text,text), public.admin_league_exclude_revoke(bigint), public.admin_league_void_flight(uuid,text),
  public.admin_league_void_revoke(uuid), public.admin_trophy_revoke(bigint,text), public.admin_league_season_finalize(uuid,text),
  public.admin_close_beta_season(timestamptz,text) TO authenticated;

-- 12) Schedule (cron.schedule with an existing name updates the job, so a re-run does not duplicate it) ------------------------------
DO $$ BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    PERFORM cron.schedule('smoothsky-league-season', '5 * * * *', 'SELECT public.league_season_tick()');
  ELSE
    RAISE NOTICE 'pg_cron not installed: run SELECT public.league_season_tick(); hourly or enable pg_cron';
  END IF;
END $$;

-- 13) First fill of the Beta Season ranking -----------------------------------------------------------------------------------------
SELECT public.league_season_refresh(id) FROM public.league_seasons WHERE status = 'OPEN';

COMMIT;

-- Post-check (optional, read-only):
--   SELECT code, status, starts_at, ends_at, refreshed_at FROM public.league_seasons ORDER BY starts_at;
--   SELECT league, count(*) FROM public.league_season_ranks GROUP BY 1 ORDER BY 1;          -- Beta ≈ all-time (pair cap / Butter min differ)
--   SELECT position('/*CR64:trophies*/' IN pg_get_functiondef('public.get_public_company_profile(text)'::regprocedure)) > 0 AS dossier_patched;
--   SELECT jobname, schedule FROM cron.job WHERE jobname = 'smoothsky-league-season';
