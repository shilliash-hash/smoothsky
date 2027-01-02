import { useEffect, useState } from "react";
import { localTime, utcDate, utcHands, utcTime } from "@/lib/utc-clock";

const TICKS = Array.from({ length: 60 }, (_, i) => i);

/**
 * CR-149: panel chronometer beside the Dashboard title. Uses the device clock only: no network, no polling.
 * It ticks on the second, and not at all while the tab is hidden. Rendered after mount, so SSR and hydration match.
 */
export function UtcClock() {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const ms = Date.now();
      setNow(ms);
      timer = window.setTimeout(tick, 1000 - (ms % 1000));
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  const time = now === null ? null : utcTime(now);
  const hands = now === null ? null : utcHands(now);
  const local = now === null ? null : localTime(now);
  return (
    <div
      role="group"
      aria-label="UTC clock"
      title="All SmoothSky times are in UTC (zulu)"
      className="flex shrink-0 items-center gap-3"
    >
      <svg
        className="utc-clock-dial h-[84px] w-[84px] shrink-0 lg:hidden xl:block"
        viewBox="0 0 100 100"
        aria-hidden="true"
      >
        <circle className="bezel" cx="50" cy="50" r="48" />
        <circle className="face" cx="50" cy="50" r="44" />
        {TICKS.map((i) => (
          <path
            key={i}
            className={i % 5 === 0 ? "tick major" : "tick"}
            d={i % 15 === 0 ? "M50 9V18" : i % 5 === 0 ? "M50 9V15" : "M50 9V11.5"}
            transform={`rotate(${i * 6} 50 50)`}
          />
        ))}
        {hands && (
          <>
            <path
              className="hand"
              strokeWidth="4"
              d="M50 55V29"
              transform={`rotate(${hands.hour} 50 50)`}
            />
            <path
              className="hand"
              strokeWidth="2.5"
              d="M50 56V16"
              transform={`rotate(${hands.minute} 50 50)`}
            />
            <path className="second" d="M50 60V13" transform={`rotate(${hands.second} 50 50)`} />
          </>
        )}
        <circle className="hub" cx="50" cy="50" r="2.8" />
      </svg>
      <div className="readout whitespace-nowrap">
        <p className="text-2xl font-semibold leading-none text-foreground">
          {time?.hhmm ?? "--:--"}
          <span className="text-base text-amber">:{time?.ss ?? "--"}</span>
          <span className="ml-1 text-base text-primary">Z</span>
        </p>
        <p className="mt-1.5 text-xs uppercase text-muted-foreground">
          {now === null ? "UTC" : `${utcDate(now)} · UTC`}
        </p>
        {local && (
          <p className="mt-0.5 text-xs text-muted-foreground">
            Your time {local.hhmm} ({local.offset})
          </p>
        )}
      </div>
    </div>
  );
}
