import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import type { MissionBoard } from "./missions";

export const getMissionPreviewAirports = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ codes: z.array(z.string().min(1).max(16)).max(200) }))
  .handler(async ({ data, context }) => {
    if (data.codes.length === 0) return [];
    const result = await context.supabase.from("airports")
      .select("icao, name, lat, lon, longest_runway_ft")
      .in("icao", [...new Set(data.codes)]).limit(200);
    if (result.error) throw new Error(result.error.message);
    return result.data ?? [];
  });

// G3 (docs/sql/0132): one slim SECURITY DEFINER read instead of select('*') plus a refresh RPC on every page view.
// The board RPC refreshes the shared board at most once per mission_board_refresh_seconds, hides expired offers,
// returns OPEN missions (crisis first, then nearest to the caller's airline aircraft), the caller's ACCEPTED mission
// and the last 10 COMPLETED ones — no JSONB blobs, no other players' rows.
export const getMissions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.rpc("get_mission_board" as never);
    if (error) throw new Error(error.message);
    const board = (data ?? { missions: [], server_time: Date.now() }) as unknown as MissionBoard;
    return { missions: board.missions ?? [], userId: context.userId, serverTime: Number(board.server_time) || Date.now() };
  });

export const acceptMission = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ mission: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("accept_special_mission", { p_mission: data.mission });
    if (error) throw new Error(error.message);
    return true;
  });

export const cancelMission = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ mission: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("cancel_special_mission", { p_mission: data.mission });
    if (error) throw new Error(error.message);
    return true;
  });
