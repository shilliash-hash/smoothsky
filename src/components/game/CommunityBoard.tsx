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
 * CR-53 · old dispatch-office picture light over the top frame: a long brushed dark-brass hood on two C-shaped arms that
 * clip onto the frame. Pure decoration (pointer-events none, hidden below md), same metal as the MRO telescopic arm.
 */
function PictureLight() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 300 62"
      className="pointer-events-none absolute -top-[46px] left-[34%] z-20 hidden h-[62px] w-[300px] -translate-x-1/2 drop-shadow-[0_5px_5px_rgba(0,0,0,0.5)] md:block"
    >
      <defs>
        <linearGradient id="cr53-brass" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#c2a971" />
          <stop offset="0.3" stopColor="#7a6a49" />
          <stop offset="0.65" stopColor="#3f3729" />
          <stop offset="1" stopColor="#1c1813" />
        </linearGradient>
        <linearGradient id="cr53-arm" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8f7c55" />
          <stop offset="0.5" stopColor="#4a4030" />
          <stop offset="1" stopColor="#221d15" />
        </linearGradient>
        <linearGradient id="cr53-slot" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffe2b0" stopOpacity="0.55" />
          <stop offset="1" stopColor="#ffc878" stopOpacity="0" />
        </linearGradient>
        <pattern id="cr53-brush" width="7" height="2" patternUnits="userSpaceOnUse">
          <rect width="5" height="0.6" fill="#ffffff" opacity="0.07" />
        </pattern>
      </defs>
      {/* two C-shaped arms: clip on the top frame, curve back and up, then forward into the hood */}
      {[74, 226].map((x) => (
        <g key={x}>
          <path d={`M${x} 52 C ${x - 26} 50 ${x - 26} 22 ${x} 20`} fill="none" stroke="#14110c" strokeWidth="6.5" strokeLinecap="round" />
          <path d={`M${x} 52 C ${x - 26} 50 ${x - 26} 22 ${x} 20`} fill="none" stroke="url(#cr53-arm)" strokeWidth="4.5" strokeLinecap="round" />
          <rect x={x - 9} y="49" width="18" height="9" rx="2" fill="#3f3729" stroke="#14110c" strokeWidth="0.9" />
          <circle cx={x} cy="53.5" r="1.8" fill="#b39b68" />
        </g>
      ))}
      {/* hood: long half-cylinder shade with a slightly lower front lip */}
      <path d="M14 13 Q 14 4 26 4 L 274 4 Q 286 4 286 13 L 283 27 Q 282 31 274 31 L 26 31 Q 18 31 17 27 Z" fill="url(#cr53-brass)" stroke="#14110c" strokeWidth="1.1" />
      <path d="M14 13 Q 14 4 26 4 L 274 4 Q 286 4 286 13 L 283 27 Q 282 31 274 31 L 26 31 Q 18 31 17 27 Z" fill="url(#cr53-brush)" />
      <path d="M26 8 L 274 8" stroke="#f1e2b8" strokeWidth="0.9" opacity="0.5" />
      <path d="M20 22 L 280 22" stroke="#14110c" strokeWidth="0.6" opacity="0.6" />
      <rect x="8" y="7" width="9" height="22" rx="3" fill="#2c261b" stroke="#14110c" strokeWidth="0.9" />
      <rect x="283" y="7" width="9" height="22" rx="3" fill="#2c261b" stroke="#14110c" strokeWidth="0.9" />
      {/* faint warm slot under the shade */}
      <rect x="24" y="30" width="252" height="6" fill="url(#cr53-slot)" />
    </svg>
  );
}

/** Barely-there warm wash from the picture light (opacity 0.06), painted under the notes so they stay crisp. */
const lampGlowStyle: CSSProperties = {
  background: "radial-gradient(ellipse 55% 85% at 34% 0%, #ffc878 0%, rgba(255,200,120,0.45) 45%, transparent 75%)",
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
