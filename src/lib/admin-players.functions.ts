import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** CR-117/CR-144: Admin -> Users & companies. One read-only RPC (docs/sql/0212, 0228): 50 rows per page, filters, sorting and counts in SQL. */
export const ACCOUNT_TYPES = [
  { id: "AIRLINE", label: "Airlines" },
  { id: "FREELANCER", label: "Freelancers" },
  { id: "CONTRACT", label: "Contract pilots" },
  { id: "NONE", label: "No career yet" },
] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number]["id"];
export type PlayerView = "ACTIVE" | "DELETED";
export const PLAYER_SORTS = [
  { id: "JOINED", label: "Newest accounts" },
  { id: "RECENT", label: "Recently active" },
  { id: "IDLE", label: "Longest inactive" },
] as const;
export type PlayerSort = (typeof PLAYER_SORTS)[number]["id"];
export type AdminPlayer = {
  user_id: string; joined_at: string; account_type: AccountType;
  username: string | null; email: string | null; callsign: string | null;
  company_id: string | null; company_name: string | null; icao_code: string | null; is_supporter: boolean;
  roster_company: string | null; balance: number; fleet_count: number;
  deleted_at: string | null; auth_pending: boolean; deletion_due: string | null;
  /** Keyset cursor for the chosen order. */
  sort_at: string;
  /** Later of the last game action and the last time on the site (session refresh, about 1 h accurate). */
  last_active_at: string | null;
  /** Last game action; `last_action` is DISPATCH, ACARS or the ledger entry type of a paid decision. */
  last_action_at: string | null; last_action: string | null;
};
export type AdminPlayersPage = {
  rows: AdminPlayer[]; has_more: boolean;
  counts: { ACTIVE: number; DELETED: number; types: Record<AccountType, number> };
};
export const adminPlayersKey = ["admin-players"] as const;

/** "Today", "Yesterday", "12 days ago" by calendar day in the admin's time zone. */
export function daysAgo(iso: string, now = new Date()): string {
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.max(0, Math.round((midnight(now) - midnight(new Date(iso))) / 86_400_000));
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : `${days} days ago`;
}

export const listAdminPlayers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({
    view: z.enum(["ACTIVE", "DELETED"]),
    type: z.enum(["AIRLINE", "FREELANCER", "CONTRACT", "NONE"]).nullable(),
    sort: z.enum(["JOINED", "RECENT", "IDLE"]),
    search: z.string().max(100),
    afterAt: z.string().max(40).nullable(),
    afterId: z.string().uuid().nullable(),
  }))
  .handler(async ({ context, data }) => {
    const r = await context.supabase.rpc("admin_players_page" as never, {
      p_view: data.view, p_type: data.type, p_search: data.search,
      p_after_at: data.afterAt, p_after_id: data.afterId, p_limit: 50, p_sort: data.sort,
    } as never);
    if (r.error) throw new Error(r.error.code === "PGRST202" ? "The player list needs migration docs/sql/0228 first." : r.error.message);
    return r.data as unknown as AdminPlayersPage;
  });
