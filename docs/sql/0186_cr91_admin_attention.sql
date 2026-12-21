-- 0186 — CR-91: Admin inbox — jedno lekkie RPC z liczbą spraw czekających na admina (bąbelek przy ADMIN w górnym pasku).
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). Wymaga: public.is_admin(), 0146 (pirep_reviews), 0157/0185 (beta_access), 0182 (account_deletions).
-- Tylko odczyt: zero wpływu na company_ledger, loty, floty, wyceny i rozliczone loty. Zwraca same liczby (bez danych osobowych).
-- Każdy licznik idzie po istniejącym indeksie częściowym / kompozytowym i jest ucięty do 100 (UI pokazuje "99+").
-- Nowe źródło = jeden blok UNION ALL przy kotwicy /*CR91:sources*/ (label i sekcja przychodzą z serwera, frontend bez zmian).
-- Rollback: DROP FUNCTION public.admin_attention();  (frontend znosi brak funkcji po cichu).
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.is_admin()') IS NULL THEN RAISE EXCEPTION '0186 needs public.is_admin()'; END IF;
  IF to_regclass('public.pirep_reviews') IS NULL THEN RAISE EXCEPTION '0186 needs 0146'; END IF;
  IF to_regclass('public.beta_access') IS NULL THEN RAISE EXCEPTION '0186 needs 0157'; END IF;
  IF to_regclass('public.account_deletions') IS NULL THEN RAISE EXCEPTION '0186 needs 0182'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.admin_attention()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('key', s.key, 'label', s.label, 'section', s.section, 'count', s.n) ORDER BY s.ord)
    FROM (
      /*CR91:sources*/
      SELECT 1 AS ord, 'pirep_review' AS key, 'PIREP reviews' AS label, 'pireps' AS section,
             (SELECT count(*) FROM (SELECT 1 FROM public.pirep_reviews WHERE state = 'OPEN' LIMIT 100) x) AS n
      UNION ALL
      SELECT 2, 'beta_request', 'Account requests', 'beta',
             (SELECT count(*) FROM (SELECT 1 FROM public.beta_access WHERE status = 'PENDING' LIMIT 100) x)
      UNION ALL
      SELECT 3, 'account_deletion_due', 'Deletions to execute', 'deletions',
             (SELECT count(*) FROM (SELECT 1 FROM public.account_deletions WHERE status = 'SCHEDULED' AND scheduled_for <= now() LIMIT 100) x)
    ) s
    WHERE s.n > 0), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.admin_attention() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_attention() TO authenticated;

COMMIT;
