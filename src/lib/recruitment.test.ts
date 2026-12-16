import { describe, expect, it } from "vitest";
import { applyState, butterSmoothPct, recruitmentDot, trailTotal } from "./recruitment";
import { hiringSchema, recruitmentTextSchema } from "./recruitment-rules";

describe("CR-58 recruitment helpers", () => {
  it("butterSmoothPct handles empty and clamps", () => {
    expect(butterSmoothPct(0, 0)).toBeNull();
    expect(butterSmoothPct(3, 5)).toBe(60);
    expect(butterSmoothPct(9, 5)).toBe(100);
  });
  it("applyState follows the SQL rules", () => {
    const base = {
      hiring_mode: "approval" as const,
      my_application_status: null,
      flying_freelance: false,
    };
    expect(applyState(base, false)).toBe("can_apply");
    expect(applyState({ ...base, my_application_status: "PENDING" }, false)).toBe("pending");
    expect(applyState({ ...base, hiring_mode: "open" }, false)).toBe("open");
    expect(applyState({ ...base, flying_freelance: true }, false)).toBe("freelancing");
    expect(applyState(base, true)).toBe("roster_only_elsewhere");
  });
  it("recruitmentDot sums both sides and ignores junk", () => {
    expect(recruitmentDot(2, 3)).toBe(5);
    expect(recruitmentDot(undefined, null)).toBe(0);
    expect(recruitmentDot(-1, Number.NaN)).toBe(0);
  });
  it("schemas mirror SQL limits", () => {
    expect(hiringSchema.safeParse({ mode: "approval", roster: 40, freelance: 25 }).success).toBe(
      true,
    );
    expect(hiringSchema.safeParse({ mode: "wide", roster: 40, freelance: 25 }).success).toBe(false);
    expect(recruitmentTextSchema.safeParse("x".repeat(281)).success).toBe(false);
  });
});

describe("CR-76 pilot influence helpers", () => {
  it("adds the automatic-off alerts to the profile dot", () => {
    expect(recruitmentDot(1, 2, 3)).toBe(6);
    expect(recruitmentDot(0, 0)).toBe(0);
    expect(recruitmentDot(null, undefined, -4)).toBe(0);
  });
  it("sums deliberate cancels from the pilot trail", () => {
    expect(trailTotal(undefined)).toBe(0);
    expect(trailTotal(null)).toBe(0);
    expect(trailTotal({ days: 30, cancel_airborne: 2, abandon: 1, invalidated: 0 })).toBe(3);
  });
});
