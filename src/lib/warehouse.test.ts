import { describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { keySection } from "./admin-sections";
import { factoryFee, orderRoom, shelfLabel, timeLeft, type WarehouseHub } from "./warehouse";

const hub = (over: Partial<WarehouseHub> = {}) => ({
  icao: "ENVA", base_type: "MAIN", level: 3, eligible: true, closing: false, capacity: 4000, stored: 1200, reserved: 0, incoming: 0,
  exports: ["ELECTRONICS"], boom: { starts_at: "", expires_at: "", active: true, ordered_kg: 1200 }, lots: [], orders: [], ...over,
}) as WarehouseHub;

describe("CR-101 commodity warehouse", () => {
  it("fee mirrors SQL: base fee per kg × category × kg", () => {
    expect(factoryFee({ fee_per_kg_base: 0.1 }, 1.4, 1200)).toBe(168);
  });
  it("room is the smaller of the boom limit and free space", () => {
    expect(orderRoom(hub(), { per_boom_kg: 3000 })).toBe(1800);
    expect(orderRoom(hub({ capacity: 2000 }), { per_boom_kg: 3000 })).toBe(800);
    expect(orderRoom(hub({ boom: null }), { per_boom_kg: 3000 })).toBe(0);
  });
  it("formats shelf life and time left", () => {
    expect(shelfLabel(336)).toBe("14 days");
    expect(shelfLabel(36)).toBe("36 h");
    expect(shelfLabel(0)).toBe("cannot be stored");
    const now = Date.parse("2026-12-22T12:00:00Z");
    expect(timeLeft("2026-12-22T21:00:00Z", now)).toBe("in 9 h");
    expect(timeLeft("2026-12-25T02:00:00Z", now)).toBe("in 2 d 14 h");
    expect(timeLeft("2026-12-22T11:00:00Z", now)).toBe("expired");
  });
  it("admin keys land in the Commodity warehouse section", () => {
    expect(keySection("warehouse_enabled")).toBe("warehouse");
    expect(keySection("warehouse_shelf_h_perishable")).toBe("warehouse");
    expect(keySection("route_pledges_enabled")).toBe("scheduled-routes");
  });
});
