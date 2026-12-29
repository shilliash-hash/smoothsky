-- CR-131 — Zniżki za dłuższy leasing (terminy 1/2/3/4/10/26 tygodni), uczciwe zerwanie umowy, wykup w dowolnym momencie
-- Ręcznie w Supabase SQL Editor. Powtarzalna, jedna transakcja. Wymaga 0101 (CR-24), 0111 (CR-39), 0127 (CR-48), 0138 (CR-54).
--
--  1) lease_term_discount: 1 tydz. 0 %, 2 → 5 %, 3 → 7 %, 4 → 9 % (bez zmian), 10 → 12 %, 26 → 16 %.
--     lease_term_allowed: sign_lease i odnowienie przyjmują tylko te terminy. Limit freelancera (0192) zostaje.
--  2) lease_contracts.term_discount: zniżka zapisana w umowie przy podpisaniu (trigger). Umowy sprzed migracji mają NULL.
--  3) Zerwanie: dotychczasowa kara (25 % kaucji) + wyrównanie zniżki do tej, na którą gracz zapracował pełnymi tygodniami.
--     Wyrównanie nie przekracza reszty kaucji. Umowy z term_discount = NULL: bez wyrównania, jak dotąd.
--     Księgowane jako LEASE_TERMINATION_FEE (osobny wpis), więc raporty finansowe liczą je bez zmian.
--  4) Wykup (manage_lease 'buyout') także w trakcie umowy: ta sama wycena, bez kary i bez wyrównania; opłacony tydzień nie wraca.
--     company_daily_results: koszt leasingu kończy się w dniu wykupu (dotąd liczył do planowanego końca umowy).
--
-- Trwające umowy, ich stawki i wpisy w księdze NIE są zmieniane.
-- Wycofanie: przywrócić lease_term_discount z 0101 i lease_term_allowed AS 'SELECT p_weeks BETWEEN 1 AND 52';
--            wyrównanie wyłącza UPDATE lease_contracts SET term_discount = NULL + DROP TRIGGER cr131_term_discount.
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.lease_term_discount(integer)') IS NULL OR to_regprocedure('public.lease_buyout_quote(uuid)') IS NULL
     OR to_regprocedure('public.lease_return_charge(fleet_aircraft)') IS NULL THEN
    RAISE EXCEPTION '0220 needs 0101 (CR-24) and 0138 (CR-54) first'; END IF;
END $$;

-- 1) Siatka terminów (te same liczby co src/lib/lease-terms.ts) ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lease_term_discount(p_weeks integer) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN p_weeks >= 26 THEN 0.16 WHEN p_weeks >= 10 THEN 0.12 WHEN p_weeks >= 4 THEN 0.09
              WHEN p_weeks = 3 THEN 0.07 WHEN p_weeks = 2 THEN 0.05 ELSE 0 END::numeric
$$;
CREATE OR REPLACE FUNCTION public.lease_term_allowed(p_weeks integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public AS $$ SELECT coalesce(p_weeks IN (1, 2, 3, 4, 10, 26), false) $$;
REVOKE ALL ON FUNCTION public.lease_term_allowed(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lease_term_allowed(integer) TO authenticated, service_role;

-- 2) Zniżka zapisana w umowie --------------------------------------------------------------------------------------------
ALTER TABLE public.lease_contracts ADD COLUMN IF NOT EXISTS term_discount numeric;
COMMENT ON COLUMN public.lease_contracts.term_discount IS 'CR-131: term discount frozen at signing. NULL = signed before CR-131, no discount correction on early termination.';
CREATE OR REPLACE FUNCTION public.cr131_term_discount() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN NEW.term_discount := lease_term_discount(NEW.term_weeks); RETURN NEW; END $$;
REVOKE ALL ON FUNCTION public.cr131_term_discount() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS cr131_term_discount ON public.lease_contracts;
CREATE TRIGGER cr131_term_discount BEFORE INSERT ON public.lease_contracts FOR EACH ROW EXECUTE FUNCTION public.cr131_term_discount();

-- 3) Wyrównanie zniżki. Wołane tylko z lease_termination_quote, po weryfikacji właściciela ------------------------------
CREATE OR REPLACE FUNCTION public.lease_term_adjustment(k public.lease_contracts, p_remaining integer, p_cap numeric) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE used integer := greatest(0, k.paid_weeks * 7 - coalesce(p_remaining, 0)); earned numeric; amount numeric := 0;
BEGIN
  earned := least(coalesce(k.term_discount, 0), lease_term_discount(used / 7));
  IF k.term_discount > earned AND k.term_discount < 1 THEN
    amount := round(k.weekly_rate / (1 - k.term_discount) * (k.term_discount - earned) * used / 7.0, 2);
    amount := greatest(0, least(amount, p_cap));
  END IF;
  RETURN jsonb_build_object('term_adjustment', amount, 'term_weeks', k.term_weeks, 'term_discount', coalesce(k.term_discount, 0),
                            'earned_discount', earned, 'kept_weeks', used / 7);
