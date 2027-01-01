-- 0201: wyłączenie udziałów w liniach (przełącznik stake_trading_enabled, domyślnie OFF).
-- Powód: lista udziałów na stronie Profile i kupno liczą cały ranking na żywo (leaderboard_totals).
-- Po wyłączeniu: lista jest pusta bez liczenia rankingu, kupno i zmiana oferty zwracają błąd.
-- Zapisane oferty firm, sprzedaż już posiadanych udziałów, dywidendy i salda bez zmian.
-- Można uruchomić wielokrotnie. Włączenie z powrotem:
--   UPDATE public.economy_config SET value = 'true'::jsonb WHERE key = 'stake_trading_enabled';
BEGIN;
INSERT INTO public.economy_config(key, value, description)
VALUES ('stake_trading_enabled', 'false'::jsonb, '0201: airline stake market (offer and buy) on/off')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.stake_trading_on() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN coalesce((SELECT value <> 'false'::jsonb FROM public.economy_config WHERE key = 'stake_trading_enabled'), true);
END $$;
REVOKE ALL ON FUNCTION public.stake_trading_on() FROM PUBLIC, anon, authenticated;

DO $mig$
DECLARE
  r record; def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.buy_stake(uuid,numeric)',
     $a$IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;$a$),
    ('public.set_stake_offer(numeric)',
     $a$SELECT * INTO c FROM companies WHERE user_id=auth.uid() AND NOT is_personal FOR UPDATE;$a$)
  ) v(fn, anchor)
  LOOP
    def := pg_get_functiondef(r.fn::regprocedure);
    CONTINUE WHEN position('/*STAKES0201*/' IN def) > 0;
    IF position(r.anchor IN def) = 0 THEN RAISE EXCEPTION '0201: % wygląda inaczej niż w repo, nic nie zmieniono', r.fn; END IF;
    EXECUTE replace(def, r.anchor,
      'IF NOT public.stake_trading_on() THEN RAISE EXCEPTION ''Airline stakes are currently unavailable''; END IF; /*STAKES0201*/ ' || r.anchor);
  END LOOP;

  def := pg_get_functiondef('public.stake_market()'::regprocedure);
  IF position('/*STAKES0201*/' IN def) = 0 THEN
    IF position('JOIN leaderboard_totals() t ON t.company_id=c.id' IN def) = 0
       OR position('WHERE auth.uid() IS NOT NULL AND c.stake_offer_pct>0 AND c.user_id<>auth.uid() ORDER BY c.name' IN def) = 0 THEN
      RAISE EXCEPTION '0201: stake_market wygląda inaczej niż w repo, nic nie zmieniono';
    END IF;
    EXECUTE $f$
CREATE OR REPLACE FUNCTION public.stake_market()
 RETURNS TABLE(company_id uuid, name text, icao_code text, net_worth numeric, offered_pct numeric, sold_pct numeric, price_per_pct numeric)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $body$
#variable_conflict use_column
BEGIN
  IF NOT public.stake_trading_on() THEN RETURN; END IF; /*STAKES0201*/
  RETURN QUERY
  SELECT c.id,c.name,c.icao_code,greatest(t.net_worth,0),c.stake_offer_pct,
   coalesce((SELECT sum(s.pct) FROM company_stakes s WHERE s.company_id=c.id AND s.sold_at IS NULL),0), round(greatest(t.net_worth,0)/100,2)
  FROM companies c JOIN leaderboard_totals() t ON t.company_id=c.id
  WHERE auth.uid() IS NOT NULL AND c.stake_offer_pct>0 AND c.user_id<>auth.uid() ORDER BY c.name;
END $body$
$f$;
  END IF;
END $mig$;
NOTIFY pgrst, 'reload schema';
COMMIT;
SELECT public.stake_trading_on() AS udzialy_wlaczone;
