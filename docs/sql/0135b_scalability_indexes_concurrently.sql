-- 0135b · Skalowalność: indeksy budowane bez blokowania zapisów (audyt 2026-12-11)
-- CREATE/DROP INDEX CONCURRENTLY nie może działać w transakcji. SQL Editor Supabase wysyła kilka instrukcji naraz jako
-- JEDNĄ niejawną transakcję, więc:  ►► zaznacz i uruchom KAŻDĄ instrukcję osobno (Ctrl+Enter na zaznaczeniu) ◄◄
-- Wszystko jest powtarzalne (IF NOT EXISTS / IF EXISTS). ACARS i dispatch działają normalnie w trakcie budowy.
-- Można uruchomić przed albo po 0135.

-- A) Kontrola przed startem (read-only): oba indeksy (company_id, id DESC) na ledgerze istnieją i są identyczne
--    Oczekiwane: 2 wiersze z tą samą definicją kolumn: company_ledger_company_idx oraz idx_company_ledger_company_id_desc.
SELECT indexname, indexdef FROM pg_indexes
 WHERE schemaname = 'public' AND tablename = 'company_ledger' AND indexname IN ('company_ledger_company_idx', 'idx_company_ledger_company_id_desc');

-- 1) Ledger po reference: aircraft_finance (0135), fob_decommission_preview, cr46_finalize_fob, ranking (bazy FBO)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_company_ledger_company_reference
  ON public.company_ledger (company_id, reference);

-- 2) Dashboard „Operational flights · Recent” (src/lib/game.ts: COMPLETED+CANCELLED, completed_at DESC NULLS LAST, created_at DESC, LIMIT 8)
--    pollowany co 30 s przy aktywnym locie: dziś sortuje wszystkie zakończone loty firmy, z tym indeksem czyta 8 wierszy.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_flights_recent_done
  ON public.flights (company_id, completed_at DESC NULLS LAST, created_at DESC)
  WHERE status IN ('COMPLETED', 'CANCELLED');

-- 3) Usunięcie duplikatu (company_id, id DESC) z 0000; zostaje identyczny idx_company_ledger_company_id_desc z 0113.
--    Uruchom TYLKO jeśli kontrola A pokazała oba indeksy.
DROP INDEX CONCURRENTLY IF EXISTS public.company_ledger_company_idx;

-- B) Kontrola po (read-only): brak indeksów INVALID (przerwany CONCURRENTLY zostawia INVALID: wtedy DROP INDEX CONCURRENTLY
--    tego indeksu i ponów jego CREATE).
SELECT c.relname AS index, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
 WHERE c.relname IN ('idx_company_ledger_company_reference', 'idx_flights_recent_done', 'idx_company_ledger_company_id_desc');
