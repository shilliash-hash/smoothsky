import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { BetaListPage } from "./beta-access";

// CR-67b (docs/sql/0158). Every RPC starts with is_admin() in SQL; the middleware only supplies the caller's JWT.
const email = z.string().trim().toLowerCase().max(254).regex(/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/, "Invalid e-mail address");

export const listBetaAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({
    status: z.enum(["PENDING", "APPROVED", "REJECTED"]),
    afterCreated: z.string().max(40).nullable().optional(),
    afterEmail: z.string().max(254).nullable().optional(),
  }))
  .handler(async ({ context, data }) => {
    const { data: page, error } = await context.supabase.rpc("admin_beta_list" as never, {
      p_status: data.status, p_after_created: data.afterCreated ?? null, p_after_email: data.afterEmail ?? null, p_limit: 50,
    } as never);
    if (error) throw new Error(error.message);
    return page as unknown as BetaListPage;
  });

/** Approve (or pre-approve a new address) and e-mail the invitation. The approval stands even if the e-mail fails. */
export const approveBetaAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ email, note: z.string().trim().max(300).optional(), send: z.boolean().default(true) }))
  .handler(async ({ context, data }) => {
    const { error } = await context.supabase.rpc("admin_beta_decide" as never, { p_email: data.email, p_status: "APPROVED", p_note: data.note ?? null } as never);
    if (error) throw new Error(error.message);
    if (!data.send) return { approved: true as const, mail: { sent: false as const, reason: "not requested" } };
    const { sendBetaInvite } = await import("./beta-mail.server");
    const mail = await sendBetaInvite(data.email);
    if (mail.sent) {
      const marked = await context.supabase.rpc("admin_beta_mark_invited" as never, { p_email: data.email } as never);
      if (marked.error) console.error("[beta] mark_invited failed", marked.error.message);
    }
    return { approved: true as const, mail };
  });

export const resendBetaInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ email }))
  .handler(async ({ context, data }) => {
    // Idempotent re-approve: proves the caller is an admin (SQL is_admin()) and that the address is approved, keeps invited_at.
    const ok = await context.supabase.rpc("admin_beta_decide" as never, { p_email: data.email, p_status: "APPROVED", p_note: null } as never);
    if (ok.error) throw new Error(ok.error.message);
    const { sendBetaInvite } = await import("./beta-mail.server");
    const mail = await sendBetaInvite(data.email);
    if (mail.sent) await context.supabase.rpc("admin_beta_mark_invited" as never, { p_email: data.email } as never);
    return { mail };
  });

export const revokeBetaAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ email }))
  .handler(async ({ context, data }) => {
    const { error } = await context.supabase.rpc("admin_beta_decide" as never, { p_email: data.email, p_status: "REJECTED", p_note: null } as never);
    if (error) throw new Error(error.message);
    return { revoked: true as const };
  });
