import { describe, expect, it } from "vitest";
import { DEFAULT_SORT, nextSort, showsWeeklyMovement, sortLeaderboard } from "./leaderboard-sort";
const rows = [
  { company_name: "Beta", home_base_icao: "EKCH", net_worth: 100, flight_count: 9, flight_hours: 1, passengers: 5 },
  { company_name: "Alpha", home_base_icao: "ENVA", net_worth: 300, flight_count: 2, flight_hours: 20, passengers: 1 },
];
describe("CR-40 leaderboard sorting", () => {
  it("first click on a numeric column sorts descending, second ascending", () => {
    const s = nextSort(DEFAULT_SORT, "flight_hours"); expect(s.dir).toBe("desc"); expect(nextSort(s, "flight_hours").dir).toBe("asc");
  });
  it("re-ranks by hours", () => { expect(sortLeaderboard(rows, { key: "flight_hours", dir: "desc" })[0]?.company_name).toBe("Alpha"); });
  it("sorts flights ascending", () => { expect(sortLeaderboard(rows, { key: "flight_count", dir: "asc" })[0]?.company_name).toBe("Alpha"); });
  it("sorts company name alphabetically", () => { expect(sortLeaderboard(rows, nextSort(DEFAULT_SORT, "company_name"))[0]?.company_name).toBe("Alpha"); });
  it("shows weekly movement only for default net worth order", () => { expect(showsWeeklyMovement(DEFAULT_SORT)).toBe(true); expect(showsWeeklyMovement({ key: "passengers", dir: "desc" })).toBe(false); });
});
