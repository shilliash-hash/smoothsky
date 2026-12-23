// CR-35 — public FBO registry on the Live Radar (docs/sql/0131). Read-only, no polling:
// one aggregated row per airport (loaded once with the layer), company list only after a click.
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type FboRegistryAirport = { icao: string; name: string | null; lat: number; lon: number; elev: number | null; n: number; hq: boolean; fuel: boolean; mx: boolean; wh?: boolean };
export type FboAirportRow = { name: string; code: string | null; base_type: "MAIN" | "SATELLITE"; fuel: boolean; mx: boolean; wh?: boolean; since: string };
export type FboAirport = { icao: string; fbos: FboAirportRow[] };

const NO_REFETCH = { refetchInterval: false, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false } as const;

export const fboRegistryQuery = (enabled: boolean) => queryOptions({
  queryKey: ["fbo-registry"], enabled, staleTime: 15 * 60_000, gcTime: 30 * 60_000, ...NO_REFETCH,
  queryFn: async () => {
    const { data, error } = await supabase.rpc("public_fbo_registry" as never);
    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown as FboRegistryAirport[]).filter(a => Number.isFinite(a.lat) && Number.isFinite(a.lon));
  },
});

export const fboAirportQuery = (icao: string | null) => queryOptions({
  queryKey: ["fbo-airport", icao], enabled: !!icao, staleTime: 15 * 60_000, gcTime: 30 * 60_000, ...NO_REFETCH,
  queryFn: async () => {
    const { data, error } = await supabase.rpc("public_fbo_airport" as never, { p_icao: icao } as never);
    if (error) throw new Error(error.message);
    return data as unknown as FboAirport;
  },
});

export const fboServices = (a: Pick<FboRegistryAirport, "hq" | "fuel" | "mx" | "wh">) => [a.hq ? "HQ" : null, a.fuel ? "FUEL" : null, a.mx ? "MRO" : null, a.wh ? "WAREHOUSE" : null].filter(Boolean).join(" · ");
