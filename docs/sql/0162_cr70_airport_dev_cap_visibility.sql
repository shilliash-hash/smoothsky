-- 0162 · CR-70 · Airport development: show the airline's own daily cap on the airport card
-- Manual, replayable migration (Supabase SQL Editor, whole file). A second run changes nothing.
-- Requires 0155 (CR-65). Only airport_development_card(text) is replaced (same signature, same grants):
-- two new keys in the returned jsonb, my_today_pct and cap_pct. NO change to the limit itself, to airport_dev_ingest,
-- to airport_dev_facts, to progress, levels or any settled flight. The limit stays per company owner (companies.user_id)
-- and its value stays the existing key airport_dev_owner_daily_pct (Admin -> Rules slider, default 0.2).
--   my_today_pct : % of the bar that the caller (as company owner) has already credited at this airport since 00:00 UTC
--                  at the CURRENT level (same predicate as the cap in airport_dev_ingest); null when the caller owns no airline.
--   cap_pct      : the daily cap in % of the bar, read live from economy_config.
-- Cost: one indexed SUM over airport_dev_facts (icao, owner_id, completed_at), inside the call the card already makes.
BEGIN;

CREATE OR REPLACE FUNCTION public.airport_development_card(p_icao text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE st airport_dev_state%ROWTYPE; code text := upper(trim(p_icao)); op airport_special_ops%ROWTYPE; tpax numeric; tkg numeric;
  maxl int := airport_dev_cfg('airport_dev_max_level', 5)::int; pax numeric := 0; kg numeric := 0; airlines int := 0;
  day0 timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  mine numeric := NULL;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM airports WHERE icao = code) THEN RAISE EXCEPTION 'Unknown airport %', code; END IF;
  SELECT * INTO st FROM airport_dev_state WHERE icao = code;
  IF FOUND THEN
    SELECT coalesce(sum(x.pax * x.weight), 0), coalesce(sum(x.cargo_kg * x.weight), 0), count(DISTINCT x.owner_id)
      INTO pax, kg, airlines
      FROM airport_dev_facts x WHERE x.icao = code AND x.level = st.level AND NOT x.voided AND x.credit > 0;
    tpax := st.target_pax; tkg := st.target_cargo_kg;
    IF EXISTS (SELECT 1 FROM companies c WHERE c.user_id = auth.uid() AND NOT c.is_personal) THEN
      SELECT coalesce(sum(x.credit), 0) INTO mine FROM airport_dev_facts x
       WHERE x.icao = code AND x.owner_id = auth.uid() AND x.level = st.level AND NOT x.voided
         AND x.completed_at >= day0 AND x.completed_at < day0 + interval '1 day';
    END IF;
  ELSE
    SELECT g.pax, g.cargo_kg INTO tpax, tkg FROM airport_dev_targets(code, 1) g;
    IF EXISTS (SELECT 1 FROM companies c WHERE c.user_id = auth.uid() AND NOT c.is_personal) THEN mine := 0; END IF;
  END IF;
  SELECT * INTO op FROM airport_special_ops WHERE origin_icao = code AND status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1;
  RETURN jsonb_build_object(
    'icao', code, 'enabled', airport_dev_on('airport_dev_enabled'),
    'level', coalesce(st.level, 1), 'max_level', maxl,
    'progress_pct', round(least(coalesce(st.progress, 0), 1) * 100, 1),
    'target_pax', round(tpax), 'target_cargo_kg', round(tkg),
    'moved_pax', round(pax), 'moved_cargo_kg', round(kg), 'airlines', airlines,
    'level_since', st.level_since, 'frozen', coalesce(st.frozen, false), 'next_tick_at', airport_dev_next_tick(),
    'ops_min_level', airport_dev_cfg('airport_dev_ops_min_level', 2)::int,
    'fbo_l2_min_level', airport_dev_cfg('airport_dev_fbo_l2_min_level', 3)::int,
    'my_today_pct', CASE WHEN mine IS NULL THEN NULL ELSE round(mine * 100, 1) END,
    'cap_pct', round(airport_dev_cfg('airport_dev_owner_daily_pct', 0.2) * 100, 1),
    'special_ops', CASE WHEN op.id IS NULL THEN NULL ELSE jsonb_build_object('id', op.id, 'dest_icao', op.dest_icao, 'expires_at', op.expires_at) END);
END $$;

COMMIT;
