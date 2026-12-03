import { queryOptions } from "@tanstack/react-query";
import { getVacationStatus } from "./vacation.functions";

export const vacationQuery = queryOptions({
  queryKey: ["vacation-status"],
  queryFn: () => getVacationStatus(),
  staleTime: 5 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  retry: false,
});