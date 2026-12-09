-- CR-38: Remote +10% revenue booster for ISOLATED destinations (airports.freight_code bit 7 = 128).
-- Atomic, replayable. Manual run on DEV and PROD after 0108.
-- The installed flight_quote_cargo (with all earlier text patches) is renamed once to
-- flight_quote_cargo_core; a thin wrapper applies the boost. Every quote path (Route Board,
-- Ad-hoc, dispatch) calls flight_quote_cargo, and dispatch freezes the boosted quote into
-- flights.estimate, so settle_flight pays exactly what the player saw. Missions keep fixed payouts.
-- Future text patches of the quote body must target flight_quote_cargo_core.
BEGIN;

INSERT INTO public.economy_config(key, value, description)
VALUES ('remote_airport_revenue_bonus', '0.10', 'CR-38: revenue bonus for flights to ISOLATED airports (freight_code bit 7)')
ON CONFLICT (key) DO NOTHING;

DO $$ BEGIN
  IF to_regprocedure('public.flight_quote_cargo_core(uuid,text)') IS NULL THEN
    ALTER FUNCTION public.flight_quote_cargo(uuid,text) RENAME TO flight_quote_cargo_core;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.flight_quote_cargo(p_aircraft uuid, p_destination text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
DECLARE q jsonb := public.flight_quote_cargo_core(p_aircraft, p_destination);
  isolated boolean; pct numeric; ticket numeric; cargo numeric; tb numeric; cb numeric;
BEGIN
  IF q ? 'mission_id' OR coalesce((q->>'ferry')::boolean, false) OR q ? 'remote_boost' THEN RETURN q; END IF;
  SELECT (coalesce(a.freight_code, 0)::int & 128) = 128 INTO isolated FROM airports a WHERE a.icao = upper(p_destination);
  pct := greatest(0, public.economy_number_or('remote_airport_revenue_bonus', 0.10));
  ticket := coalesce((q->>'ticket_revenue')::numeric, (q->>'revenue')::numeric, 0);
  cargo := coalesce((q->>'cargo_revenue')::numeric, 0);
  IF NOT coalesce(isolated, false) OR pct = 0 OR ticket + cargo <= 0 THEN
    RETURN q || jsonb_build_object('remote_boost', false);
  END IF;
  tb := round(ticket * pct, 2); cb := round(cargo * pct, 2);
  RETURN q || jsonb_build_object(
    'remote_boost', true, 'remote_boost_pct', pct, 'remote_bonus', tb + cb,
    'ticket_revenue', ticket + tb, 'cargo_revenue', cargo + cb,
    'revenue', coalesce((q->>'revenue')::numeric, 0) + tb + cb,
    'net', coalesce((q->>'net')::numeric, 0) + tb + cb);
END $function$;

REVOKE ALL ON FUNCTION public.flight_quote_cargo_core(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flight_quote_cargo_core(uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.flight_quote_cargo(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flight_quote_cargo(uuid,text) TO service_role;

COMMIT;
