-- 0140 · CR-55b Ranking reputacji w leaderboardzie (zakładka "Reputation")
-- Ręczna, powtarzalna migracja (PROD). Wymaga 0139. Tylko odczyt danych gry: nic nie zmienia ocen, wycen ani ledgera.
--
-- * get_reputation_leaderboard(p_limit): TOP N firm (nie-osobistych) z co najmniej reputation_leaderboard_min_flights ocenionymi lotami
--   (domyślnie 5, ta sama granica co "New airline" w Dossier) + wiersz wywołującego, jeśli jest poza TOP N.
--   Zwraca tylko to, co i tak jest publiczne w Dossier: liczbę, pasmo i liczbę ocenionych lotów. Bez składowych.
-- * Bez snapshotu: company_reputation to jeden wiersz na firmę, a ranking czyta częściowy indeks (score DESC) i LIMIT.
-- Rollback: DROP FUNCTION public.get_reputation_leaderboard(integer); DROP INDEX public.company_reputation_rank;
--           DELETE FROM public.economy_config WHERE key='reputation_leaderboard_min_flights';

BEGIN;

-- CHECK z 0139 (reputation_config_ok) odrzuciłby nowy klucz: najpierw rozszerzamy funkcję (zakres 1..100), potem INSERT.
CREATE OR REPLACE FUNCTION public.reputation_config_ok(p_key text, p_value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE
    WHEN p_key NOT LIKE 'reputation\_%' THEN true
    WHEN p_key IN ('reputation_enabled','reputation_freelancer_enabled') THEN jsonb_typeof(p_value) = 'boolean'
    WHEN jsonb_typeof(p_value) <> 'number' THEN false
    WHEN p_key = 'reputation_leaderboard_min_flights' THEN (p_value #>> '{}')::numeric BETWEEN 1 AND 100
    ELSE (p_value #>> '{}')::numeric BETWEEN
      CASE WHEN p_key IN ('reputation_alpha') THEN 0.005
           WHEN p_key IN ('reputation_weight_min','reputation_weight_max') THEN 0.05
           WHEN p_key IN ('reputation_punct_block_factor') THEN 1
           WHEN p_key IN ('reputation_punct_zero_factor') THEN 1.05
           WHEN p_key IN ('reputation_daily_positive_cap') THEN 1
           ELSE 0 END
    AND
      CASE WHEN p_key IN ('reputation_alpha') THEN 0.5
           WHEN p_key LIKE 'reputation\_w\_%' THEN 1
           WHEN p_key LIKE 'reputation\_landing\_%' OR p_key LIKE 'reputation\_cap\_%' OR p_key LIKE 'reputation\_%\_r'
             OR p_key IN ('reputation_divert_completion','reputation_mx_overdue') THEN 100
           WHEN p_key LIKE 'reputation\_%\_w' THEN 3
           WHEN p_key IN ('reputation_punct_grace_min','reputation_punct_taxi_min') THEN 240
           WHEN p_key IN ('reputation_early_cutoff_pct') THEN 1
           WHEN p_key IN ('reputation_punct_block_factor') THEN 3
           WHEN p_key IN ('reputation_punct_zero_factor') THEN 5
           WHEN p_key IN ('reputation_min_block_minutes') THEN 240
           WHEN p_key IN ('reputation_daily_positive_cap') THEN 500
           WHEN p_key IN ('reputation_weight_min','reputation_weight_max') THEN 5
           WHEN p_key LIKE 'reputation\_%\_pct' THEN 0.5
           WHEN p_key IN ('reputation_new_company_lookback_days') THEN 365
           ELSE 0 END
  END $$;

INSERT INTO public.economy_config (key, value, description) VALUES
 ('reputation_leaderboard_min_flights', '5', 'CR-55b: rated flights required to appear in the reputation ranking (same as the Dossier "New airline" threshold).')
ON CONFLICT (key) DO NOTHING;

CREATE INDEX IF NOT EXISTS company_reputation_rank ON public.company_reputation (score DESC, counted_flights DESC, company_id)
  WHERE counted_flights >= 1;

CREATE OR REPLACE FUNCTION public.get_reputation_leaderboard(p_limit integer DEFAULT 50)
RETURNS TABLE(rank bigint, company_name text, icao_code text, home_base_icao text, is_supporter boolean,
              score integer, band text, rated_flights integer, is_me boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE min_f integer := greatest(1, coalesce(economy_number_or('reputation_leaderboard_min_flights', 5), 5))::int;
        lim integer := least(100, greatest(1, coalesce(p_limit, 50)));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  WITH ranked AS (
    SELECT row_number() OVER (ORDER BY r.score DESC, r.counted_flights DESC, c.icao_code) AS rk,
           c.name, c.icao_code, c.home_base_icao, c.is_supporter, r.score, r.counted_flights, c.user_id = auth.uid() AS me
      FROM company_reputation r JOIN companies c ON c.id = r.company_id
     WHERE r.counted_flights >= min_f AND NOT c.is_personal)
  SELECT x.rk, x.name, x.icao_code, x.home_base_icao, x.is_supporter, round(x.score)::int, reputation_band(x.score),
         x.counted_flights, x.me
    FROM ranked x
   WHERE x.rk <= lim OR x.me
   ORDER BY x.rk;
END $$;
REVOKE ALL ON FUNCTION public.get_reputation_leaderboard(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_reputation_leaderboard(integer) TO authenticated;

COMMIT;

-- Post-check (tylko odczyt):
-- SELECT to_regprocedure('public.get_reputation_leaderboard(integer)') IS NOT NULL;   -- true
-- SELECT count(*) FROM public.company_reputation WHERE counted_flights >= 5;          -- ile firm jest dziś w rankingu
