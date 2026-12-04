import { queryOptions } from "@tanstack/react-query";
import { getDispatchActiveFlight } from "./dispatch-gate.functions";
import { dispatchGateRefreshPolicy } from "./dispatch-gate";

export const dispatchActiveFlightQuery = (userId: string) => queryOptions({
  queryKey: ["dispatch-active-flight", userId],
  queryFn: () => getDispatchActiveFlight(),
  ...dispatchGateRefreshPolicy,
});

export type DispatchActiveFlight = NonNullable<Awaited<ReturnType<typeof getDispatchActiveFlight>>>;