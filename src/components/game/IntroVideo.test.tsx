// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntroVideo } from "./IntroVideo";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: ReactNode }) => <a>{children}</a> }));
(globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); document.body.innerHTML = ""; });

describe("IntroVideo", () => {
  it("asks YouTube for nothing before Play, then loads the privacy-enhanced player with a referrer", () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<IntroVideo />));
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.innerHTML).not.toMatch(/youtube(-nocookie)?\.com|ytimg/);
    act(() => { host.querySelector("button")!.click(); });
    const frame = host.querySelector("iframe")!;
    expect(frame.src).toBe("https://www.youtube-nocookie.com/embed/I15-CcYNjuo?autoplay=1&rel=0");
    expect(frame.getAttribute("referrerpolicy")).toBe("strict-origin-when-cross-origin");
  });
});
