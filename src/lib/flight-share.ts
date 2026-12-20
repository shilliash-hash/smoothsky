// CR-87 — browser side of the Shareable Flight Card. One tiny read when the share section opens (my_flight_share_for) and one RPC per click.
// No polling, no focus refetch; the card itself is rendered by the Worker (/og/<slug>.png) from the frozen snapshot. Types: see flight-card.ts.
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { MyFlightShare } from "@/lib/flight-card";

export function myFlightShareQuery(flightId: string) {
  return queryOptions({
    queryKey: ["flight-share", flightId],
    staleTime: Infinity,          // only our own mutations change it
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("my_flight_share_for" as never, { p_flight: flightId } as never);
      if (error) return null;     // before 0183 is installed the section just offers nothing
      return (data ?? null) as MyFlightShare | null;
    },
  });
}

export type ShareOptions = { showCallsign: boolean; showDetails: boolean; showTouchdown: boolean | null };
export async function createFlightShare(flightId: string, o: ShareOptions): Promise<MyFlightShare> {
  const { data, error } = await supabase.rpc("create_flight_share" as never, {
    p_flight: flightId, p_show_callsign: o.showCallsign, p_show_details: o.showDetails, p_show_touchdown: o.showTouchdown,
  } as never);
  if (error) throw new Error(error.message);
  return data as unknown as MyFlightShare;
}
export async function revokeFlightShare(slug: string): Promise<void> {
  const { error } = await supabase.rpc("revoke_flight_share" as never, { p_slug: slug } as never);
  if (error) throw new Error(error.message);
}
