-- 0136b · CR-52: numer lotu unikalny tylko wśród AKTYWNYCH lotów firmy (indeksy bez blokowania zapisów)
-- CREATE/DROP INDEX CONCURRENTLY nie może działać w transakcji. SQL Editor Supabase wysyła kilka instrukcji naraz jako
-- JEDNĄ niejawną transakcję, więc:  ►► zaznacz i uruchom KAŻDĄ instrukcję osobno (Ctrl+Enter na zaznaczeniu) ◄◄
-- Kolejność ma znaczenie: 1 → 2 → kontrola B → 3. Wszystko powtarzalne (IF NOT EXISTS / IF EXISTS).
-- Migracja nie wykonuje żadnego UPDATE na flights: rozliczone loty i zamrożone wyceny pozostają nietknięte.

-- A) Kontrola przed startem (read-only). Oczekiwane: flights_company_number_unique (UNIQUE, company_id, flight_number).
SELECT indexname, indexdef FROM pg_indexes
 WHERE schemaname = 'public' AND tablename = 'flights' AND indexdef ILIKE '%flight_number%';

-- 1) Zwykły indeks: generator auto-numerów (assign_flight_number / next_flight_number) robi NOT EXISTS
--    po (company_id, flight_number) przy każdym dispatchu. Bez niego po kroku 3 byłby seq-scan lotów firmy.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_flights_company_number
  ON public.flights (company_id, flight_number);

-- 2) Nowa reguła: ten sam numer może mieć tylko jeden aktywny lot w firmie. Zbiór statusów = aktywne loty z 0134
--    (DIVERTED zostaje aktywny do kontynuacji). COMPLETED / CANCELLED / ABANDONED zwalniają numer.
--    Nie może się nie udać: obecny globalny indeks gwarantuje brak duplikatów.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS flights_company_number_active_unique
  ON public.flights (company_id, flight_number)
  WHERE status IN ('DISPATCHED', 'EN_ROUTE', 'DIVERTED');

-- B) Kontrola (read-only): oba nowe indeksy VALID = true. Przerwany CONCURRENTLY zostawia INVALID:
--    wtedy DROP INDEX CONCURRENTLY tego indeksu i ponów jego CREATE. NIE przechodź do kroku 3, dopóki oba nie są VALID.
SELECT c.relname AS index, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
 WHERE c.relname IN ('idx_flights_company_number', 'flights_company_number_active_unique');

-- 3) Usunięcie starej reguły „numer unikalny na zawsze” (0018). Od tej chwili numer można powtarzać.
DROP INDEX CONCURRENTLY IF EXISTS public.flights_company_number_unique;

-- C) Kontrola po (read-only). Oczekiwane: idx_flights_company_number + flights_company_number_active_unique, brak starego.
SELECT indexname, indexdef FROM pg_indexes
 WHERE schemaname = 'public' AND tablename = 'flights' AND indexdef ILIKE '%flight_number%';
