import { useMemo, type CSSProperties } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { communityBoardNotes, charterKind, missionsQuery, type BoardFit, type Mission } from "@/lib/missions";
import { fleetOverviewQuery } from "@/lib/fleet";
import { companyQuery } from "@/lib/game";
import { formatCr } from "@/lib/rules";

// CR-50 Local Ops — "LOCAL DISPATCH · COMMUNITY BOARD" on the Dashboard.
// Reads the same cached ["missions"] query as /missions (get_mission_board, staleTime 10 min, no polling, no focus
// refetch): one fetch serves both screens. Crisis offers stay in the red BREAKING strip; this board shows every other
// OPEN offer, nearest to the player's aircraft first, and simply the nearest anywhere when nothing is close.
// Fleet fit (same rule as /missions, missionBoardFit in lib/missions): "X NM from <REG>" only counts aircraft that can
// carry the load; offers the airline can fly come first, offers nothing can carry show a red "No fitting aircraft".
// Fleet data comes from the Dashboard's already-loaded ["fleet-overview"] and ["company"] caches — no extra request.

const NEAR_NM = 150;
const NOTES = 6;
const PAPERS = ["#fde68a", "#fef3c7", "#fcd34d", "#fef08a"];
const PINS = ["#c2410c", "#2563eb", "#15803d", "#7c3aed", "#be123c"];

/** Stable "hand-pinned" look: tilt, offset, paper and pin come from the mission id, so the board never jumps between renders. */
function pinLayout(id: string) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  const r = (shift: number, mod: number) => ((h >>> shift) & 0xffff) % mod;
  return {
    rotate: `${(r(0, 61) - 30) / 10}deg`,          // -3.0° … +3.0°
    translate: `${r(4, 13) - 6}px ${r(8, 11) - 4}px`, // small x / y drift
    paper: PAPERS[r(12, PAPERS.length)],
    pin: PINS[r(16, PINS.length)],
    pinLeft: `${38 + r(20, 25)}%`,
  };
}

const corkStyle: CSSProperties = {
  background:
    "radial-gradient(circle at 20% 30%, #8d6a44 0 1px, transparent 2px) 0 0/9px 9px, radial-gradient(circle at 70% 60%, #5e4329 0 1px, transparent 2px) 0 0/13px 13px, #775737",
  boxShadow: "0 0 0 1px #0a1410, inset 0 0 0 1px #3d5a4c, inset 0 0 28px rgba(0,0,0,.45)",
};

function kindLabel(m: Mission) {
  if (m.category === "CHARTER") return charterKind(Number(m.passengers ?? 0)) === "VIP" ? "CHARTER · VIP" : "CHARTER · GROUP";
  if (m.category === "MEDEVAC") return m.is_local ? "MEDEVAC · MEDICAL" : "MEDEVAC";
  if (m.category === "AOG") return m.is_local ? "AOG · PARTS" : "AOG FREIGHT";
  return m.category;
}

function noteTitle(m: Mission) {
  if (m.local_title) return m.local_title;
  if (m.category === "CHARTER") return charterKind(Number(m.passengers ?? 0)) === "VIP" ? "VIP charter" : "Group charter";
  return m.category === "MEDEVAC" ? "MEDEVAC / Transplant" : "AOG / Industrial freight";
}

function load(m: Mission) {
  return m.category === "CHARTER" ? `${m.passengers} PAX` : `${Number(m.cargo_kg).toLocaleString()} kg`;
}

function near(fit: BoardFit | null) {
  if (!fit) return "Checking fleet…";
  switch (fit.kind) {
    case "NEAR": return fit.nm === 0 ? `${fit.registration} at origin` : `${fit.nm} NM from ${fit.registration}`;
    case "ELSEWHERE": return `${fit.registration ?? "Fitting aircraft"} at ${fit.icao}${fit.minNm !== null ? ` · >${fit.minNm} NM` : ""}`;
    case "NONE": return `No fitting aircraft (req. ${fit.requirement})`;
    case "NO_FLEET": return "No airline aircraft yet";
  }
}

