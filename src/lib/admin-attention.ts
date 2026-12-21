import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/** CR-91: what waits for an admin. One RPC returning counts only (docs/sql/0186). Sections and labels come from the server,
 *  so a new source needs no frontend change. No polling; refreshed by admin actions (invalidate `adminAttentionKey`). */
export type AdminAttentionItem = { key: string; label: string; section: string; count: number };
export const adminAttentionKey = ["admin-attention"] as const;

export const adminAttentionQuery = queryOptions({
  queryKey: adminAttentionKey,
  queryFn: async (): Promise<AdminAttentionItem[]> => {
    const r = await supabase.rpc("admin_attention" as never);
    if (r.error) return []; // 0186 not run yet (or not an admin): quietly show nothing
    return Array.isArray(r.data) ? (r.data as unknown as AdminAttentionItem[]) : [];
  },
  staleTime: 5 * 60_000,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  refetchInterval: false,
});

export const attentionTotal = (items: AdminAttentionItem[] | undefined) => (items ?? []).reduce((n, i) => n + i.count, 0);
export const attentionLabel = (n: number) => (n > 99 ? "99+" : String(n));
export const attentionBySection = (items: AdminAttentionItem[] | undefined, section: string) =>
  (items ?? []).filter(i => i.section === section).reduce((n, i) => n + i.count, 0);
