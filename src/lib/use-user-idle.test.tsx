import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUserIdle, USER_IDLE_TIMEOUT_MS } from "./use-user-idle";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("two-minute user idle guard", () => {
  it("becomes idle at 120 seconds and resumes on keyboard activity", () => {
    const { result, unmount } = renderHook(() => useUserIdle());
    expect(result.current).toBe(false);

    act(() => { vi.advanceTimersByTime(USER_IDLE_TIMEOUT_MS - 1_000); });
    expect(result.current).toBe(false);
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(result.current).toBe(true);

    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "A" })); });
    expect(result.current).toBe(false);
    unmount();
  });

  it("stays idle while the document is hidden", () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const { result, unmount } = renderHook(() => useUserIdle());
    expect(result.current).toBe(true);

    act(() => { window.dispatchEvent(new MouseEvent("click")); });
    expect(result.current).toBe(true);
    unmount();
    hidden.mockRestore();
  });
});
