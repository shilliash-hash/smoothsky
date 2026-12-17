-- CR-77 Cargo transit: part of the landed belly cargo (default 30-50 %) stays in the destination
-- airport's cargo pool, like PAX transit in settle_flight. MANUAL, REPLAYABLE migration; not applied by the app.
-- Requires 0027 (airport_cargo_pools), 0115 (freighter terminal), 0084 (economy_number_or exists since 0027).
-- Frozen quotes and already settled flights are never touched: credit happens only inside a NEW settle_flight call.
-- Run the whole file as one transaction (DEV first). Rollback notes at the bottom.
BEGIN;

INSERT INTO public.economy_config(key,value,description) VALUES
 ('cargo_transit_enabled','1','CR-77: 1 = part of landed belly cargo stays in the destination cargo pool, 0 = off.'),
 ('cargo_transit_keep_min','0.30','CR-77: minimum share of landed belly cargo kg that stays at the destination.'),
 ('cargo_transit_keep_max','0.50','CR-77: maximum share of landed belly cargo kg that stays at the destination.'),
 ('cargo_transit_ceiling_pct','0.95','CR-77: transit never lifts the destination belly pool above this share of capacity (keeps CR-18 destination_full demand = 100 % out of reach).'),
 ('cargo_transit_web_factor','0.50','CR-77: multiplier of the kept share for WEB_MANUAL flights (ACARS = 1).'),
 ('freighter_transit_keep_min','0.15','CR-77: as cargo_transit_keep_min for the dedicated freighter terminal (0 = off).'),
 ('freighter_transit_keep_max','0.30','CR-77: as cargo_transit_keep_max for the dedicated freighter terminal (0 = off).'),
 ('freighter_transit_ceiling_pct','0.60','CR-77: transit never lifts the destination freighter terminal above this share of capacity.')
ON CONFLICT (key) DO NOTHING;

-- Maciek 2026-12-17: belly refill 0.001 -> 0.005 per hour (~8 days from empty, like PAX hourly_rate).
UPDATE public.economy_config SET value='0.005'::jsonb WHERE key='cargo_refill_per_hour' AND value='0.001'::jsonb;

