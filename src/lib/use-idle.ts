import { useCallback, useEffect, useRef, useState } from "react";

export const RADAR_IDLE_MS = 5 * 60_000;

/** True after `timeoutMs` without mouse/keyboard/scroll/touch activity. One timer, throttled resets. */
export function useIdle(timeoutMs: number) {
  const [idle, setIdle] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const last = useRef(0);
  const reset = useCallback(() => {
    last.current = Date.now();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setIdle(true), timeoutMs);
    setIdle(false);
  }, [timeoutMs]);
  useEffect(() => {
    reset();
    const onActivity = () => {
      if (idle) return; // once paused, only an explicit resume restarts polling
      if (Date.now() - last.current > 1000) reset();
    };
    const events = ["mousemove", "mousedown", "keydown", "scroll", "touchstart", "wheel"] as const;
    for (const e of events) window.addEventListener(e, onActivity, { passive: true });
    return () => {
      for (const e of events) window.removeEventListener(e, onActivity);
    };
  }, [reset, idle]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return { idle, resume: reset };
}
