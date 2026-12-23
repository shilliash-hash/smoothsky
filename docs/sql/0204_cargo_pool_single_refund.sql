-- 0204 · Jednokrotny zwrot cargo belly do puli lotniska, gdy ACARS unieważnia lot
-- Ręczna, powtarzalna migracja (Supabase SQL Editor → PROD). Jedna transakcja: błąd = nic się nie zmienia. Niezależna od 0202 i 0203.
--
-- Błąd: acars_invalidate dodaje kg do airport_cargo_pools, a zaraz potem ustawia status CANCELLED, na którym trigger
--   release_cancelled_mission dodaje te same kg drugi raz. Po unieważnieniu lotu z 200 kg pula rośnie o 400 kg.
-- Naprawa: zwrot robi tylko trigger (jak przy freighterach, magazynie i zwykłym anulowaniu; pilnuje też sufitu puli).
-- Nie rusza: puli pasażerów, paliwa, sald, misji, relay, istniejących lotów. Pul zawyżonych w przeszłości nie koryguje.
--
-- ROLLBACK: w acars_invalidate zamień 'IF false /*CR101d:once*/ AND ' na 'IF '.
BEGIN;
DO $$
DECLARE src text := pg_get_functiondef('public.acars_invalidate(flights,text,jsonb)'::regprocedure); n int;
  anchor text := $a$IF coalesce((f.estimate->>'cargo_kg')::numeric,0)>0 AND coalesce(f.estimate->>'cargo_pool','')<>'FREIGHTER' /*CR43:acars*/$a$;
BEGIN
  IF position('/*CR101d:once*/' IN src) > 0 THEN RETURN; END IF;
  -- bez działającego triggera towar nie wróciłby wcale
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.flights'::regclass AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
                   AND t.tgfoid = 'public.release_cancelled_mission()'::regprocedure)
     OR position('UPDATE airport_cargo_pools' IN pg_get_functiondef('public.release_cancelled_mission()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '0204: the release_cancelled_mission trigger does not refund cargo here, nothing changed'; END IF;
  n := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
  IF n <> 1 THEN RAISE EXCEPTION '0204: acars_invalidate anchor found % times (expected 1)', n; END IF;
  EXECUTE replace(src, anchor, 'IF false /*CR101d:once*/ AND ' || substr(anchor, 4));
END $$;
COMMIT;

-- KONTROLA (tylko odczyt): jeden wiersz, "true"
SELECT position('/*CR101d:once*/' IN pg_get_functiondef('public.acars_invalidate(flights,text,jsonb)'::regprocedure)) > 0 AS single_refund;
