-- CR-66 — Zmiana rejestracji przy wykupie leasingu (lease buyout re-registration)
-- Ręczna, powtarzalna migracja. Uruchom CAŁY plik naraz w Supabase SQL Editor (jedna transakcja).
-- Wymaga: 0101 (lease_buyout_quote / manage_lease 'buyout'), drizzle 0013/0033 (registration_rules,
-- aircraft_registration, fleet_registration_normalized), 0028 (used_aircraft_listings), 0113 (transaction_history_page),
-- 0135 (aircraft_finance: kotwica S135 ledger_ref).
--
-- Co robi:
--   1) fleet_registration_history — dawne rejestracje samolotu. company_ledger.reference dla wpisów samolotu (depozyt,
--      raty leasingu, wykup, MRO, ubezpieczenie…) to rejestracja z chwili wpisu; tabela pozwala dalej przypisać te wpisy do
--      samolotu po zmianie rejestracji. Dawna rejestracja jest zarezerwowana na zawsze (globalny unikalny indeks), więc
--      nikt (także ta sama firma) nie może jej ponownie użyć i „przejąć” starych wpisów księgi.
--   2) Trigger cr66_registration_guard na fleet_aircraft: (a) nowa / zmieniona rejestracja nie może być dawną rejestracją
--      żadnego samolotu, (b) UPDATE kolumny registration jest możliwy wyłącznie z lease_buyout_registered (flaga transakcji).
--   3) aircraft_registration (losowanie i ręczny wybór przy leasingu/zakupie) pomija dawne rejestracje (łatka na kotwicach;
--      jeśli kotwic nie ma, krok jest pomijany z NOTICE — trigger z p. 2 i tak blokuje kolizję).
--   4) lease_buyout_registered(p_aircraft, p_registration) — jedna transakcja: walidacja formatu wg reguł kraju bazy firmy,
--      wykup przez ISTNIEJĄCE manage_lease(..,'buyout') (ta sama wycena, ten sam wpis AIRCRAFT_PURCHASE, ta sama
--      idempotencja 'lease_buyout:<id>'), potem zmiana rejestracji. Błąd na dowolnym etapie = nic się nie zmienia.
--      Bez nowej opłaty i bez nowego wpisu w księdze (zmiana tożsamości nie przesuwa SC).
--   5) aircraft_finance i transaction_history_page (+ opcjonalnie stare transaction_history) widzą wpisy zapisane pod
--      dawną rejestracją. Brak kotwic w aircraft_finance / transaction_history_page przerywa całą migrację.
--
-- Nie zmienia: zamrożonych wycen (flights.estimate), rozliczonych lotów, opisów wpisów w księdze (zostają ze starą
-- rejestracją — to zapis historyczny), wyceny wykupu, ACARS.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.manage_lease(uuid,text,integer)') IS NULL
     OR to_regprocedure('public.lease_buyout_quote(uuid)') IS NULL THEN
    RAISE EXCEPTION 'CR66: wymaga 0101 (manage_lease buyout + lease_buyout_quote)';
  END IF;
  IF to_regclass('public.registration_rules') IS NULL OR to_regclass('public.used_aircraft_listings') IS NULL THEN
    RAISE EXCEPTION 'CR66: wymaga registration_rules (0013) i used_aircraft_listings (0028)';
  END IF;
END $$;

