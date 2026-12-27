import { describe, expect, it } from "vitest";
import { MISSION_FLAVOURS, missionFlavour } from "./mission-flavour";
import { MISSION_CLASSES } from "./missions";

const m = { id: "3f1c2b9a-1111-4222-8333-944444444444", category: "CHARTER", aircraft_class: "BIZJET_T4" };

describe("missionFlavour", () => {
  it("is stable for one mission", () => expect(missionFlavour(m)).toEqual(missionFlavour({ ...m })));
  it("leaves Local Ops, crisis and unclassed rows alone", () => {
    expect(missionFlavour({ ...m, is_local: true })).toBeNull();
    expect(missionFlavour({ ...m, is_crisis: true })).toBeNull();
    expect(missionFlavour({ ...m, aircraft_class: null })).toBeNull();
    expect(missionFlavour({ ...m, category: "RELIEF", aircraft_class: "CARGO_T2_T3" })).toBeNull();
  });
  it("covers every world pill", () => {
    for (const [cls, c] of Object.entries(MISSION_CLASSES))
      expect(missionFlavour({ ...m, category: c.cargo ? "AOG" : "CHARTER", aircraft_class: cls })).not.toBeNull();
    expect(missionFlavour({ ...m, category: "MEDEVAC", aircraft_class: "CARGO_T2_T3" })).not.toBeNull();
  });
  it("has no duplicate titles", () => {
    const titles = Object.values(MISSION_FLAVOURS).flat().map((x) => x.title);
    expect(new Set(titles).size).toBe(titles.length);
  });
});