/** Within NEAR_NM of a FITTING aircraft: amber; farther offers are greyed so "far" never reads as "near". */
function isNear(fit: BoardFit | null) {
  return fit?.kind === "NEAR" && fit.nm <= NEAR_NM;
}

/** Amber when close, red when nothing in the fleet can fly it, grey otherwise. */
function nearTone(fit: BoardFit | null) {
  return fit?.kind === "NONE" ? "text-[#b91c1c]" : isNear(fit) ? "text-[#6b3d00]" : "text-[#5f584b]";
}

function Rivet({ className }: { className: string }) {
  return <span aria-hidden="true" className={`absolute h-1.5 w-1.5 rounded-full bg-[#5f7a6d] shadow-[inset_-1px_-1px_0_#1b2a23] ${className}`} />;
}

/** Decorative Bonanza-style propeller blade hanging over the top-right corner. Never catches clicks, hidden on phones. */
function PropellerBlade() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 240 60"
      className="pointer-events-none absolute -top-14 right-2 z-20 hidden h-[64px] w-[256px] -rotate-[14deg] drop-shadow-[0_6px_6px_rgba(0,0,0,0.55)] md:block lg:-right-10"
    >
      <defs>
        <linearGradient id="cr50-blade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a524e" />
          <stop offset="0.45" stopColor="#23292a" />
          <stop offset="1" stopColor="#111514" />
        </linearGradient>
        <clipPath id="cr50-blade-clip">
          <path d="M40 27 C 80 14 150 10 214 15 C 230 16 238 22 236 29 C 234 36 224 39 208 39 C 150 41 82 41 40 35 Z" />
        </clipPath>
      </defs>
      <path d="M40 27 C 80 14 150 10 214 15 C 230 16 238 22 236 29 C 234 36 224 39 208 39 C 150 41 82 41 40 35 Z" fill="url(#cr50-blade)" />
      <g clipPath="url(#cr50-blade-clip)">
        <rect x="214" y="0" width="30" height="60" fill="#e8b923" />
        <rect x="206" y="0" width="8" height="60" fill="#e9e4d4" />
        <path d="M44 25 C 90 15 150 13 212 17" stroke="#7d8883" strokeWidth="1.2" fill="none" opacity="0.7" />
      </g>
      <rect x="22" y="24" width="22" height="14" rx="3" fill="#2b3532" stroke="#0d1211" />
      <circle cx="22" cy="31" r="17" fill="#33403b" stroke="#0d1211" strokeWidth="1.5" />
      <circle cx="22" cy="31" r="9" fill="#1c2421" />
      {[0, 72, 144, 216, 288].map((a) => (
        <circle key={a} cx={22 + 13 * Math.cos((a * Math.PI) / 180)} cy={31 + 13 * Math.sin((a * Math.PI) / 180)} r="1.6" fill="#8a9792" />
      ))}
    </svg>
  );
}

/**
 * CR-53 · one double industrial / airfield wall sconce in gunmetal steel with brass screws: round wall rosette, horizontal arm and two glass
 * cylinders in wire cages with a warm filament. A bent-sheet steel reflector shield covers the top half of each cylinder, so
 * the light leaves only downwards (soft cone onto the cork). Decorative: fixed aspect, no pointer events.
 */
