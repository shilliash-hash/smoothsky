import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { LegalStatus } from "./legal";

/**
 * CR-86 (docs/sql/0182). Every RPC checks auth.uid() / is_admin() in SQL; the middleware only supplies the caller's JWT.
 * Deletion = anonymisation in ONE SQL transaction (account_deletion_execute), then a Supabase Auth SOFT delete through the
 * Admin API (service role, server only). A hard delete of auth.users would cascade into profiles -> pilot_ledger, which is
 * append-only, so it must never be used for accounts that have played.
 */
async function softDeleteAuthUser(userId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const deleted = await supabaseAdmin.auth.admin.deleteUser(userId, true);
  if (deleted.error && !/not.?found/i.test(deleted.error.message)) {
    console.error("[cr86] auth soft delete failed", deleted.error.code ?? deleted.error.message);
    return false;
  }
  const marked = await supabaseAdmin.rpc("account_deletion_mark_auth_deleted" as never, { p_user_id: userId } as never);
  if (marked.error) console.error("[cr86] mark_auth_deleted failed", marked.error.message);
  return true;
}

export const requestAccountDeletion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ confirmation: z.literal("DELETE") }))
  .handler(async ({ context, data }) => {
    const r = await context.supabase.rpc("account_deletion_request" as never, { p_confirm: data.confirmation } as never);
    if (r.error) throw new Error(r.error.message);
    return r.data as unknown as { status: "SCHEDULED"; requested_at: string; scheduled_for: string };
  });

export const cancelAccountDeletion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const r = await context.supabase.rpc("account_deletion_cancel" as never);
    if (r.error) throw new Error(r.error.message);
    return { cancelled: true as const };
  });

/** The user finishes their own deletion after the grace period (SQL refuses earlier). */
export const executeMyAccountDeletion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ confirmation: z.literal("DELETE") }))
  .handler(async ({ context }) => {
    const r = await context.supabase.rpc("account_deletion_execute" as never, { p_user_id: context.userId } as never);
    if (r.error) throw new Error(r.error.message);
    const authDeleted = await softDeleteAuthUser(context.userId);
    return { deleted: true as const, authDeleted };
  });

export const exportMyData = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const r = await context.supabase.rpc("my_data_export" as never);
    if (r.error) throw new Error(r.error.message);
    return JSON.stringify(r.data, null, 2);
  });

export const acceptLegal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ docs: z.array(z.enum(["terms", "privacy"])).min(1).max(2) }))
  .handler(async ({ context, data }) => {
    const r = await context.supabase.rpc("legal_accept" as never, { p_docs: data.docs } as never);
    if (r.error) throw new Error(r.error.message);
    return r.data as unknown as LegalStatus;
  });

// ---- Admin queue -------------------------------------------------------------------------------------------------
export type DeletionRow = {
  user_id: string; status: "SCHEDULED" | "CANCELLED" | "DONE"; requested_at: string; scheduled_for: string;
  executed_at: string | null; auth_deleted_at: string | null; email: string | null; company: string | null; active_flights: boolean;
};
export type DeletionPage = { rows: DeletionRow[]; counts: { scheduled: number; due: number; auth_pending: number } };

export const listAccountDeletions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({
    status: z.enum(["SCHEDULED", "CANCELLED", "DONE"]),
    afterAt: z.string().max(40).nullable().optional(),
    afterId: z.string().uuid().nullable().optional(),
  }))
  .handler(async ({ context, data }) => {
    const r = await context.supabase.rpc("admin_account_deletions" as never, {
      p_status: data.status, p_after_at: data.afterAt ?? null, p_after_id: data.afterId ?? null, p_limit: 50,
    } as never);
    if (r.error) throw new Error(r.error.message);
    return r.data as unknown as DeletionPage;
  });

/** Admin: anonymise now (with or without a request) and soft-delete the sign-in identity. Retrying finishes a failed Auth step. */
export const adminExecuteAccountDeletion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ userId: z.string().uuid(), confirmation: z.literal("DELETE") }))
  .handler(async ({ context, data }) => {
    const access = await context.supabase.rpc("is_admin");
    if (access.error || !access.data) throw new Error("Administrator access required");
    if (data.userId === context.userId) throw new Error("Cannot delete your own account");
    const r = await context.supabase.rpc("account_deletion_execute" as never, { p_user_id: data.userId } as never);
    if (r.error) throw new Error(r.error.message);
    const authDeleted = await softDeleteAuthUser(data.userId);
    if (!authDeleted) throw new Error("Game data was anonymised, but the sign-in account could not be deleted. Retry to finish.");
    return { deleted: true as const };
  });
