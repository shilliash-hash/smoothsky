// Radar layers: the map opens CLEAN (no airport tiles, no airport dots, no live flights); the pilot switches on what they
// want and the choice is remembered in this browser. With tiles and dots both off the grid cells are not even requested.
export type RadarLayerKeys = "tiles" | "dots" | "flights" | "zones" | "fbo" | "ops" | "boom" | "hub";
export type RadarLayerState = Record<RadarLayerKeys, boolean>;

export const RADAR_LAYERS_KEY = "smoothsky.radar.layers.v1";
export const RADAR_LAYER_DEFAULTS: RadarLayerState = {
  tiles: false,
  dots: false,
  flights: false,
  zones: true,
  fbo: true,
  ops: true,
  boom: true,
  hub: true,
};

export function loadRadarLayers(storage: Pick<Storage, "getItem"> | undefined): RadarLayerState {
  try {
    const raw = storage?.getItem(RADAR_LAYERS_KEY);
    if (!raw) return { ...RADAR_LAYER_DEFAULTS };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const next = { ...RADAR_LAYER_DEFAULTS };
    for (const k of Object.keys(next) as RadarLayerKeys[]) if (typeof parsed[k] === "boolean") next[k] = parsed[k] as boolean;
    return next;
  } catch {
    return { ...RADAR_LAYER_DEFAULTS };
  }
}

export function saveRadarLayers(storage: Pick<Storage, "setItem"> | undefined, layers: RadarLayerState) {
  try {
    storage?.setItem(RADAR_LAYERS_KEY, JSON.stringify(layers));
  } catch {
    /* private mode / quota: the choice just is not remembered */
  }
}

/** Grid cells (airport rows) are only needed when tiles or dots are shown. */
export const radarNeedsCells = (l: Pick<RadarLayerState, "tiles" | "dots">) => l.tiles || l.dots;
