import { queryOptions } from "@tanstack/react-query";
import { getPrivateHangar } from "./private-hangar.functions";

/** CR-99 (docs/sql/0194): one private aircraft next to the airline. Rules and amounts are computed in SQL. */
export type PrivateAircraft = {
  id: string; registration: string; model: string; tier: number; location_icao: string; airframe_hours: number; status: string;
  payout: number; overdue_deduction: number; blocked: string | null;
  /** CR-138 (docs/sql/0224): flown inside the owner's airline, which pays the costs and earns the revenue. */
  company_pays?: boolean;
};
export type PrivateHangarStatus = {
  enabled: boolean; owner: boolean; wallet: number; company_cash: number | null; company_can_fund: boolean; aircraft: PrivateAircraft | null;
};

/** No polling: refreshed after a landing (dashboardRefreshKeys) and after the player's own actions. */
export const privateHangarQuery = queryOptions({
  queryKey: ["private-hangar"], queryFn: () => getPrivateHangar(), staleTime: 5 * 60_000, refetchInterval: false, refetchOnWindowFocus: false,
});

/** Who pays for the chosen aircraft, or why it cannot be bought (display only; buy_private_aircraft decides). */
export function purchasePlan(price: number, h: Pick<PrivateHangarStatus, "wallet" | "company_cash" | "company_can_fund">) {
  const fromCompany = Math.max(0, Math.round((price - h.wallet) * 100) / 100);
  const fromWallet = Math.round((price - fromCompany) * 100) / 100;
  const block = fromCompany === 0 ? null
    : !h.company_can_fund ? "Not enough SC on your private account"
    : (h.company_cash ?? 0) < fromCompany ? "Not enough company cash" : null;
  return { fromCompany, fromWallet, block };
}

/** What restructuring takes away; null = nothing private to lose. */
export function forfeitNotice(h: PrivateHangarStatus | null | undefined, money: (v: number) => string): string | null {
  if (!h?.enabled || !h.owner) return null;
  const parts = [h.aircraft ? `your private aircraft ${h.aircraft.registration} (${h.aircraft.model})` : null, h.wallet > 0 ? `${money(h.wallet)} on your private account` : null].filter(Boolean);
  return parts.length ? `You will also lose ${parts.join(" and ")}.` : null;
}
