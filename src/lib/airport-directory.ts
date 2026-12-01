import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { MIN_SEARCH_CHARS, sanitizeSearch } from "./airport-search";
import { DISPATCH_SEARCH_DEBOUNCE_MS } from "./dispatch-airports";

export const AIRPORT_DIRECTORY_SEARCH_LIMIT = 25;
export const AIRPORT_DIRECTORY_COLUMNS = "icao,iata,name,city,country,size" as const;

export type DirectoryAirport = {
  icao: string;
  iata: string | null;
  name: string;
  city: string;
  country: string;
  size: number;
};

/** Bounded directory lookup; no full airport catalogue is ever downloaded. */
export async function searchAirportDirectory(query: string): Promise<DirectoryAirport[]> {
  const q = sanitizeSearch(query);
  if (q.length < MIN_SEARCH_CHARS) return [];
  const pattern = `%${q}%`;
  const { data, error } = await supabase
    .from("airports")
    .select(AIRPORT_DIRECTORY_COLUMNS)
    .or(`icao.ilike.${pattern},iata.ilike.${pattern},name.ilike.${pattern},city.ilike.${pattern},country.ilike.${pattern}`)
    .order("size", { ascending: false })
    .order("icao")
    .limit(AIRPORT_DIRECTORY_SEARCH_LIMIT);
  if (error) throw error;
  return data ?? [];
}

export function useAirportDirectorySearch(query: string) {
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), DISPATCH_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const q = sanitizeSearch(debounced);
  return useQuery({
    queryKey: ["airport-directory-search", q.toLowerCase()],
    queryFn: () => searchAirportDirectory(q),
    enabled: q.length >= MIN_SEARCH_CHARS,
    staleTime: 60_000,
  });
}
