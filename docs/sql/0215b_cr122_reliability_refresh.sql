-- 0215b · CR-122 · One-off: raise the reliability of today's fleet to what the new wear (0215) would have left
-- Manual (Supabase SQL Editor, whole file), run AFTER 0215. Each aircraft gets at most one refresh; a second run skips it.
-- Per aircraft (leased + owned, not returned, no Spot Rental): replays its completed flights and paid checks with the new wear rates,
-- hard landing penalties (above 600 fpm) included. The result only ever RAISES reliability. A Minor / Major defect is cleared only when it came from wear:
-- no landing above 600 fpm since the last maintenance and reliability back at 50 % or more. AOG is never cleared.
-- Not touched: A / C / D counters, ledger, flights, settlements, quotes. Previous values are kept in mx_wear_refresh_cr122.
BEGIN;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.economy_config WHERE key = 'maintenance_wear_optimal') THEN RAISE EXCEPTION 'CR122: run 0215 first'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.mx_wear_refresh_cr122 (
  aircraft_id uuid PRIMARY KEY, registration text NOT NULL,
  reliability_before numeric NOT NULL, reliability_after numeric NOT NULL,
  status_before text NOT NULL, status_after text NOT NULL, defect_hours_before numeric NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mx_wear_refresh_cr122 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mx_wear_refresh_cr122 FROM PUBLIC, anon, authenticated;

DO $$
DECLARE a public.fleet_aircraft%ROWTYPE; e record; rel numeric; ah numeric; hard boolean; st text;
        iv numeric := public.mx_cfg('maintenance_a_check_interval_hours', 100);
BEGIN
  FOR a IN SELECT * FROM public.fleet_aircraft f
            WHERE f.returned_at IS NULL AND f.ownership <> 'RENTAL'
              AND NOT EXISTS (SELECT 1 FROM public.mx_wear_refresh_cr122 r WHERE r.aircraft_id = f.id)
            ORDER BY f.id FOR UPDATE LOOP
    rel := 100; ah := 0; hard := false;
    FOR e IN
      SELECT fl.completed_at AS t, NULL::text AS kind, greatest(0, coalesce(fl.estimated_minutes, 0) / 60.0) AS h,
             coalesce(abs(nullif(coalesce(fl.telemetry->>'landing_rate_fpm', fl.settlement->>'landing_rate_fpm'), '')::numeric), 0) AS fpm
        FROM public.flights fl WHERE fl.aircraft_id = a.id AND fl.status = 'COMPLETED'
      UNION ALL
      -- keys: maintenance:<aircraft>:<kind>:<epoch> (0090) and mx:<aircraft>:<kind>:<seq> (0138)
      SELECT cl.created_at, split_part(cl.idempotency_key, ':', 3), 0, 0
        FROM public.company_ledger cl
       WHERE cl.entry_type = 'MAINTENANCE' AND split_part(cl.idempotency_key, ':', 1) IN ('mx', 'maintenance')
         AND split_part(cl.idempotency_key, ':', 2) = a.id::text
      ORDER BY 1 NULLS FIRST
    LOOP
      IF e.kind IS NOT NULL THEN
        rel := CASE e.kind WHEN 'A' THEN least(100, rel + 10) WHEN 'C' THEN greatest(rel, 95) WHEN 'D' THEN 100 ELSE greatest(rel, 50) END;
        IF e.kind IN ('A', 'C', 'D') THEN ah := 0; END IF;
        hard := false;
      ELSE
        rel := rel - e.h * public.mx_wear_rate(rel) * CASE WHEN ah > iv THEN 2 ELSE 1 END
                   - CASE WHEN e.fpm > 900 THEN 15 WHEN e.fpm > 600 THEN 5 ELSE 0 END;
        rel := greatest(0, least(100, round(rel, 2)));
        ah := ah + e.h;
        hard := hard OR e.fpm > 600;
      END IF;
    END LOOP;
    rel := greatest(rel, a.reliability_pct);
    st := CASE WHEN a.maintenance_status IN ('MINOR_DEFECT', 'MAJOR_DEFECT') AND NOT hard AND rel >= 50 THEN 'OPERATIONAL' ELSE a.maintenance_status END;
    INSERT INTO public.mx_wear_refresh_cr122(aircraft_id, registration, reliability_before, reliability_after, status_before, status_after, defect_hours_before)
    VALUES (a.id, a.registration, a.reliability_pct, rel, a.maintenance_status, st, a.defect_hours);
    UPDATE public.fleet_aircraft SET reliability_pct = rel, maintenance_status = st,
           defect_hours = CASE WHEN st = 'OPERATIONAL' THEN 0 ELSE defect_hours END
     WHERE id = a.id;
  END LOOP;
END $$;

COMMIT;

SELECT registration, reliability_before, reliability_after, status_before, status_after
  FROM public.mx_wear_refresh_cr122 ORDER BY reliability_after - reliability_before DESC;
