import { describe, expect, it } from "vitest";
import { authErrorMessage, captchaReady } from "./auth-captcha";

describe("CR-112 captcha on /auth", () => {
  it("waits for a token, but a missing key or a blocked widget does not lock the form", () => {
    expect(captchaReady({ siteKey: "k", token: null, failed: false })).toBe(false);
    expect(captchaReady({ siteKey: "k", token: "t", failed: false })).toBe(true);
    expect(captchaReady({ siteKey: "k", token: null, failed: true })).toBe(true);
    expect(captchaReady({ siteKey: "", token: null, failed: false })).toBe(true);
  });
  it("explains a captcha refusal and keeps the other messages", () => {
    expect(authErrorMessage({ message: "x", code: "captcha_failed" })).toContain("security check failed");
    expect(authErrorMessage({ message: "captcha protection: request disallowed (no captcha_token found)" })).toContain("security check failed");
    expect(authErrorMessage({ message: "Invalid login credentials" })).toBe("Invalid email or password");
    expect(authErrorMessage({ message: "Email not confirmed" })).toBe("Email not confirmed");
  });
});
