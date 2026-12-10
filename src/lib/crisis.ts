import { queryOptions } from "@tanstack/react-query";
import { getCrisisHeadlines } from "./crisis.functions";

// CR-47 Real-World Crisis Missions (USGS + NASA EONET). Feeds are fetched by pg_cron inside Supabase every 6 h,
// never by the browser. The dashboard strip reads at most 3 tiny rows once per 30 min, no polling.
export type CrisisHeadline = {
  id: string;
  kind: "EARTHQUAKE" | "WILDFIRE" | "VOLCANO" | "STORM" | "FLOOD";
  title: string;
  headline: string | null;
  tier: number | null;
  created_at: string;
  open_missions: number;
  open_relay: number;
};

export const crisisHeadlinesQuery = queryOptions({
  queryKey: ["crisis-headlines"],
  queryFn: () => getCrisisHeadlines(),
  staleTime: 30 * 60_000,
  gcTime: 60 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

/** Crisis fields ride on rows that are already loaded (special_missions select, get_coop_board); no extra query. */
export const crisisTagOf = (row: object): string | null => {
  const tag = (row as { crisis_tag?: string | null }).crisis_tag;
  return typeof tag === "string" && tag.length > 0 ? tag : null;
};

export const crisisKindLabel: Record<CrisisHeadline["kind"], string> = {
  EARTHQUAKE: "Earthquake",
  WILDFIRE: "Wildfire",
  VOLCANO: "Volcano",
  STORM: "Severe storm",
  FLOOD: "Flood",
};