function Sconce() {
  const half = (x: number) => (
    <g key={x}>
      {/* glass cylinder (lower half stays visible under the shield) */}
      <rect x={x} y="22" width="108" height="30" rx="15" fill="#d8e6e2" fillOpacity="0.16" stroke="#cfe0db" strokeOpacity="0.35" />
      <ellipse cx={x + 54} cy="43" rx="40" ry="6" fill="url(#cr53-fil)" />
      <path d={`M${x + 22} 44 q4 -9 8 0 t8 0 t8 0 t8 0 t8 0 t8 0`} fill="none" stroke="#ffd9a0" strokeWidth="1.1" opacity="0.9" />
      {/* wire cage: end rails, mid rail and three hoops */}
      <path d={`M${x + 4} 37 H ${x + 104}`} stroke="url(#cr53-wire)" strokeWidth="2.6" />
      {[x + 24, x + 54, x + 84].map((cx) => <ellipse key={cx} cx={cx} cy="37" rx="5" ry="17.5" fill="none" stroke="url(#cr53-wire)" strokeWidth="2.4" />)}
      <path d={`M${x} 37 q-1 -15 ${x < 100 ? 8 : 0} -15 M${x + 108} 37 q1 -15 ${x < 100 ? 0 : -8} -15`} fill="none" stroke="url(#cr53-wire)" strokeWidth="2" />
      <circle cx={x < 100 ? x - 3 : x + 111} cy="37" r="2.4" fill="#b9a26c" stroke="#0d1211" strokeWidth="0.6" />
      {/* top reflector shield: bent brass sheet from the top down to the horizontal axis, short lip at the front */}
      <path d={`M${x - 3} 37.5 V 28 Q ${x - 3} 13 ${x + 13} 13 H ${x + 95} Q ${x + 111} 13 ${x + 111} 28 V 37.5 Z`} fill="url(#cr53-shield)" stroke="#0d1211" strokeWidth="1" />
      <path d={`M${x + 8} 17 H ${x + 100}`} stroke="#c9d3cf" strokeWidth="1" opacity="0.5" />
      <path d={`M${x - 3} 37.5 H ${x + 111}`} stroke="#0d1211" strokeWidth="1.6" />
      <path d={`M${x - 3} 37.5 H ${x + 111}`} stroke="#7d8883" strokeWidth="0.7" opacity="0.8" />
    </g>
  );
  return (
    <svg aria-hidden="true" viewBox="0 0 300 74" className="block h-auto w-1/2 overflow-visible">
      <defs>
        <linearGradient id="cr53-shield" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#7d8883" />
          <stop offset="0.3" stopColor="#56615d" />
          <stop offset="0.75" stopColor="#33403b" />
          <stop offset="1" stopColor="#171c1b" />
        </linearGradient>
        <linearGradient id="cr53-wire" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#8a9792" />
          <stop offset="1" stopColor="#363f3b" />
        </linearGradient>
        <radialGradient id="cr53-plate" cx="0.4" cy="0.35" r="0.8">
          <stop offset="0" stopColor="#8a9792" />
          <stop offset="0.55" stopColor="#56615d" />
          <stop offset="1" stopColor="#1c2321" />
        </radialGradient>
        <radialGradient id="cr53-fil" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#ffd9a0" stopOpacity="0.75" />
          <stop offset="1" stopColor="#ffc878" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="cr53-cone" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffd9a0" stopOpacity="0.07" />
          <stop offset="1" stopColor="#ffc878" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* soft downward cones from the open lower halves (the shields keep the light out of the upper half) */}
      <polygon points="12,52 120,52 150,170 -18,170" fill="url(#cr53-cone)" />
      <polygon points="180,52 288,52 318,170 150,170" fill="url(#cr53-cone)" />
      {half(12)}
      {half(180)}
      {/* horizontal arm and wall rosette */}
      <rect x="120" y="32" width="60" height="10" fill="url(#cr53-wire)" stroke="#0d1211" strokeWidth="0.9" />
      <rect x="126" y="28" width="6" height="18" rx="2" fill="#3a4541" stroke="#0d1211" strokeWidth="0.8" />
      <rect x="168" y="28" width="6" height="18" rx="2" fill="#3a4541" stroke="#0d1211" strokeWidth="0.8" />
      <circle cx="150" cy="37" r="27" fill="url(#cr53-plate)" stroke="#0d1211" strokeWidth="1.2" />
      <circle cx="150" cy="37" r="21" fill="none" stroke="#0d1211" strokeWidth="0.6" opacity="0.6" />
      <circle cx="150" cy="37" r="10" fill="#2b3532" stroke="#0d1211" strokeWidth="0.8" />
      <circle cx="150" cy="37" r="4.5" fill="#b9a26c" />
      <circle cx="150" cy="16" r="2.2" fill="#b9a26c" stroke="#0d1211" strokeWidth="0.5" />
      <circle cx="150" cy="58" r="2.2" fill="#b9a26c" stroke="#0d1211" strokeWidth="0.5" />
    </svg>
  );
}

