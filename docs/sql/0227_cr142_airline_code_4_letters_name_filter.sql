-- 0227 — CR-142: kod linii 3 lub 4 litery + odrzucanie wulgarnych nazw i kodów przy wpisywaniu.
-- Ręczna, powtarzalna migracja (Supabase SQL Editor, jedna transakcja). Wymaga: 0174, 0192, 0226 (wersja z {3,4}).
-- Uruchom PO 0226 i PRZED wypchnięciem frontendu.
-- 1. create_company, convert_to_airline: kotwice '^[A-Z]{3}$' -> '^[A-Z]{3,4}$' (ciała z PROD, bez nadpisywania całości).
-- 2. is_company_code_available: 3-4 litery, wolny, niezablokowany, 4-literowy nie może być kodem istniejącego lotniska.
-- 3. blocked_terms (bez dostępu z przeglądarki) i name_blocked(): PART = fragment słowa, WORD = całe słowo, CODE = dokładny kod.
--    Porównanie idzie słowo po słowie, więc „Scunthorpe", „Sushi Tours", „Cockpit Air", „Sussex" przechodzą.
--    Wyłapuje też „F U C K", „f.u.c.k", „fuuuck" i zamiany typu „5h1t".
-- 4. Triggery działają tylko, gdy nazwa naprawdę się zmienia: linia, kod, callsign, sojusz, nazwa samolotu.
-- Istniejące nazwy, kody, loty i numery lotów zostają. Nikt nie jest usuwany automatycznie. company_ledger bez zmian.
-- Lista obejmuje polski i angielski (decyzja Maćka, 2026-12-31). „Retard" (komenda Airbusa) i „Dick" jako imię są dozwolone.
-- Słowo dodajesz tak:  INSERT INTO public.blocked_terms(term, match) VALUES ('slowo','WORD') ON CONFLICT DO NOTHING;
-- Słowo usuwasz tak:   DELETE FROM public.blocked_terms WHERE term = 'slowo';   (ponowne uruchomienie pliku przywraca listę startową)
BEGIN;
DO $$ BEGIN
  IF to_regprocedure('public.convert_to_airline(text,text,text,boolean)') IS NULL THEN RAISE EXCEPTION '0227 needs 0192'; END IF;
  IF to_regclass('public.alliances') IS NULL THEN RAISE EXCEPTION '0227 needs 0174'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.companies'::regclass AND contype = 'c'
                  AND position('{3,4}' IN pg_get_constraintdef(oid)) > 0 AND position('icao_code' IN pg_get_constraintdef(oid)) > 0) THEN
    RAISE EXCEPTION 'Run the current 0226 first (its check allows 3 or 4 letters)'; END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.cr142_patch(p_fn text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position('''^[A-Z]{3,4}$''' IN d) > 0 THEN RETURN; END IF;
  IF position('''^[A-Z]{3}$''' IN d) = 0 THEN RAISE EXCEPTION 'CR142: code check not found in %', p_fn; END IF;
  d := replace(d, '''^[A-Z]{3}$''', '''^[A-Z]{3,4}$''');
  EXECUTE replace(d, 'ICAO code must be exactly 3 letters', 'ICAO code must be 3 or 4 letters');
END $$;
SELECT pg_temp.cr142_patch('public.create_company(text,text,text)');
SELECT pg_temp.cr142_patch('public.convert_to_airline(text,text,text,boolean)');

CREATE TABLE IF NOT EXISTS public.blocked_terms (
  term       text PRIMARY KEY CHECK (term = lower(term) AND term ~ '^[[:alnum:]]{2,32}$'),
  match      text NOT NULL CHECK (match IN ('PART','WORD','CODE')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.blocked_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.blocked_terms FROM PUBLIC, anon, authenticated;
INSERT INTO public.blocked_terms(term, match)
SELECT t, 'PART' FROM unnest(ARRAY['fuck','motherf','nigger','nigga','faggot','hitler','holocaust',
  'kurw','pierdol','pierdal','spierd','jebac','jeban','zjeb','wyjeb','pizd','cwel']) t
UNION ALL
SELECT t, 'WORD' FROM unnest(ARRAY['shit','bullshit','shitty','cunt','cunts','cock','cocks','dickhead','bitch','bitches','whore','whores','slut','sluts','twat','wank','wanker','asshole',
  'ass','arse','pussy','penis','vagina','cum','porn','porno','sex','anal','rape','rapist','nazi','nazis','isis','kkk','kike','fag','fags','tits','piss',
  'chuj','chuja','chuje','huj','huja','cipa','cipy','cipka','dupa','dupy','dupek','suka','suki','dziwka','dziwki','gowno','szmata','pedaly']) t
UNION ALL
SELECT t, 'CODE' FROM unnest(ARRAY['fuk','fuc','fck','fukk','phuk','nig','nigg','niga','tit','sht','dick','dik','kurv','jeb','cip','kys','stfu','dck','cnt','heil']) t
ON CONFLICT (term) DO NOTHING;

-- true = nazwa niedozwolona. p_code: sprawdza także dokładne kody.
CREATE OR REPLACE FUNCTION public.name_blocked(p_text text, p_code boolean DEFAULT false) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v text := lower(coalesce(p_text, '')); plain text; words text[]; w text; run text := '';
BEGIN
  v := translate(v, 'ąćęłńóśźżáàâäãåéèêëíìîïóòôöõúùûüçñýÿ', 'acelnoszzaaaaaaeeeeiiiiooooouuuucnyy');
  v := replace(v, 'ß', 'ss');
  plain := v;
  words := regexp_split_to_array(plain, '[^[:alnum:]]+');
  -- cyfry i znaki zamiast liter, tylko w słowach, które mają też litery („5h1t", ale nie „101")
  words := words || ARRAY(SELECT translate(x, '013457@$!', 'oieastasi') FROM unnest(regexp_split_to_array(v, '[^[:alnum:]@$!]+')) x
                           WHERE x ~ '[[:alpha:]]' AND x ~ '[013457@$!]');
  -- pojedyncze litery obok siebie: „f u c k", „f.u.c.k"
  FOREACH w IN ARRAY regexp_split_to_array(plain, '[^[:alnum:]]+') LOOP
    IF length(w) = 1 THEN run := run || w;
    ELSE IF length(run) >= 3 THEN words := words || run; END IF; run := ''; END IF;
  END LOOP;
  IF length(run) >= 3 THEN words := words || run; END IF;
  -- powtórzone litery: „fuuuck"
  words := words || ARRAY(SELECT regexp_replace(x, '(.)\1{2,}', '\1', 'g') FROM unnest(words) x WHERE x ~ '(.)\1{2,}');
  RETURN EXISTS (SELECT 1 FROM public.blocked_terms b JOIN unnest(words) x ON x <> ''
                  WHERE (b.match = 'PART' AND position(b.term IN x) > 0)
                     OR (b.match = 'WORD' AND x = b.term)
                     OR (b.match = 'CODE' AND p_code AND x = b.term));
END $$;
REVOKE ALL ON FUNCTION public.name_blocked(text, boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_company_code_available(p_code text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT upper(p_code) ~ '^[A-Z]{3,4}$'
     AND NOT EXISTS (SELECT 1 FROM public.companies WHERE icao_code = upper(p_code))
     AND NOT (length(p_code) = 4 AND EXISTS (SELECT 1 FROM public.airports WHERE icao = upper(p_code)))
     AND NOT public.name_blocked(p_code, true);
$$;

-- Linie. Hangary prywatne, freelancerzy i zamknięte firmy mają nazwy i kody nadane przez system (callsign sprawdza profil).
CREATE OR REPLACE FUNCTION public.cr142_company_name_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.closed_at IS NOT NULL OR coalesce(NEW.is_personal, false) OR NEW.business_type = 'FREELANCER' THEN RETURN NEW; END IF;
  IF (TG_OP = 'INSERT' OR NEW.name IS DISTINCT FROM OLD.name) AND public.name_blocked(NEW.name) THEN
    RAISE EXCEPTION 'This airline name is not allowed. Please choose another one.' USING ERRCODE = '22023'; END IF;
  IF TG_OP = 'INSERT' OR NEW.icao_code IS DISTINCT FROM OLD.icao_code THEN
    IF public.name_blocked(NEW.icao_code, true) THEN
      RAISE EXCEPTION 'This airline code is not allowed. Please choose another one.' USING ERRCODE = '22023'; END IF;
    IF length(NEW.icao_code) = 4 AND EXISTS (SELECT 1 FROM public.airports WHERE icao = NEW.icao_code) THEN
      RAISE EXCEPTION 'This code belongs to an airport. Please choose another one.' USING ERRCODE = '22023'; END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cr142_company_name_guard ON public.companies;
CREATE TRIGGER cr142_company_name_guard BEFORE INSERT OR UPDATE OF name, icao_code ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.cr142_company_name_guard();

CREATE OR REPLACE FUNCTION public.cr142_callsign_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.callsign IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.callsign IS DISTINCT FROM OLD.callsign) AND public.name_blocked(NEW.callsign) THEN
    RAISE EXCEPTION 'This callsign is not allowed. Please choose another one.' USING ERRCODE = '22023'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cr142_callsign_guard ON public.profiles;
CREATE TRIGGER cr142_callsign_guard BEFORE INSERT OR UPDATE OF callsign ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.cr142_callsign_guard();

CREATE OR REPLACE FUNCTION public.cr142_alliance_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.name IS NOT DISTINCT FROM OLD.name AND NEW.tag IS NOT DISTINCT FROM OLD.tag THEN RETURN NEW; END IF;
  IF public.name_blocked(NEW.name) OR public.name_blocked(NEW.tag, true) THEN
    RAISE EXCEPTION 'This alliance name or tag is not allowed. Please choose another one.' USING ERRCODE = '22023'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cr142_alliance_guard ON public.alliances;
CREATE TRIGGER cr142_alliance_guard BEFORE INSERT OR UPDATE OF name, tag ON public.alliances
  FOR EACH ROW EXECUTE FUNCTION public.cr142_alliance_guard();

CREATE OR REPLACE FUNCTION public.cr142_nickname_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF public.name_blocked(NEW.nickname) THEN
    RAISE EXCEPTION 'This aircraft name is not allowed. Please choose another one.' USING ERRCODE = '22023'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cr142_nickname_guard ON public.fleet_aircraft;
CREATE TRIGGER cr142_nickname_guard BEFORE UPDATE OF nickname ON public.fleet_aircraft
  FOR EACH ROW WHEN (NEW.nickname IS NOT NULL AND NEW.nickname IS DISTINCT FROM OLD.nickname) EXECUTE FUNCTION public.cr142_nickname_guard();
REVOKE ALL ON FUNCTION public.cr142_company_name_guard(), public.cr142_callsign_guard(), public.cr142_alliance_guard(), public.cr142_nickname_guard() FROM PUBLIC, anon, authenticated;
COMMIT;

-- Wynik: istniejące nazwy, które filtr by odrzucił. Zwykle 0 wierszy; decyzja o graczu należy do admina.
SELECT 'airline' AS rodzaj, icao_code || ' · ' || name AS nazwa, user_id AS id FROM public.companies
 WHERE closed_at IS NULL AND NOT is_personal AND business_type <> 'FREELANCER' AND (public.name_blocked(name) OR public.name_blocked(icao_code, true))
UNION ALL SELECT 'callsign', callsign, id FROM public.profiles WHERE callsign IS NOT NULL AND public.name_blocked(callsign)
UNION ALL SELECT 'alliance', tag || ' · ' || name, id FROM public.alliances WHERE disbanded_at IS NULL AND (public.name_blocked(name) OR public.name_blocked(tag, true));
-- Rollback filtra: DROP TRIGGER cr142_company_name_guard ON public.companies; DROP TRIGGER cr142_callsign_guard ON public.profiles;
--                  DROP TRIGGER cr142_alliance_guard ON public.alliances; DROP TRIGGER cr142_nickname_guard ON public.fleet_aircraft;
