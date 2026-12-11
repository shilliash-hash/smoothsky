-- 0136 · CR-52: powtarzalny numer lotu (para z 0136b, który zmienia indeksy)
-- Uruchom PO 0136b. Powtarzalne (CREATE OR REPLACE), jedna transakcja.
-- dispatch_flight(uuid,text,text): (1) nowy komunikat kolizji, (2) numer wpisany przez gracza max 8 znaków (format tablicy
-- odlotów XXXNNNNN, było 12). CHECK flight_number_format na tabeli zostaje 3–12, więc historia nie jest walidowana ponownie
-- ani zmieniana. Ta sama sygnatura, uprawnienia
-- i przepływ co w 0018. Wszystkie ścieżki (/dispatch → dispatch_flight_loaded/_fueled/_full, crew → pilot_flight_action,
-- relay → dispatch_coop_sector) kończą tutaj. Konflikt numeru = unique_violation z flights_company_number_active_unique
-- w tej samej transakcji, więc cały dispatch (z opłatami i rezerwacjami) się wycofuje; trigger assign_flight_number
-- trzyma companies FOR UPDATE, więc równoległe dispatche w jednej firmie są serializowane.
-- Bez UPDATE istniejących lotów; frozen quotes / settled flights bez zmian. assign_flight_number / next_flight_number
-- bez zmian: auto-sekwencja dalej pomija każdy kiedykolwiek użyty numer.

BEGIN;

CREATE OR REPLACE FUNCTION public.dispatch_flight(p_aircraft uuid, p_destination text, p_flight_number text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  fid uuid;
  number text := nullif(upper(trim(p_flight_number)), '');
BEGIN
  IF number IS NOT NULL AND number !~ '^[A-Z][A-Z0-9]{2,7}$' THEN
    RAISE EXCEPTION 'Flight number must contain 3–8 letters or digits and start with a letter (board format XXXNNNNN)';
  END IF;
  fid := public.dispatch_flight(p_aircraft, p_destination);
  IF number IS NOT NULL THEN
    BEGIN
      UPDATE public.flights SET flight_number = number
       WHERE id = fid AND company_id IN (SELECT id FROM public.companies WHERE user_id = auth.uid());
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'A flight with number % is already dispatched. Change the flight number.', number;
    END;
  END IF;
  RETURN fid;
END $$;

REVOKE ALL ON FUNCTION public.dispatch_flight(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_flight(uuid, text, text) TO authenticated;

COMMIT;

-- Kontrola (read-only): treść funkcji zawiera nowy komunikat.
-- SELECT position('already dispatched. Change the flight number' IN pg_get_functiondef('public.dispatch_flight(uuid,text,text)'::regprocedure)) > 0;
