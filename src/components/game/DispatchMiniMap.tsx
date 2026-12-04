import { useEffect, useRef } from "react";
import L from "leaflet";
import { routeArc } from "@/lib/dispatch-engine";
import { formatCr } from "@/lib/rules";
import { FREIGHT_CATEGORIES, industryMatch, industryProfile, type FreightCategory } from "@/lib/freight-matrix";

export type MiniMapPin = {
  icao: string;
  name: string | null;
  lat: number;
  lon: number;
  size?: number;
  distance_nm: number;
  estimated_margin: number | null;
  is_fbo: boolean;
  freight_branch?: string | undefined;
  industry_match?: boolean;
};

const cssVar = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/** Lightweight dispatch map: origin, clickable destination pins and a great-circle arc to the selected one. */
export default function DispatchMiniMap({ origin, pins, top, selected, onSelect }: {
  origin: { icao: string; lat: number; lon: number; size?: number };
  pins: MiniMapPin[];
  top: Set<string>;
  selected: string;
  onSelect: (icao: string) => void;
}) {
  const div = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const pick = useRef(onSelect);
  pick.current = onSelect;
  useEffect(() => {
    if (!div.current) return;
    const m = L.map(div.current, { attributionControl: true, zoomControl: true, worldCopyJump: true });
        const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap contributors", maxZoom: 18 }).addTo(m);
    tiles.getContainer()?.style.setProperty("filter", "invert(1) hue-rotate(160deg) brightness(0.75)");
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(div.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; };
  }, []);
  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    const primary = cssVar("--primary"), accent = cssVar("--accent"), amber = cssVar("--amber") || accent, muted = cssVar("--muted-foreground"), fg = cssVar("--foreground");
    const dest = pins.find(p => p.icao === selected);
    if (dest) L.geoJSON(routeArc({ lat: origin.lat, lon: origin.lon }, { lat: dest.lat, lon: dest.lon }), { style: { color: primary, weight: 3, opacity: 0.9 } }).addTo(g);
    const op = industryProfile({ ...origin, size: origin.size ?? 3 });
    for (const p of pins) {
      if (p.icao === origin.icao) continue;
      const isSel = p.icao === selected, isTop = top.has(p.icao);
      const hasCr33 = p.freight_branch !== undefined;
      const dp = industryProfile({ ...p, size: p.size ?? 3 });
      const legacyMatch = industryMatch(op, dp);
      const isMatch = hasCr33 ? Boolean(p.industry_match) : legacyMatch.length > 0;
      const cr33Cat = p.freight_branch && p.freight_branch in FREIGHT_CATEGORIES ? FREIGHT_CATEGORIES[p.freight_branch as FreightCategory] : null;
      const color = isSel ? fg : isTop ? amber : isMatch ? primary : p.is_fbo ? primary : muted;
      const est = p.estimated_margin === null ? "" : ` · Est. ${p.estimated_margin >= 0 ? "+" : ""}${formatCr(p.estimated_margin)}`;
      const ind = hasCr33
        ? (cr33Cat ? `<br/>Cargo: ${esc(cr33Cat.short)}${isMatch ? " · ▣ INDUSTRY MATCH" : ""}` : "")
        : `<br/>Demands: ${dp.imports.map(c => FREIGHT_CATEGORIES[c].short).join(", ")}${isMatch ? " · ▣ INDUSTRY MATCH" : ""}`;
      const tooltip = `<b>${esc(p.icao)}</b> ${esc(p.name ?? "")}<br/>${Math.round(p.distance_nm)} NM${esc(est)}${isTop ? " · ◆ PAX TOP ROUTE" : ""}${p.is_fbo ? " · FBO" : ""}${ind}`;
      const glyph = `${isTop ? "◆" : ""}${isMatch ? "▣" : ""}`;
      const marker = glyph
        ? L.marker([p.lat, p.lon], { icon: L.divIcon({ className: "dispatch-route-signal", html: `<span style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;color:${color};font-size:${isSel ? 17 : 14}px;font-weight:700;line-height:1">${glyph}</span>`, iconSize: [glyph.length > 1 ? 30 : 20, 20], iconAnchor: [glyph.length > 1 ? 15 : 10, 10] }) })
        : L.circleMarker([p.lat, p.lon], { radius: isSel ? 7 : 4, color, fillColor: color, fillOpacity: 0.8, weight: isSel ? 3 : 1 });
      marker.bindTooltip(tooltip).on("click", () => pick.current(p.icao)).addTo(g);
    }
    L.circleMarker([origin.lat, origin.lon], { radius: 7, color: fg, fillColor: primary, fillOpacity: 1, weight: 2 }).bindTooltip(`<b>${esc(origin.icao)}</b> · Origin`).addTo(g);
    const pts: [number, number][] = dest ? [[origin.lat, origin.lon], [dest.lat, dest.lon]] : [[origin.lat, origin.lon], ...pins.map(p => [p.lat, p.lon] as [number, number])];
    if (pts.length > 1) m.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 9 });
    else m.setView([origin.lat, origin.lon], 7);
  }, [origin, pins, top, selected]);
  return <div ref={div} aria-label="Destination map" className="h-[300px] w-full border border-border" />;
}
