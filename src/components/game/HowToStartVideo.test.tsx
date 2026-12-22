// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { HowToStartVideo } from "./HowToStartVideo";

(globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;
let root: Root | null = null;
function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<HowToStartVideo />));
  const press = (text: string) => act(() => { [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!.click(); });
  return { host, press };
}
afterEach(() => { act(() => root?.unmount()); document.body.innerHTML = ""; });

describe("HowToStartVideo", () => {
  it("requests no film before Play, then the English one", () => {
    const { host, press } = mount();
    expect(host.querySelector("video")).toBeNull();
    expect(host.innerHTML).not.toContain(".mp4");
    press("Watch the film");
    expect(host.querySelector("video")?.getAttribute("src")).toBe("https://media.smoothsky.net/onboarding/how-to-start-en-v2.mp4");
  });
  it("switches to Polish subtitles at the same moment", () => {
    const { host, press } = mount();
    press("Watch the film");
    host.querySelector("video")!.currentTime = 12;
    press("Polskie napisy");
    const video = host.querySelector("video")!;
    expect(video.src).toContain("how-to-start-pl-v2.mp4");
    act(() => { video.dispatchEvent(new Event("loadedmetadata")); });
    expect(video.currentTime).toBe(12);
  });
  it("offers a retry when the film cannot load", () => {
    const { host, press } = mount();
    press("Watch the film");
    act(() => { host.querySelector("video")!.dispatchEvent(new Event("error")); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("could not load");
    press("Try again");
    expect(host.querySelector("video")).not.toBeNull();
  });
});