/** Two double sconces side by side over the top frame, about 70 % of the board width, ending before the propeller. */
function PictureLight() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute bottom-full left-[4%] z-20 hidden w-[70%] translate-y-[16px] gap-0 drop-shadow-[0_5px_5px_rgba(0,0,0,0.5)] md:flex">
      <Sconce />
      <Sconce />
    </div>
  );
}

/** Barely-there warm wash from the picture light (opacity 0.06), painted under the notes so they stay crisp. */
const lampGlowStyle: CSSProperties = {
  background: "radial-gradient(ellipse 45% 85% at 41% 0%, #ffc878 0%, rgba(255,200,120,0.45) 45%, transparent 75%)",
  opacity: 0.06,
};

export function CommunityBoard() {
  const { data, isPending, isError } = useQuery(missionsQuery);
  // Both are cached by the Dashboard route (beforeLoad / loader); these observers read the cache, never poll.
  const { data: overview } = useQuery(fleetOverviewQuery);
  const { data: company } = useQuery(companyQuery);
  const fleetReady = !!overview && company !== undefined;
  const notes = useMemo(() => {
    const fleet = overview && company ? overview.fleet.filter((f) => f.company_id === company.id) : [];
    const bonus = Number(overview?.rules.all_cargo_capacity_bonus ?? 0.5);
    return communityBoardNotes(data?.missions ?? [], fleet, bonus, NOTES);
  }, [data, overview, company]);
  const rows = [notes.slice(0, 3), notes.slice(3, NOTES)].filter((r) => r.length > 0);
  const closeCount = fleetReady ? notes.filter((n) => isNear(n.fit)).length : 0;
  const fittingCount = fleetReady ? notes.filter((n) => n.fit.kind === "NEAR" || n.fit.kind === "ELSEWHERE").length : 0;
  const subtitle = isPending
    ? "Reading the board…"
    : isError
      ? "Board unavailable right now"
      : notes.length === 0
        ? "No open jobs on the board"
        : closeCount > 0
          ? `${closeCount} job${closeCount === 1 ? "" : "s"} near a fitting aircraft`
          : fleetReady && fittingCount === 0
            ? "No pinned job fits your fleet yet"
            : "Nothing close — nearest jobs anywhere";

  return (
    <section aria-labelledby="community-board-title" className="relative flex h-full min-h-[22rem] flex-col rounded-md border-[3px] border-[#22332b] px-3.5 pb-2.5 pt-3" style={corkStyle}>
      <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[3px]" style={lampGlowStyle} />
      <PictureLight />
      <PropellerBlade />
      <Rivet className="left-1 top-1" />
      <Rivet className="right-1 top-1" />
      <Rivet className="bottom-1 left-1" />
      <Rivet className="bottom-1 right-1" />
      <div className="mb-2.5 flex flex-wrap items-center gap-2.5">
        <h2 id="community-board-title" className="readout rounded-[3px] border border-[#3d5a4c] bg-[#13221b] px-2 py-1 text-[11px] font-semibold tracking-[0.08em] text-[#f0c060]">
          LOCAL DISPATCH · COMMUNITY BOARD
        </h2>
        <span className="text-xs text-[#f3e6cc]">{subtitle}</span>
        <Link to="/missions" className="ml-auto text-xs text-[#f3e6cc] underline-offset-2 hover:underline">All missions</Link>
      </div>

      {notes.length === 0 ? (
        <div className="m-auto max-w-xs -rotate-1 bg-[#fff7d6] px-3.5 py-3 text-[#2b2410] shadow-[0_4px_8px_rgba(0,0,0,0.4)]">
          <p className="text-base font-semibold">{isPending ? "Pinning today's jobs…" : "Board is quiet."}</p>
          {!isPending && <p className="mt-1 text-xs">New local jobs are pinned every few hours near airports where pilots have been flying.</p>}
        </div>
      ) : (
        <div className="flex flex-1 flex-col justify-evenly gap-3 overflow-hidden px-1 pb-2 pt-1">
          {rows.map((row, r) => (
            <div key={r} className={`flex gap-4 ${r === 1 ? "pl-[9%] pr-[2%]" : "pr-[9%]"}`}>
              {row.map(({ mission: m, fit: boardFit }) => {
                const pin = pinLayout(m.id);
                const fit = fleetReady ? boardFit : null;
                return (
                  <Popover key={m.id}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        aria-haspopup="dialog"
                        className="relative min-w-0 flex-1 basis-0 cursor-pointer px-3 pb-2.5 pt-4 text-left text-[#2b2410] shadow-[0_4px_8px_rgba(0,0,0,0.4)] transition-[rotate,box-shadow] hover:z-10 hover:!rotate-0 hover:shadow-[0_8px_16px_rgba(0,0,0,0.5)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none"
                        style={{ background: pin.paper, rotate: pin.rotate, translate: pin.translate }}
                      >
                        <span aria-hidden="true" className="absolute top-1 h-2.5 w-2.5 -translate-x-1/2 rounded-full shadow-[0_1px_2px_rgba(0,0,0,0.4)]" style={{ background: pin.pin, left: pin.pinLeft }} />
                        <span className="readout block truncate text-[10px] tracking-wide text-[#5c4a14]">{kindLabel(m)}</span>
                        <span className="mt-1 line-clamp-2 text-sm font-semibold leading-tight">{noteTitle(m)}</span>
                        <span className="readout mt-1.5 block truncate text-[11px]">{m.origin_icao} → {m.destination_icao}</span>
                        <span className={`mt-0.5 block truncate text-[11px] font-semibold ${nearTone(fit)}`}>{near(fit)}</span>
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="center" className="w-[min(340px,calc(100vw-2rem))] border-[#8a7440] bg-[#fff7d6] p-4 text-[#2b2410]">
                      <p className="readout text-[11px] text-[#5c4a14]">{kindLabel(m)} · deadline {Number(m.deadline_hours)} h after acceptance</p>
                      <p className="mt-1 text-lg font-semibold leading-tight">{noteTitle(m)}</p>
                      <p className="readout mt-1 text-xs">{m.origin_icao} → {m.destination_icao} · {Math.round(Number(m.distance_nm))} NM</p>
                      {m.local_story && <p className="mt-2 text-sm leading-snug">{m.local_story}</p>}
                      <p className="mt-2 text-xs text-[#5f584b]"><span className={`font-semibold ${nearTone(fit)}`}>{near(fit)}</span> · load {load(m)} · payout {formatCr(Number(m.payout))}</p>
                      <Link
                        to="/missions"
                        search={{ mission: m.id }}
                        className="mt-3 block rounded bg-[#13221b] px-3 py-2.5 text-center text-sm font-semibold text-[#f0c060] hover:bg-[#1b2e25]"
                      >
                        Open in Missions
                      </Link>
                    </PopoverContent>
                  </Popover>
                );
              })}
              {row.length < 3 && Array.from({ length: 3 - row.length }, (_, k) => <span key={`gap-${k}`} aria-hidden="true" className="flex-1 basis-0" />)}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
