import { queryOptions, useQuery } from "@tanstack/react-query";
import { getAdminSiteSettings, getPublicSiteSettings, type PublicSiteSettings } from "./site-settings.functions";

/**
 * CR-88 (docs/sql/0184): site settings outside the game rules. Today only the Donations switch.
 * One tiny read, long staleTime, no polling and no focus/reconnect refetch: a change reaches open tabs within 10 minutes
 * (or on reload); new visitors of the landing page get it from the route loader.
 */
export const siteSettingsQuery = queryOptions({
  queryKey: ["site-settings"],
  queryFn: () => getPublicSiteSettings(),
  // CR-147: during maintenance (or when the server did not answer) the next page or return to the tab asks again after 1 min.
  staleTime: query => (query.state.data && query.state.data.maintenance === null ? 10 * 60_000 : 60_000),
  gcTime: 60 * 60_000,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

export const adminSiteSettingsQuery = queryOptions({
  queryKey: ["admin-site-settings"],
  queryFn: () => getAdminSiteSettings(),
  staleTime: 60_000,
  refetchOnWindowFocus: false,
});

/**
 * Fail-closed: while loading or on any error the donation link stays hidden and the beta request form counts as OFF (CR-90).
 * `initial` (landing page loader) seeds the cache, so the first paint needs no extra request.
 */
export function usePublicSiteSettings(initial?: PublicSiteSettings | null) {
  const { data, isPending } = useQuery({ ...siteSettingsQuery, ...(initial ? { initialData: initial } : {}) });
  return { donations: data?.donations_enabled === true, betaRequests: data?.beta_requests_enabled === true, loaded: !isPending };
}

export function useDonationsEnabled(): boolean {
  return usePublicSiteSettings().donations;
}
