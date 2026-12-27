import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** CR-117: Admin -> Users & companies. One read-only RPC (docs/sql/0212): 50 rows per page, filters and counts in SQL. */
export const ACCOUNT_TYPES = [
  { id: "AIRLINE", label: "Airlines" },
  { id: "FREELANCER", label: "Freelancers" },
  { id: "CONTRACT", label: "Contract pilots" },
  { id: "NONE", label: "No career yet" },
] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number]["id"];
export type PlayerView = "ACTIVE" | "DELETED";
export type AdminPlayer = {
  user_id: string; joined_at: string; account_type: AccountType;
  username: string | null; email: string | null; callsign: string | null;
  company_id: string | null; company_name: string | null; icao_code: string | null; is_supporter: boolean;
  roster_company: string | null; balance: number; fleet_count: number;
  deleted_at: string | null; auth_pending: boolean; deletion_due: string | null;
};
export type AdminPlayersPage = {
  rows: AdminPlayer[]; has_more: boolean;
  counts: { ACTIVE: number; DELETED: number; types: Record<AccountType, number> };
};
export const adminPlayersKey = ["admin-players"] as const;

export const listAdminPlayers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({
    view: z.enum(["ACTIVE", "DELETED"]),
    type: z.enum(["AIRLINE", "FREELANCER", "CONTRACT", "NONE"]).nullable(),
    search: z.string().max(100),
    afterAt: z.string().max(40).nullable(),
    afterId: z.string().uuid().nullable(),
  }))
  .handler(async ({ context, data }) => {
    const r = await context.supabase.rpc("admin_players_page" as never, {
      p_view: data.view, p_type: data.type, p_search: data.search,
      p_after_at: data.afterAt, p_after_id: data.afterId, p_limit: 50,
    } as never);
    if (r.error) throw new Error(r.error.code === "PGRST202" ? "The player list needs migration docs/sql/0212 first." : r.error.message);
    return r.data as unknown as AdminPlayersPage;
  });
