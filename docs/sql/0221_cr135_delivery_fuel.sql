-- 0221 · CR-135: paliwo startowe nowego samolotu 50 % → 5 % baku
-- Ręczna, powtarzalna (Supabase SQL Editor → PROD). Działa tylko na nowe dostawy (trigger init_aircraft_fuel).
-- Nie zmienia paliwa w obecnych samolotach, wycen, lotów ani księgi.
-- Powód: darmowe pół baku było warte do 3,4 tygodnia leasingu (GL6T), a zerwanie umowy kosztuje pół tygodnia.
-- Przy 5 % najwyższy wynik w katalogu to 0,34 tygodnia (dane z PROD 2026-12-30).
-- ROLLBACK: UPDATE public.economy_config SET value = '0.5' WHERE key = 'initial_fuel_capacity_pct';
INSERT INTO public.economy_config (key, value, description)
VALUES ('initial_fuel_capacity_pct', '0.05', 'Share of tank capacity delivered with newly bought or leased aircraft (0–1)')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

-- KONTROLA: 0.05
SELECT key, value FROM public.economy_config WHERE key = 'initial_fuel_capacity_pct';
