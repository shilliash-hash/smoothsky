import { describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { adhocAirportQuery, normalizeAdhocIcao, resolveSelectedDestination } from "./adhoc-destination";

describe("ad-hoc destination", () => {
  it("keeps airport details cached for a full day without polling", () => {
    const q = adhocAirportQuery("LIPS", true);
    expect(q.staleTime).toBe(86_400_000);
    expect(q.gcTime).toBe(86_400_000);
    expect(q.refetchInterval).toBe(false);
    expect(q.queryKey).toEqual(["airport-detail", "LIPS"]);
  });
  it("does not query without a valid ICAO", () => {
    expect(normalizeAdhocIcao("li")).toBeNull();
    expect(normalizeAdhocIcao(" lips ")).toBe("LIPS");
    expect(adhocAirportQuery(null, true).enabled).toBe(false);
  });
  it("takes branch and match from the quote for ad-hoc airports", () => {
    const r = resolveSelectedDestination({ icao: "LIPS" }, { specialist_category: "ELECTRONICS", selected_match: true });
    expect(r?.freight_branch).toBe("ELECTRONICS");
    expect(r?.industry_match).toBe(true);
  });
  it("frozen board row wins over the quote", () => {
    const r = resolveSelectedDestination({ icao: "LIBP", freight_branch: "AEROSPACE_AUTO", industry_match: false }, { specialist_category: "ELECTRONICS", selected_match: true });
    expect(r?.freight_branch).toBe("AEROSPACE_AUTO");
    expect(r?.industry_match).toBe(false);
  });
});
