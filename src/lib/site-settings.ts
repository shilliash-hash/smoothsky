import { queryOptions, useQuery } from "@tanstack/react-query";
import { getAdminSiteSettings, getPublicSiteSettings } from "./site-settings.functions";

/**
 * CR-88 (docs/sql/0184): site settings outside the game rules. Today only the Donations switch.
 * One tiny read, long staleTime, no polling and no focus/reconnect refetch: a change reaches open tabs within 10 minutes
 * (or on reload); new visitors of the landing page get it from the route loader.
 */
export const siteSettingsQuery = queryOptions({
  queryKey: ["site-settings"],
  queryFn: () => getPublicSiteSettings(),
  staleTime: 10 * 60_000,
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

/** Fail-closed: while loading or on any error the donation link stays hidden. */
export function useDonationsEnabled(initial?: boolean | null): boolean {
  const { data } = useQuery({ ...siteSettingsQuery, ...(initial == null ? {} : { initialData: { donations_enabled: initial } }) });
  return data?.donations_enabled === true;
}
