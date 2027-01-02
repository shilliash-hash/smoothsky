import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import { parseNotice, type MaintenanceNotice } from "./system-maintenance";

export type PublicSiteSettings = { donations_enabled: boolean; beta_requests_enabled: boolean; /** CR-147: null = none, missing = the server did not answer. */ maintenance?: MaintenanceNotice | null };
export type AdminSiteSetting = { value: boolean; updated_at: string; updated_by: string | null };

/** Public, whitelist-only (docs/sql/0184 + 0185 site_public_settings). Fail-closed: any problem = donations hidden and beta requests off. */
export const getPublicSiteSettings = createServerFn({ method: "GET" }).handler(async (): Promise<PublicSiteSettings> => {
  const closed: PublicSiteSettings = { donations_enabled: false, beta_requests_enabled: false };
  const url = process.env["SUPABASE_URL"];
  const key = process.env["SUPABASE_PUBLISHABLE_KEY"];
  if (!url || !key) return closed;
  const db = createClient<Database>(url, key, {
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const h = new Headers(init?.headers);
        if (key.startsWith("sb_") && h.get("Authorization") === `Bearer ${key}`) h.delete("Authorization");
        h.set("apikey", key);
        return fetch(input, { ...init, headers: h });
      },
    },
  });
  const { data, error } = await db.rpc("site_public_settings" as never);
  if (error || !data) return closed;
  const d = data as { donations_enabled?: unknown; beta_requests_enabled?: unknown; maintenance?: unknown };
  return { donations_enabled: d.donations_enabled === true, beta_requests_enabled: d.beta_requests_enabled === true, maintenance: parseNotice(d.maintenance) };
});

export const getAdminSiteSettings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<Record<string, AdminSiteSetting>> => {
    const { data, error } = await context.supabase.rpc("admin_site_settings" as never);
    if (error) throw new Error(error.message);
    return (data ?? {}) as unknown as Record<string, AdminSiteSetting>;
  });

export const setSiteSetting = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ key: z.enum(["donations_enabled", "beta_requests_enabled", "beta_admin_invites_enabled"]), value: z.boolean() }))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("admin_set_site_setting" as never, { p_key: data.key, p_value: data.value } as never);
    if (error) throw new Error(error.message);
    return { saved: true };
  });
