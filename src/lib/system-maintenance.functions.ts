import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { MAINTENANCE_MESSAGE_MAX } from "./system-maintenance";

export type MaintenanceFlight = { id: string; flight_number: string | null; origin: string; destination: string; status: string; eta: string | null; last_position_at: string | null };
export type MaintenanceStatus = {
  now: string;
  window: { starts_at: string; expected_end_at: string; locked_at: string | null; message: string | null; started: boolean; buffer_min: number; resume_grace_min: number } | null;
  flights: { en_route: number; dispatched: number; diverted: number; last_landing_at: string | null; list: MaintenanceFlight[] };
};

/** Admin only: every RPC checks is_admin() in SQL (docs/sql/0232). */
export const getMaintenanceStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<MaintenanceStatus> => {
    const { data, error } = await context.supabase.rpc("admin_maintenance_status" as never);
    if (error) throw new Error(error.message);
    return data as unknown as MaintenanceStatus;
  });

export const saveMaintenance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ startsAt: z.string().datetime({ offset: true }).nullable(), expectedEndAt: z.string().datetime({ offset: true }), lockNow: z.boolean(), message: z.string().max(MAINTENANCE_MESSAGE_MAX) }))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("admin_maintenance_save" as never, { p_starts_at: data.startsAt, p_expected_end_at: data.expectedEndAt, p_lock_now: data.lockNow, p_message: data.message } as never);
    if (error) throw new Error(error.message);
    return { saved: true };
  });

export const endMaintenance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { error } = await context.supabase.rpc("admin_maintenance_end" as never);
    if (error) throw new Error(error.message);
    return { ended: true };
  });
