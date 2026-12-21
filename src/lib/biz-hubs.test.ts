import { describe, expect, it } from "vitest";
import { bizHubSet, parseIcaoList } from "./biz-hubs";
import { validateEconomyValue } from "./admin-rules";

describe("biz hubs (CR-95)", () => {
  it("reads the hub list and ignores broken values", () => {
    expect(bizHubSet({ mission_bizjet_hubs: ["LFPB", "KTEB"] }).has("KTEB")).toBe(true);
    for (const bad of [undefined, null, {}, { mission_bizjet_hubs: 5 }, { mission_bizjet_hubs: [1] }]) expect(bizHubSet(bad).size).toBe(0);
  });
  it("parses pasted codes", () => expect(parseIcaoList(" lfpb, KTEB;\nkteb  EGLF,")).toEqual(["LFPB", "KTEB", "EGLF"]));
  it("accepts only airport codes for the hub list", () => {
    expect(validateEconomyValue("mission_bizjet_hubs", ["LFPB", "KTEB"], ["LFPB"])).toEqual(["LFPB", "KTEB"]);
    for (const bad of [[13], ["LF PB"], ["LFPB", "LFPB"], 5, { a: 1 }]) expect(() => validateEconomyValue("mission_bizjet_hubs", bad, ["LFPB"])).toThrow();
    expect(() => validateEconomyValue("mission_bizjet_hub_share", 1.5, 0.3)).toThrow();
  });
  it("keeps the kind of value of settings without their own rule", () => {
    const rate = { GA_T1_T3: 0, BIZJET_T4: 5 };
    expect(validateEconomyValue("mission_class_charter_nm_rate", { GA_T1_T3: 0, BIZJET_T4: 6 }, rate)).toEqual({ GA_T1_T3: 0, BIZJET_T4: 6 });
    for (const bad of [5, { BIZJET_T4: 6 }, { GA_T1_T3: 0, BIZJET_T4: null }, { GA_T1_T3: 0, BIZJET_T4: "6" }, [0, 5]]) expect(() => validateEconomyValue("mission_class_charter_nm_rate", bad, rate)).toThrow();
    expect(validateEconomyValue("mission_class_enabled", false, true)).toBe(false);
    expect(() => validateEconomyValue("mission_class_enabled", 1, true)).toThrow();
    expect(() => validateEconomyValue("mx_overdue_enforce_from", "soon", "2026-12-11")).toThrow();
    expect(validateEconomyValue("mission_class_per_run", 10, 12)).toBe(10);
  });
});
