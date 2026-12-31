// @vitest-environment jsdom
import { existsSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { GuideFilms } from "./GuideFilms";
import { GUIDE_FILMS } from "@/lib/guide-films";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: ReactNode }) => <a>{children}</a> }));
(globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

function render(chapter: string) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<GuideFilms chapter={chapter} />));
  return host;
}

describe("GuideFilms", () => {
  it("asks YouTube for nothing before Play, then loads only the clicked film", () => {
    const host = render("fbo");
    expect(host.querySelectorAll("button")).toHaveLength(4);
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.innerHTML).not.toMatch(/youtube(-nocookie)?\.com|ytimg/);
    act(() => { host.querySelector("button")!.click(); });
    const frames = host.querySelectorAll("iframe");
    expect(frames).toHaveLength(1);
    expect(frames[0]!.src).toBe("https://www.youtube-nocookie.com/embed/FRi32ZUf8XE?autoplay=1&rel=0");
    expect(frames[0]!.getAttribute("referrerpolicy")).toBe("strict-origin-when-cross-origin");
  });

  it("shows nothing in a chapter without films", () => {
    expect(render("freelancer").innerHTML).toBe("");
  });

  it("has a poster for every film", () => {
    for (const film of GUIDE_FILMS) expect(existsSync(`public/guide-films/${film.slug}.webp`), film.slug).toBe(true);
  });
});
