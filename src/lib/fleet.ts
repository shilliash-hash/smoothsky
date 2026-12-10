import { queryOptions } from "@tanstack/react-query";
import { getFleetOverview, getAircraftFinance, getCompanyResults, getRegistrationRules } from "./fleet.functions";
export const fleetOverviewQuery = queryOptions({ queryKey: ["fleet-overview"], queryFn: () => getFleetOverview(), staleTime: 5 * 60_000, refetchInterval: false });
export const aircraftFinanceQuery = (aircraft: string) => queryOptions({ queryKey: ["aircraft-finance", aircraft], queryFn: () => getAircraftFinance({ data: { aircraft } }), enabled: !!aircraft, staleTime: 5 * 60_000, refetchOnWindowFocus: false, refetchInterval: false });
export const companyResultsQuery = queryOptions({ queryKey: ["company-results"], queryFn: () => getCompanyResults(), staleTime: 10 * 60_000, refetchInterval: false });
export const registrationRulesQuery = queryOptions({ queryKey: ["registration-rules"], queryFn: () => getRegistrationRules() });
