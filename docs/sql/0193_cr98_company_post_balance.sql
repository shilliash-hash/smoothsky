-- 0193 · CR-98 Saldo firmy przy operacjach wykonywanych przez INNEGO gracza
-- Ręczna, powtarzalna migracja. Niezależna od 0192: można uruchomić przed nią albo po niej. Zalecane od razu.
-- Problem: company_balance() zwraca 0, gdy zalogowany gracz nie jest właścicielem firmy (ochrona przed podglądaniem sald).
--   company_post() liczył z niej nowe saldo, więc wpis do CUDZEJ firmy zerował jej dotychczasową gotówkę:
--   sprzedaż samolotu innemu graczowi, sprzedaż udziałów, dywidendy wypłacane po wejściu udziałowca. Odkup udziałów zawsze odmawiał.
-- Zmiana: company_post() bierze saldo wprost z ledgera, pod blokadą wiersza firmy. sell_stake() sprawdza to samo saldo.
-- Nie zmienia: istniejących wpisów ledger. Szkody (jeśli były) pokazuje PROD_readonly_Q3.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.company_cash(p_company uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT balance_after FROM company_ledger WHERE company_id = p_company ORDER BY id DESC LIMIT 1), 0) $$;
REVOKE ALL ON FUNCTION public.company_cash(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.company_cash(uuid) TO service_role;

CREATE OR REPLACE FUNCTION pg_temp.cr98_patch(fn text, anchor text, repl text) RETURNS void LANGUAGE plpgsql AS $p$
DECLARE src text := pg_get_functiondef(('public.' || fn)::regprocedure);
BEGIN
  IF position('/*CR98:cash*/' IN src) > 0 THEN RETURN; END IF;
  IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR98: % — anchor missing or not unique', fn; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;
SELECT pg_temp.cr98_patch('company_post(uuid,text,text,text,numeric,text,text,text)', 'bal := company_balance(p_company) + p_delta;',
  'PERFORM 1 FROM companies WHERE id = p_company FOR UPDATE; bal := company_cash(p_company) + p_delta; /*CR98:cash*/');
SELECT pg_temp.cr98_patch('sell_stake(uuid)', 'IF company_balance(c.id)<price THEN', 'IF company_cash(c.id)<price THEN /*CR98:cash*/');
REVOKE ALL ON FUNCTION public.company_post(uuid,text,text,text,numeric,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.company_post(uuid,text,text,text,numeric,text,text,text) TO service_role;
COMMIT;

-- Wynik (tylko odczyt): oczekiwane 2
SELECT count(*) AS patched FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%/*CR98:cash*/%';
