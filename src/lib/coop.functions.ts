import { routeWaypointsSchema } from "@/lib/route-waypoints";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import type { CoopContractDetail, CoopMine, CoopSectorPreview, RelayBoardPage } from "./coop";

// CR-32 Relay Freight: every read and write goes through SECURITY DEFINER RPCs (docs/sql/0117).
// The coop_* tables have no RLS policies for players, so a .from("coop_*") call would return nothing.

const icao = z
  .string()
  .trim()
  .min(3)
  .max(8)
  .transform((s) => s.toUpperCase());

export const getRelayBoard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      tier: z.number().int().min(1).max(7).nullable().optional(),
      fits: z.boolean().optional(),
      cursorAt: z.string().nullable().optional(),
      cursorId: z.string().uuid().nullable().optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { data: page, error } = await context.supabase.rpc(
      "get_relay_board" as never,
      {
        p_tier: data.tier ?? null,
        p_fits: data.fits ?? false,
        p_cursor_at: data.cursorAt ?? null,
        p_cursor_id: data.cursorId ?? null,
        p_limit: 25,
      } as never,
    );
    if (error) throw new Error(error.message);
    return page as unknown as RelayBoardPage;
  });

export const getCoopContract = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase.rpc(
      "get_coop_contract" as never,
      { p_id: data.id } as never,
    );
    if (error) throw new Error(error.message);
    return row as unknown as CoopContractDetail | null;
  });

export const getMyCoop = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data: row, error } = await context.supabase.rpc("get_my_coop" as never);
    if (error) throw new Error(error.message);
    return row as unknown as CoopMine;
  });

export const reserveCoopLeg = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ contract: z.string().uuid(), to: icao }))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase.rpc(
      "reserve_coop_leg" as never,
      { p_contract: data.contract, p_to_icao: data.to } as never,
    );
    if (error) throw new Error(error.message);
    return row as unknown as {
      leg_id: string;
      planned_to_icao: string;
      planned_progress_nm: number;
      reserved_until: string;
    };
  });

export const releaseCoopLeg = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ leg: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc(
      "release_coop_leg" as never,
      { p_leg: data.leg } as never,
    );
    if (error) throw new Error(error.message);
    return true;
  });

export const releaseCoopRofr = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ contract: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc(
      "release_coop_rofr" as never,
      { p_contract: data.contract } as never,
    );
    if (error) throw new Error(error.message);
    return true;
  });

export const previewCoopSector = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ leg: z.string().uuid(), aircraft: z.string().uuid(), to: icao }))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase.rpc(
      "coop_sector_preview" as never,
      { p_leg: data.leg, p_aircraft: data.aircraft, p_destination: data.to } as never,
    );
    if (error) throw new Error(error.message);
    return row as unknown as CoopSectorPreview;
  });

export const dispatchCoopSector = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      leg: z.string().uuid(),
      aircraft: z.string().uuid(),
      to: icao,
      flightNumber: z.string().trim().max(8).optional(),
      targetFuelGal: z.number().finite().min(0).max(1000000).optional(),
      routeWaypoints: routeWaypointsSchema.optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const fueled = data.targetFuelGal !== undefined; // CR-110 (docs/sql/0207)
    const { data: fid, error } = await context.supabase.rpc(
      (fueled ? "dispatch_coop_sector_fueled" : "dispatch_coop_sector") as never,
      {
        p_leg: data.leg,
        p_aircraft: data.aircraft,
        p_destination: data.to,
        p_flight_number: data.flightNumber || null,
        ...(fueled ? { p_target_fuel_gal: data.targetFuelGal } : {}),
      } as never,
    );
    if (error) throw new Error(error.message);
    if (data.routeWaypoints) {
      // Visual-only route; a failure here must not undo a successful dispatch.
      await context.supabase.rpc("set_flight_route", { p_flight: fid as unknown as string, p_waypoints: data.routeWaypoints as never });
    }
    return fid as unknown as string;
  });
