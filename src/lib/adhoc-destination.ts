import { supabase } from "@/integrations/supabase/client";
import type { FreightMarket } from "@/lib/freight-market";

export const ADHOC_AIRPORT_CACHE_MS = 24 * 60 * 60 * 1000;
export const ADHOC_AIRPORT_COLUMNS = "icao,iata,name,city,country,airport_type,classification_source,development_level,elevation_ft,lat,lon,longest_runway_ft,runway_surface,size,freight_code" as const;

export function normalizeAdhocIcao(value: string | null | undefined) {
  const icao = (value ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{3,4}$/.test(icao) ? icao : null;
}

/** Static airport metadata for one typed ICAO; cached a full day, never polled. */
export function adhocAirportQuery(icao: string | null, enabled: boolean) {
  return {
    queryKey: ["airport-detail", icao] as const,
    enabled: enabled && icao !== null,
    staleTime: ADHOC_AIRPORT_CACHE_MS,
    gcTime: ADHOC_AIRPORT_CACHE_MS,
    refetchInterval: false as const,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("airports").select(ADHOC_AIRPORT_COLUMNS).eq("icao", icao ?? "").maybeSingle();
      if (error) throw error;
      return data;
    },
  };
}

type FreightFields = { freight_branch?: string | null | undefined; industry_match?: boolean | null | undefined };

/** Frozen board rows keep their own freight fields; ad-hoc airports take them from the quote. */
export function resolveSelectedDestination<T extends { icao: string }>(raw: (T & FreightFields) | null | undefined, market: Pick<FreightMarket, "specialist_category" | "selected_match"> | null | undefined) {
  if (!raw) return null;
  const branch = raw.freight_branch !== undefined && raw.freight_branch !== null ? raw.freight_branch : market?.specialist_category ?? undefined;
  const match = raw.industry_match !== undefined && raw.industry_match !== null ? Boolean(raw.industry_match) : Boolean(market?.selected_match);
  return { ...raw, freight_branch: branch ?? undefined, industry_match: match };
}