DO $bounds$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.economy_config'::regclass AND conname='cargo_transit_config_bounds') THEN
  ALTER TABLE public.economy_config ADD CONSTRAINT cargo_transit_config_bounds CHECK (
   CASE WHEN key IN ('cargo_transit_enabled','cargo_transit_keep_min','cargo_transit_keep_max','cargo_transit_ceiling_pct',
     'cargo_transit_web_factor','freighter_transit_keep_min','freighter_transit_keep_max','freighter_transit_ceiling_pct') THEN
    CASE WHEN jsonb_typeof(value)='number' THEN
     CASE WHEN key='cargo_transit_enabled' THEN (value #>> '{}')::numeric IN (0,1)
      WHEN key IN ('cargo_transit_keep_min','cargo_transit_keep_max','freighter_transit_keep_min','freighter_transit_keep_max')
       THEN (value #>> '{}')::numeric BETWEEN 0 AND 0.8
      WHEN key IN ('cargo_transit_ceiling_pct','freighter_transit_ceiling_pct') THEN (value #>> '{}')::numeric BETWEEN 0.1 AND 0.99
      ELSE (value #>> '{}')::numeric BETWEEN 0 AND 1 END
    ELSE false END
   ELSE true END);
 END IF;
END $bounds$;

-- Credit helper: called from settle_flight in the same transaction. Pure bookkeeping, no SC, no ledger.
-- Returns kg actually added (0 when excluded / off / pool at ceiling).
CREATE OR REPLACE FUNCTION public.cargo_transit_credit(p_flight uuid)
RETURNS numeric LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=public AS $function$
DECLARE
 f flights%ROWTYPE; e jsonb; kg numeric; frt boolean; kmin numeric; kmax numeric; keep numeric; web numeric;
 cap numeric; ceil_pct numeric; cur numeric; add_kg numeric := 0; h numeric;
BEGIN
 SELECT * INTO f FROM flights WHERE id=p_flight;
 IF NOT FOUND THEN RETURN 0; END IF;
 e := coalesce(f.estimate,'{}'::jsonb);
 kg := coalesce((e->>'cargo_kg')::numeric,0);
 IF kg<=0 OR coalesce((e->>'ferry')::boolean,false) OR e ? 'mission_id' OR e ? 'coop_leg_id' THEN RETURN 0; END IF;
 IF EXISTS (SELECT 1 FROM special_missions WHERE flight_id=f.id) THEN RETURN 0; END IF;
 IF economy_number_or('cargo_transit_enabled',1)<>1 THEN RETURN 0; END IF;
 frt := coalesce(e->>'cargo_pool','')='FREIGHTER';
 -- Rules frozen in the flight snapshot win; later config changes do not act retroactively on dispatched flights.
 IF frt THEN
  kmin := coalesce((f.rules_snapshot->>'freighter_transit_keep_min')::numeric, economy_number_or('freighter_transit_keep_min',0.15));
  kmax := coalesce((f.rules_snapshot->>'freighter_transit_keep_max')::numeric, economy_number_or('freighter_transit_keep_max',0.30));
 ELSE
  kmin := coalesce((f.rules_snapshot->>'cargo_transit_keep_min')::numeric, economy_number_or('cargo_transit_keep_min',0.30));
  kmax := coalesce((f.rules_snapshot->>'cargo_transit_keep_max')::numeric, economy_number_or('cargo_transit_keep_max',0.50));
 END IF;
 IF kmax<=0 THEN RETURN 0; END IF;
 kmax := greatest(kmax,kmin);
 -- Deterministic per flight (not random()): reproducible, cannot be re-rolled by retrying settlement.
 h := (abs(hashtextextended(f.id::text,0)) % 10001) / 10000.0;
 keep := kmin + (kmax-kmin)*h;
 web := CASE WHEN f.execution_source='WEB_MANUAL' THEN economy_number_or('cargo_transit_web_factor',0.5) ELSE 1 END;
 ceil_pct := economy_number_or('cargo_transit_ceiling_pct',0.95);
 IF frt THEN
  cap := coalesce(freighter_capacity(f.destination_icao),0) * economy_number_or('freighter_transit_ceiling_pct',0.60);
  INSERT INTO airport_freighter_pools(airport_icao,pool_kg) VALUES (f.destination_icao, freighter_stock(f.destination_icao)) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM airport_freighter_pools WHERE airport_icao=f.destination_icao FOR UPDATE;
  cur := freighter_stock(f.destination_icao);
  add_kg := greatest(0, least(round(kg*keep*web), cap-cur));
  IF add_kg>0 THEN UPDATE airport_freighter_pools SET pool_kg=cur+add_kg, updated_at=now() WHERE airport_icao=f.destination_icao; END IF;
 ELSE
  cap := coalesce(cargo_capacity(f.destination_icao),0) * ceil_pct;
  INSERT INTO airport_cargo_pools(airport_icao,cargo_pool_kg) VALUES (f.destination_icao, cargo_stock(f.destination_icao)) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM airport_cargo_pools WHERE airport_icao=f.destination_icao FOR UPDATE;
  cur := cargo_stock(f.destination_icao);
  -- Only raises the pool; a pool already above the ceiling is left as it is.
  add_kg := greatest(0, least(round(kg*keep*web), cap-cur));
  IF add_kg>0 THEN UPDATE airport_cargo_pools SET cargo_pool_kg=cur+add_kg, updated_at=now() WHERE airport_icao=f.destination_icao; END IF;
 END IF;
 RETURN add_kg;
END $function$;
REVOKE ALL ON FUNCTION public.cargo_transit_credit(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cargo_transit_credit(uuid) TO service_role;

-- Anchor patch of the LIVE settle_flight (pattern of 0084/0095): fail-fast, replay-safe via marker.
-- The call sits right after the PAX pool bookkeeping, so lock order stays PAX pool -> cargo pool (same as dispatch).
DO $patch$
DECLARE src text; anchor text; oid_ regprocedure;
BEGIN
 oid_ := 'public.settle_flight(uuid,jsonb)'::regprocedure;
 src := pg_get_functiondef(oid_);
 IF position('/*CR77:transit*/' IN src)=0 THEN
  anchor := 'remaining:=passenger_stock(f.destination_icao)+f.passengers-dissolving;';
  IF position(anchor IN src)=0 THEN RAISE EXCEPTION 'CR77: PAX transit anchor missing in settle_flight'; END IF;
  src := replace(src, anchor, anchor||' /*CR77:transit*/ PERFORM public.cargo_transit_credit(f.id);');
  EXECUTE src;
 END IF;
END $patch$;

-- Post-check (read-only): expect 1 row true, keys present.
-- SELECT position('/*CR77:transit*/' IN pg_get_functiondef('public.settle_flight(uuid,jsonb)'::regprocedure))>0 AS patched;
-- SELECT key,value FROM economy_config WHERE key LIKE '%transit%' OR key='cargo_refill_per_hour' ORDER BY key;

COMMIT;

-- ROLLBACK (manual): re-run the previous settle_flight definition (e.g. replace '/*CR77:transit*/ PERFORM public.cargo_transit_credit(f.id);'
-- with '' in pg_get_functiondef text), or set cargo_transit_enabled = 0 (instant switch-off, no redeploy).
