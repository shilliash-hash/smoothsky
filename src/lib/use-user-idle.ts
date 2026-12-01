import { useEffect, useState } from "react";

export const USER_IDLE_TIMEOUT_MS = 60_000;
const MOUSEMOVE_THROTTLE_MS = 1_000;

/** Browser-only activity detector. Events never run during SSR. */
export function useUserIdle(timeoutMs = USER_IDLE_TIMEOUT_MS) {
  const [isIdle, setIsIdle] = useState(false);

  useEffect(() => {
    let lastActivity = Date.now();
    let lastMouseMove = 0;
    let idle = false;

    const updateIdle = (next: boolean) => {
      if (idle === next) return;
      idle = next;
      setIsIdle(next);
    };
    const checkIdle = () => updateIdle(document.hidden || Date.now() - lastActivity >= timeoutMs);
    const activity = () => {
      if (document.hidden) return;
      lastActivity = Date.now();
      updateIdle(false);
    };
    const mouseMove = () => {
      const now = Date.now();
      if (now - lastMouseMove < MOUSEMOVE_THROTTLE_MS) return;
      lastMouseMove = now;
      activity();
    };
    const visibility = () => {
      if (document.hidden) updateIdle(true);
      else checkIdle();
    };

    const blur = () => updateIdle(true);
    const focus = () => { lastActivity = Date.now(); checkIdle(); };
    window.addEventListener("blur", blur);
    window.addEventListener("focus", focus);
    const events = ["keydown", "click", "touchstart"] as const;
    for (const event of events) window.addEventListener(event, activity, { passive: true });
    window.addEventListener("scroll", activity, { passive: true, capture: true });
    window.addEventListener("mousemove", mouseMove, { passive: true });
    document.addEventListener("visibilitychange", visibility);
    const timer = window.setInterval(checkIdle, 1_000);
    checkIdle();

    return () => {
      window.clearInterval(timer);
      for (const event of events) window.removeEventListener(event, activity);
      window.removeEventListener("scroll", activity, { capture: true });
      window.removeEventListener("mousemove", mouseMove);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", focus);
    };
  }, [timeoutMs]);

  return isIdle;
}
