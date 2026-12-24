import { memo, useId, useMemo } from "react";
import { drawAircraft, type AircraftDrawing } from "@/lib/aircraft-art";
import { AIRCRAFT_ART, LINE_UP_PREFERRED } from "@/lib/aircraft-art-types";

export const hasAircraftArt = (typeId: string | undefined): typeId is string =>
  !!typeId && Object.hasOwn(AIRCRAFT_ART, typeId);

const useClipId = () => `ac${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
const n2 = (v: number) => v.toFixed(2);

/** Technical drawing extras: axis, length and height with ticks. `u` is one screen pixel in metres. */
function Dimensions({ d, u }: { d: AircraftDrawing; u: number }) {
  const [bx, , bw] = d.box;
  const top = d.ground - d.H;
  const lineY = d.ground + 13 * u;
  const lineX = bx + bw + 9 * u;
  const gap = 31 * u;
  const tick = (x: number, y: number) =>
    `M${n2(x - 3 * u)} ${n2(y + 3 * u)}L${n2(x + 3 * u)} ${n2(y - 3 * u)}`;
  return (
    <g>
      <path className="ac-dim ac-axis" d={`M${n2(bx)} 0H${n2(bx + bw)}`} />
      <path
        className="ac-dim"
        d={
          `M0 ${n2(d.ground + 4 * u)}V${n2(lineY + 4 * u)}M${n2(d.L)} ${n2(d.ground + 4 * u)}V${n2(lineY + 4 * u)}` +
          `M0 ${n2(lineY)}H${n2(d.L / 2 - gap)}M${n2(d.L / 2 + gap)} ${n2(lineY)}H${n2(d.L)}${tick(0, lineY)}${tick(d.L, lineY)}` +
          `M${n2(lineX - 4 * u)} ${n2(top)}H${n2(lineX + 4 * u)}M${n2(lineX - 4 * u)} ${n2(d.ground)}H${n2(lineX + 4 * u)}` +
          `M${n2(lineX)} ${n2(top)}V${n2(d.ground)}${tick(lineX, top)}${tick(lineX, d.ground)}`
        }
      />
      <text
        className="ac-dimtext"
        fontSize={n2(12 * u)}
        textAnchor="middle"
        x={n2(d.L / 2)}
        y={n2(lineY + 4 * u)}
      >
        {d.L.toFixed(1)} m
      </text>
      <text
        className="ac-dimtext"
        fontSize={n2(12 * u)}
        textAnchor="middle"
        transform={`translate(${n2(lineX + 14 * u)} ${n2((top + d.ground) / 2)}) rotate(-90)`}
      >
        {d.H.toFixed(1)} m
      </text>
    </g>
  );
}

/**
 * CR-105: side view of one aircraft type.
 * draft = catalogue drawing on grid paper with dimensions; own = strong outline standing on the ground;
 * mini = the own outline as a small frameless thumbnail that takes the height of its row.
 * Renders nothing for a type without a drawing.
 */
export const AircraftProfile = memo(function AircraftProfile({
  typeId,
  name,
  variant = "draft",
  registration,
  locked = false,
  className = "",
}: {
  typeId: string | undefined;
  name: string;
  variant?: "draft" | "own" | "mini";
  registration?: string | undefined;
  locked?: boolean;
  className?: string;
}) {
  const uid = useClipId();
  const drawing = useMemo(
    () => (hasAircraftArt(typeId) ? drawAircraft(AIRCRAFT_ART[typeId]!, uid) : null),
    [typeId, uid],
  );
  if (!drawing) return null;
  const [bx, by, bw, bh] = drawing.box;
  // Dimension lines and lettering are sized for a drawing about 340 × 146 px
  const u = 1 / Math.min(294 / bw, 122 / bh);
  const box =
    variant === "draft" ? [bx, by, bw + 28 * u, drawing.ground - by + 20 * u] : drawing.box;
  return (
    <div className={`ac-sheet ac-sheet-${variant} ${className}`}>
      <svg
        className={`ac-art ac-${variant === "mini" ? "own" : variant}${locked ? " ac-locked" : ""}`}
        role="img"
        aria-label={`${name}, side view`}
        viewBox={box.map(n2).join(" ")}
        preserveAspectRatio={variant === "mini" ? "xMidYMid meet" : "xMidYMax meet"}
      >
        {variant === "draft" && <Dimensions d={drawing} u={u} />}
        <g dangerouslySetInnerHTML={{ __html: drawing.svg }} />
        {registration && (
          <text
            className="reg"
            x={n2(drawing.reg.x)}
            y={n2(drawing.reg.y)}
            fontSize={n2(drawing.reg.size * 1.35)}
            textAnchor="end"
          >
            {registration.slice(0, 10)}
          </text>
        )}
      </svg>
    </div>
  );
});

export type LineUpType = {
  id: string;
  manufacturer: string;
  model: string;
  tier: number;
  locked: boolean;
};

/** One representative per tier for the unfiltered market, or everything when one tier is chosen. */
export function pickLineUp<T extends { id: string; tier: number }>(
  types: T[],
  tier: number | null,
) {
  const drawn = types.filter((t) => hasAircraftArt(t.id));
  if (tier !== null) return drawn.filter((t) => t.tier === tier);
  const preferred = drawn.filter((t) => LINE_UP_PREFERRED.includes(t.id));
  const covered = new Set(preferred.map((t) => t.tier));
  for (const t of drawn) {
    if (covered.has(t.tier)) continue;
    covered.add(t.tier);
    preferred.push(t);
  }
  return preferred.sort((a, b) => a.tier - b.tier || AIRCRAFT_ART[a.id]!.L - AIRCRAFT_ART[b.id]!.L);
}

const HEIGHT = 250;
const GROUND = 194;

/** CR-105: the listed aircraft on one ground line in one scale, over a metre grid. */
export const AircraftLineUp = memo(function AircraftLineUp({
  types,
  onSelect,
}: {
  types: LineUpType[];
  onSelect: (id: string) => void;
}) {
  const uid = useClipId();
  const { items, width, px, metres } = useMemo(() => {
    const drawings = types
      .filter((t) => hasAircraftArt(t.id))
      .map((t) => ({ t, d: drawAircraft(AIRCRAFT_ART[t.id]!, `${uid}${t.id}`) }));
    const tallest = Math.max(1, ...drawings.map((x) => x.d.H));
    const scale = 150 / tallest;
    let x = 24;
    const placed = drawings.map(({ t, d }) => {
      const cell = Math.max(d.L * scale, 124);
      const item = { t, d, x, cell, left: x + (cell - d.L * scale) / 2 };
      x += cell + 26;
      return item;
    });
    return { items: placed, width: Math.ceil(x), px: scale, metres: tallest > 12 ? 5 : 1 };
  }, [types, uid]);
  if (items.length === 0) return null;
  const step = metres * px;
  return (
    <section aria-label="Aircraft to scale" className="mt-6">
      <div
        className="ac-apron"
        tabIndex={0}
        role="group"
        aria-label="Aircraft to scale, scrollable"
      >
        <svg className="ac-art" height={HEIGHT} style={{ width: `max(100%, ${width}px)` }}>
          <defs>
            <pattern
              id={`${uid}grid`}
              width={step}
              height={step}
              y={GROUND % step}
              patternUnits="userSpaceOnUse"
            >
              <path className="ac-grid" d={`M0 0H${step}M0 0V${step}`} />
            </pattern>
          </defs>
          <rect width="100%" height={GROUND} fill={`url(#${uid}grid)`} />
          <line className="ac-ground" x1="0" x2="100%" y1={GROUND} y2={GROUND} />
          <svg x="50%" overflow="visible">
            {items.map(({ t, d, x, cell, left }) => (
              <g
                key={t.id}
                role="button"
                tabIndex={0}
                aria-label={`${t.manufacturer} ${t.model}, ${d.L.toFixed(1)} m, show card`}
                className={`ac-parked ac-draft${t.locked ? " ac-locked" : ""}`}
                transform={`translate(${x - width / 2} 0)`}
                onClick={() => onSelect(t.id)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  onSelect(t.id);
                }}
              >
                <title>{`${t.manufacturer} ${t.model}`}</title>
                <rect className="ac-hit" width={cell} height={HEIGHT} />
                <g
                  transform={`translate(${n2(left - x)} ${n2(GROUND - d.ground * px)}) scale(${px.toFixed(3)})`}
                  dangerouslySetInnerHTML={{ __html: d.svg }}
                />
                <text className="ac-name" x={cell / 2} y={GROUND + 24} textAnchor="middle">
                  {t.model.length > 15 ? t.id : t.model}
                </text>
                <text className="ac-length" x={cell / 2} y={GROUND + 42} textAnchor="middle">
                  {d.L.toFixed(1)} m
                </text>
              </g>
            ))}
          </svg>
        </svg>
      </div>
      <p className="readout mt-1 text-right text-xs text-muted-foreground">
        To scale · grid {metres} m
      </p>
    </section>
  );
});
