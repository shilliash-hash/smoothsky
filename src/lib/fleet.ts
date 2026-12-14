import { queryOptions } from "@tanstack/react-query";
import { getFleetOverview, getAircraftFinance, getCompanyResults, getRegistrationRules, getMaintenancePlan, getFboGuestSummary } from "./fleet.functions";
export const fleetOverviewQuery = queryOptions({ queryKey: ["fleet-overview"], queryFn: () => getFleetOverview(), staleTime: 5 * 60_000, refetchInterval: false });
export const aircraftFinanceQuery = (aircraft: string) => queryOptions({ queryKey: ["aircraft-finance", aircraft], queryFn: () => getAircraftFinance({ data: { aircraft } }), enabled: !!aircraft, staleTime: 5 * 60_000, refetchOnWindowFocus: false, refetchInterval: false });
export const companyResultsQuery = queryOptions({ queryKey: ["company-results"], queryFn: () => getCompanyResults(), staleTime: 10 * 60_000, refetchInterval: false });
// Static catalogue (~280 rows): cached for a day, no focus/reconnect refetch (was staleTime 0 → refetch on every mount).
export const registrationRulesQuery = queryOptions({ queryKey: ["registration-rules"], queryFn: () => getRegistrationRules(), staleTime: 24 * 60 * 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false, refetchInterval: false });
// CR-53: maintenance_plan only while the Dashboard MRO tag is open; no polling, no focus/reconnect refetch.
export const maintenancePlanQuery = (aircraft: string, enabled = true) => queryOptions({ queryKey: ["maintenance-plan", aircraft], queryFn: () => getMaintenancePlan({ data: { aircraft } }), enabled: enabled && !!aircraft, staleTime: 10 * 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false, refetchInterval: false, retry: false });
// CR-54: guest MRO revenue of one FBO, only after the owner opens its details (staleTime 5 min, no polling).
export const fboGuestSummaryQuery = (base: string, enabled = true) => queryOptions({ queryKey: ["fbo-guest-summary", base], queryFn: () => getFboGuestSummary({ data: { base } }), enabled: enabled && !!base, staleTime: 5 * 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false, refetchInterval: false, retry: false });