-- Łatka funkcji na kotwicy (jak S135/CR54): znacznik /*CR66:<marker>*/ = już zastosowano (powtarzalność).
CREATE OR REPLACE FUNCTION pg_temp.cr66_patch(p_fn text, p_marker text, p_old text, p_new text, p_required boolean)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  IF to_regprocedure(p_fn) IS NULL THEN
    IF p_required THEN RAISE EXCEPTION 'CR66: brak funkcji %', p_fn; END IF;
    RAISE NOTICE 'CR66: brak funkcji % — pomijam %', p_fn, p_marker; RETURN;
  END IF;
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*CR66:' || p_marker || '*/' IN d) > 0 THEN RETURN; END IF;
  IF position(p_old IN d) = 0 THEN
    IF p_required THEN RAISE EXCEPTION 'CR66: kotwica % nie znaleziona w %', p_marker, p_fn; END IF;
    RAISE NOTICE 'CR66: kotwica % nie znaleziona w % — pomijam', p_marker, p_fn; RETURN;
  END IF;
  IF position(p_old IN substr(d, position(p_old IN d) + length(p_old))) > 0 THEN
    RAISE EXCEPTION 'CR66: kotwica % nie jest unikalna w %', p_marker, p_fn;
  END IF;
  EXECUTE replace(d, p_old, p_new || '/*CR66:' || p_marker || '*/');
END $$;

-- 1) Dawne rejestracje ----------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fleet_registration_history (
  id               bigserial PRIMARY KEY,
  aircraft_id      uuid        NOT NULL REFERENCES public.fleet_aircraft(id) ON DELETE CASCADE,
  company_id       uuid        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  registration     text        NOT NULL,   -- dokładnie jak w company_ledger.reference (stara wartość fleet_aircraft.registration)
  new_registration text        NOT NULL,
  reason           text        NOT NULL DEFAULT 'LEASE_BUYOUT' CHECK (reason IN ('LEASE_BUYOUT')),
  changed_by       uuid,
  changed_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fleet_registration_history_norm
  ON public.fleet_registration_history (upper(trim(registration)));
CREATE INDEX IF NOT EXISTS fleet_registration_history_aircraft
  ON public.fleet_registration_history (aircraft_id, registration);
CREATE INDEX IF NOT EXISTS fleet_registration_history_company
  ON public.fleet_registration_history (company_id);

ALTER TABLE public.fleet_registration_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fleet_registration_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.fleet_registration_history TO authenticated;
GRANT ALL ON public.fleet_registration_history TO service_role;
REVOKE ALL ON SEQUENCE public.fleet_registration_history_id_seq FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS "Owners read own registration history" ON public.fleet_registration_history;
CREATE POLICY "Owners read own registration history" ON public.fleet_registration_history
  FOR SELECT TO authenticated
  USING (company_id IN (SELECT id FROM public.companies WHERE user_id = auth.uid()));

-- Historia tylko do dopisywania (UPDATE zabroniony; DELETE tylko kaskadą przy usuwaniu konta przez admina).
CREATE OR REPLACE FUNCTION public.cr66_registration_history_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  RAISE EXCEPTION 'fleet_registration_history is append-only' USING ERRCODE = '42501';
END $$;
DROP TRIGGER IF EXISTS cr66_registration_history_immutable ON public.fleet_registration_history;
CREATE TRIGGER cr66_registration_history_immutable BEFORE UPDATE ON public.fleet_registration_history
FOR EACH ROW EXECUTE FUNCTION public.cr66_registration_history_immutable();

-- 2) Strażnik rejestracji na fleet_aircraft --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cr66_registration_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.registration IS NOT DISTINCT FROM OLD.registration THEN RETURN NEW; END IF;
    IF coalesce(current_setting('smoothsky.cr66_rereg', true), '') <> NEW.id::text THEN
      RAISE EXCEPTION 'Registration can only be changed at lease buyout' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.fleet_registration_history h
              WHERE upper(trim(h.registration)) = upper(trim(NEW.registration))) THEN
    RAISE EXCEPTION 'Registration already assigned' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.cr66_registration_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS cr66_registration_guard ON public.fleet_aircraft;
CREATE TRIGGER cr66_registration_guard BEFORE INSERT OR UPDATE OF registration ON public.fleet_aircraft
FOR EACH ROW EXECUTE FUNCTION public.cr66_registration_guard();