END $$;
REVOKE ALL ON FUNCTION public.lease_term_adjustment(public.lease_contracts, integer, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lease_term_adjustment(public.lease_contracts, integer, numeric) TO service_role;

-- 4) Łatki na żywych definicjach: marker → pomiń; kotwica musi wystąpić dokładnie raz -----------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr131_patch(fn text, marker text, anchor text, repl text) RETURNS void
LANGUAGE plpgsql AS $p$
DECLARE src text; found int;
BEGIN
  IF to_regprocedure('public.' || fn) IS NULL THEN RAISE EXCEPTION 'CR131: missing function %', fn; END IF;
  src := replace(pg_get_functiondef(('public.' || fn)::regprocedure), E'\r\n', E'\n');
  IF position('/*CR131:' || marker || '*/' IN src) > 0 THEN RETURN; END IF;
  found := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
  IF found <> 1 THEN RAISE EXCEPTION 'CR131: % — anchor "%" found % times, expected 1', fn, marker, found; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;

DO $patch$
DECLARE weeks_old text := 'IF p_weeks IS NULL OR p_weeks NOT BETWEEN 1 AND 52 THEN RAISE EXCEPTION ''Lease term must be 1–52 weeks''; END IF;';
        weeks_new text := 'IF NOT public.lease_term_allowed(p_weeks) THEN RAISE EXCEPTION ''Lease term must be 1, 2, 3, 4, 10 or 26 weeks''; END IF;/*CR131:terms*/';
BEGIN
  PERFORM pg_temp.cr131_patch('sign_lease(text,integer)', 'terms', weeks_old, weeks_new);
  PERFORM pg_temp.cr131_patch('manage_lease(uuid,text,integer)', 'terms', weeks_old, weeks_new);
  PERFORM pg_temp.cr131_patch('manage_lease(uuid,text,integer)', 'buyout',
    'IF now() < k.ends_at THEN RAISE EXCEPTION ''Contract has not expired yet''; END IF;',
    'IF now() < k.ends_at AND p_action IS DISTINCT FROM ''buyout'' /*CR131:buyout*/ THEN RAISE EXCEPTION ''Contract has not expired yet''; END IF;');
  -- wycena zerwania
  PERFORM pg_temp.cr131_patch('lease_termination_quote(uuid)', 'start', 'RETURN jsonb_build_object(''aircraft_id'',f.id,',
    'RETURN public.lease_term_adjustment(k, remaining, f.lease_deposit-fee)/*CR131:start*/ || jsonb_build_object(''aircraft_id'',f.id,');
  PERFORM pg_temp.cr131_patch('lease_termination_quote(uuid)', 'net', '''net_refund'',f.lease_deposit-fee',
    '''net_refund'',f.lease_deposit-fee-(public.lease_term_adjustment(k, remaining, f.lease_deposit-fee)->>''term_adjustment'')::numeric/*CR131:net*/');
  PERFORM pg_temp.cr131_patch('lease_termination_quote(uuid)', 'after', '''balance_after'',bal+f.lease_deposit-fee',
    '''balance_after'',bal+f.lease_deposit-fee-(public.lease_term_adjustment(k, remaining, f.lease_deposit-fee)->>''term_adjustment'')::numeric/*CR131:after*/');
  -- wykonanie zerwania: kwota z tej samej wyceny, w tej samej transakcji
  PERFORM pg_temp.cr131_patch('terminate_lease_early(uuid)', 'adjust', ' IF rent > 0 THEN',
    ' IF coalesce((q->>''term_adjustment'')::numeric, 0) > 0 THEN /*CR131:adjust*/
   PERFORM company_post(c,''LEASE_TERMINATION_FEE'',''LESSOR_REVENUE'',''COMPANY_CASH'',-(q->>''term_adjustment'')::numeric,
     ''Term discount correction – ''||f.registration||'' · ''||(q->>''kept_weeks'')||'' of ''||(q->>''term_weeks'')||'' weeks kept'',f.registration,''lease_term_adj:''||(q->>''contract_id''));
 END IF;
 IF rent > 0 THEN');
  -- wynik dzienny: leasing kończy się z wykupem
  PERFORM pg_temp.cr131_patch('company_daily_results()', 'ended', 'coalesce(returned_at,k.ends_at)', 'coalesce(k.ended_at,returned_at,k.ends_at)/*CR131:ended*/');
END $patch$;

COMMIT;

-- Post-check (tylko odczyt). Oczekiwane: patched = 5, grid = 0,5,7,9,12,16, trigger_ok = true.
SELECT (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%/*CR131:%') AS patched,
       (SELECT string_agg(round(public.lease_term_discount(w) * 100)::text, ',' ORDER BY w) FROM unnest(ARRAY[1,2,3,4,10,26]) w) AS grid,
       EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'cr131_term_discount') AS trigger_ok;
