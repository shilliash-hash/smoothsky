import { describe, expect, it } from "vitest";
import { betaInviteContent } from "./beta-mail.server";
import { isEmailLike } from "./beta-access";

describe("CR-67b beta invitation", () => {
  it("points to /auth on smoothsky.net and names the exact address", () => {
    const c = betaInviteContent("pilot@example.com");
    expect(c.text).toContain("https://smoothsky.net/auth");
    expect(c.text).toContain("pilot@example.com");
    expect(c.html).toContain("https://smoothsky.net/auth");
  });
  it("CR-111: Discord is required and comes before the account, ACARS after it", () => {
    const c = betaInviteContent("pilot@example.com");
    for (const body of [c.text, c.html]) {
      expect(body).toContain("You need it to play.");
      expect(body).toContain("We write in English on");
      const at = ["https://discord.gg/", "https://smoothsky.net/auth?email=", "to your SmoothSky name", "from our Discord and install it"].map((x) => body.indexOf(x));
      expect(at.every((i) => i >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
  });
  it("CR-140: the open launch mail no longer talks about a beta", () => {
    const c = betaInviteContent("pilot@example.com");
    expect(`${c.subject} ${c.text} ${c.html}`).not.toMatch(/\bbeta\b/i);
  });
  it("escapes the address in the HTML part", () => {
    expect(betaInviteContent('a"<b>@x.co').html).not.toContain("<b>@x.co");
  });
  it("e-mail check used by the form", () => {
    expect(isEmailLike("a@b.co")).toBe(true);
    expect(isEmailLike("a@b")).toBe(false);
    expect(isEmailLike("a b@c.co")).toBe(false);
  });
});