-- 3) aircraft_registration pomija dawne rejestracje (ręczny wybór i losowanie) --------------------------------------
SELECT pg_temp.cr66_patch('public.aircraft_registration(text,text)', 'requested',
  'IF EXISTS(SELECT 1 FROM fleet_aircraft WHERE upper(trim(registration))=candidate) THEN',
  'IF EXISTS(SELECT 1 FROM fleet_aircraft WHERE upper(trim(registration))=candidate) OR EXISTS(SELECT 1 FROM fleet_registration_history WHERE upper(trim(registration))=candidate) THEN',
  false);
SELECT pg_temp.cr66_patch('public.aircraft_registration(text,text)', 'random',
  'IF NOT EXISTS(SELECT 1 FROM fleet_aircraft WHERE upper(trim(registration))=candidate) THEN',
  'IF NOT EXISTS(SELECT 1 FROM fleet_aircraft WHERE upper(trim(registration))=candidate) AND NOT EXISTS(SELECT 1 FROM fleet_registration_history WHERE upper(trim(registration))=candidate) THEN',
  false);

-- 4a) Walidacja formatu wg kraju bazy firmy samolotu (te same reguły co aircraft_registration, ale firma wskazana
--     wprost — aircraft_registration bierze „jakąś” firmę auth.uid(), co przy firmie osobistej pilota jest niejednoznaczne).
CREATE OR REPLACE FUNCTION public.registration_rule_check(p_company uuid, p_type text, p_requested text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r registration_rules%ROWTYPE; t aircraft_types%ROWTYPE; c text; candidate text; pattern text; head text := '';
BEGIN
  SELECT a.country INTO c FROM companies co JOIN airports a ON a.icao = co.home_base_icao WHERE co.id = p_company;
  IF c IS NULL THEN RAISE EXCEPTION 'No company'; END IF;
  SELECT * INTO r FROM registration_rules WHERE country = c;
  IF NOT FOUND THEN
    r.country := c; r.prefix := 'VP-'; r.suffix_pattern := '[A-Z]{3}'; r.suffix_length := 3; r.alphabet := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  END IF;
  SELECT * INTO t FROM aircraft_types WHERE id = p_type;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown aircraft'; END IF;
  pattern := r.suffix_pattern;
  IF c = 'DE' THEN head := CASE WHEN t.fuel_type = 'Jet-A' THEN 'I' WHEN t.tier = 1 THEN 'E' ELSE 'G' END; pattern := head || '[A-Z]{3}';
  ELSIF c = 'FR' THEN head := 'G'; END IF;
  candidate := upper(trim(coalesce(p_requested, '')));
  IF candidate = '' THEN RAISE EXCEPTION 'Registration required'; END IF;
  IF length(candidate) > 12 OR candidate !~ ('^' || r.prefix || '(' || pattern || ')$') THEN
    RAISE EXCEPTION 'Registration must match % %', r.prefix, pattern;
  END IF;
  RETURN candidate;
END $$;
REVOKE ALL ON FUNCTION public.registration_rule_check(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registration_rule_check(uuid, text, text) TO service_role;

-- 4b) Wykup + nowa rejestracja w jednej transakcji ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lease_buyout_registered(p_aircraft uuid, p_registration text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE co companies%ROWTYPE; f fleet_aircraft%ROWTYPE; new_reg text; old_reg text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  SELECT c.* INTO co FROM fleet_aircraft fa JOIN companies c ON c.id = fa.company_id
   WHERE fa.id = p_aircraft AND c.user_id = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft;
  IF f.ownership <> 'LEASED' OR f.returned_at IS NOT NULL THEN RAISE EXCEPTION 'Only active leases can be bought out'; END IF;

  -- Format sprawdzony PRZED ruchem pieniędzy (zły format = nic się nie dzieje).
  IF p_registration IS NOT NULL AND trim(p_registration) <> '' THEN
    new_reg := public.registration_rule_check(co.id, f.aircraft_type_id, p_registration);
    IF new_reg = upper(trim(f.registration)) THEN new_reg := NULL; END IF;   -- ta sama rejestracja = zwykły wykup
  END IF;

  -- Jedna ścieżka wykupu: blokada firmy, zaległe obowiązki, wycena, AIRCRAFT_PURCHASE, idempotencja 'lease_buyout:<id>'.
  PERFORM public.manage_lease(p_aircraft, 'buyout', 4);

  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft FOR UPDATE;
  IF f.ownership <> 'OWNED' OR f.company_id <> co.id THEN RAISE EXCEPTION 'Buyout did not complete'; END IF;
  old_reg := f.registration;

  IF new_reg IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(814503);   -- ta sama blokada co przydział rejestracji w sign_lease / purchase / rent
    IF EXISTS (SELECT 1 FROM fleet_aircraft WHERE upper(trim(registration)) = new_reg)
       OR EXISTS (SELECT 1 FROM fleet_registration_history WHERE upper(trim(registration)) = new_reg)
       OR EXISTS (SELECT 1 FROM used_aircraft_listings WHERE status = 'ACTIVE' AND upper(trim(registration)) = new_reg) THEN
      RAISE EXCEPTION 'Registration already assigned' USING ERRCODE = '23505';
    END IF;
    INSERT INTO fleet_registration_history(aircraft_id, company_id, registration, new_registration, reason, changed_by)
    VALUES (f.id, co.id, old_reg, new_reg, 'LEASE_BUYOUT', auth.uid());
    PERFORM set_config('smoothsky.cr66_rereg', f.id::text, true);
    UPDATE fleet_aircraft SET registration = new_reg WHERE id = f.id;
    PERFORM set_config('smoothsky.cr66_rereg', '', true);
  END IF;

  RETURN jsonb_build_object('aircraft_id', f.id, 'registration', coalesce(new_reg, old_reg),
                            'previous_registration', CASE WHEN new_reg IS NULL THEN NULL ELSE old_reg END);
END $$;
REVOKE ALL ON FUNCTION public.lease_buyout_registered(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lease_buyout_registered(uuid, text) TO authenticated;

-- 5) Czytelnicy księgi widzą wpisy pod dawną rejestracją ------------------------------------------------------------
SELECT pg_temp.cr66_patch('public.aircraft_finance(uuid)', 'ledger_ref',
  'array_append(ARRAY(SELECT id::text FROM flights WHERE aircraft_id=f.id), f.registration::text)',
  'array_cat(array_append(ARRAY(SELECT id::text FROM flights WHERE aircraft_id=f.id), f.registration::text), ARRAY(SELECT h.registration FROM fleet_registration_history h WHERE h.aircraft_id=f.id))',
  true);
SELECT pg_temp.cr66_patch('public.transaction_history_page(uuid,uuid,bigint,integer)', 'former_reg',
  '(f.id IS NULL AND a.registration = l.reference)',
  '(f.id IS NULL AND (a.registration = l.reference OR EXISTS (SELECT 1 FROM public.fleet_registration_history h WHERE h.aircraft_id = a.id AND h.registration = l.reference)))',
  true);
SELECT pg_temp.cr66_patch('public.transaction_history(uuid,uuid)', 'former_reg',
  '(f.id IS NULL AND a.registration=l.reference)',
  '(f.id IS NULL AND (a.registration=l.reference OR EXISTS (SELECT 1 FROM public.fleet_registration_history h WHERE h.aircraft_id=a.id AND h.registration=l.reference)))',
  false);

COMMIT;

-- Post-check (tylko odczyt). Oczekiwane: patched = 3 lub 4 (aircraft_finance, transaction_history_page,
-- aircraft_registration, opcjonalnie transaction_history), rpc = true, guard = true.
-- SELECT (SELECT count(*) FROM pg_proc WHERE prosrc LIKE '%/*CR66:%') AS patched,
--        to_regprocedure('public.lease_buyout_registered(uuid,text)') IS NOT NULL AS rpc,
--        EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'cr66_registration_guard') AS guard;
