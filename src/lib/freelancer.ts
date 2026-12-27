import { queryOptions } from "@tanstack/react-query";
import { getFreelancerStatus } from "./freelancer.functions";

/** CR-97 (docs/sql/0192). Every rule and amount is computed in SQL; this file only reads and formats it. */
type Split = { company: number; wallet: number };
export type ConversionResult = Split & { company_id: string; full: boolean; earned: number; flights: number };
export type FreelancerBase = {
  enabled: boolean; can_start: boolean; start_capital: number; airline_capital: number; max_tier: number; max_lease_weeks: number;
  freeze_min_days: number; converted_at: string | null;
  /** CR-115: true when an airline owner may close the airline (absent before docs/sql/0210). */
  exit_enabled?: boolean;
};
export type ActiveFreelancer = FreelancerBase & {
  active: true; company_id: string; home_icao: string; last_icao: string | null; cash: number; wallet: number;
  earned: number; flights: number; need_earned: number; need_flights: number; ready: boolean;
  blocker: "ARREARS" | "ACTIVE_FLIGHT" | "FROZEN" | null; full: Split; early: Split;
  restart: { available: boolean; max_cash: number; next_at: string | null }; next_freeze_at: string | null;
  /** CR-115: set after an airline was closed. `frozen` comes back with the next airline, not before `return_at`. */
  returner?: boolean; frozen?: number; return_at?: string | null;
};
export type FreelancerStatus = (FreelancerBase & { active: false }) | ActiveFreelancer;

/** No polling: refreshed after a landing (dashboardRefreshKeys) and after the player's own actions. */
export const freelancerQuery = queryOptions({
  queryKey: ["freelancer"], queryFn: () => getFreelancerStatus(), staleTime: 5 * 60_000, refetchInterval: false, refetchOnWindowFocus: false,
});

export const isFreelancer = (company: unknown): boolean =>
  !!company && typeof company === "object" && (company as { business_type?: unknown }).business_type === "FREELANCER";

/** Market limits before the status is loaded; the database guards are authoritative. */
export const FREELANCER_DEFAULTS = { max_tier: 3, max_lease_weeks: 4 };

export const progressPct = (value: number, goal: number) =>
  goal > 0 ? Math.max(0, Math.min(100, Math.floor((value / goal) * 100))) : 100;

export const blockerText: Record<"ARREARS" | "ACTIVE_FLIGHT" | "FROZEN", string> = {
  ARREARS: "Pay off your debt first.",
  ACTIVE_FLIGHT: "Finish or cancel your active flight first.",
  FROZEN: "End the account freeze first.",
};

/** CR-115 (docs/sql/0210). The quote is the real closing run inside a rolled-back transaction. */
export type AirlineExitResult = {
  cash_before: number; aircraft: { registration: string; ownership: "OWNED" | "LEASED" | "RENTAL"; amount: number }[];
  fbos_closed: number; pilots_released: number; cash_after_sale: number; stakes_paid: number; capital_returned: number;
  profit: number; wallet: number; frozen: number; private_funding: number; wallet_eligible: boolean;
  debt_written_off: number; private_forfeited: boolean; freelancer_cash: number; return_at: string;
};
export type AirlineExitQuote = {
  icao: string; name: string; blockers: { code: string; text: string }[]; quote: AirlineExitResult | null;
  return_days: number; repeat_days: number; stake_lock_days: number;
};
