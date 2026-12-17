/**
 * 底图要素注册表 —— 图层 / 符号 / 图例 / 维护开关的单一配置来源。
 * 维护雨量站、断面、水库等要素时：改 public/data/stations.json（属性 key/type/warn/guar），
 * 或在本文件调整符号与默认可见性；无需改 MapCanvas 逻辑。
 */
export interface SymbolDef {
  id: string;
  label: string;
  kind: "circle" | "square" | "diamond" | "triangle" | "line" | "dash" | "area";
  color: string;
  stroke?: string;
  size: number;
  group: "station" | "eng" | "geo";
  defaultOn: boolean;
  labelLayer?: boolean;
}
export const SYMBOLS: SymbolDef[] = [
  { id: "rain", label: "关键雨量站", kind: "circle", color: "#3ae0ff", stroke: "#04121d", size: 5, group: "station", defaultOn: true },
  { id: "rain-all", label: "全部雨量站", kind: "circle", color: "#1b7f96", stroke: "#04121d", size: 3, group: "station", defaultOn: false },
  { id: "reservoir", label: "水库", kind: "square", color: "#ffb454", stroke: "#eaf6f9", size: 7, group: "eng", defaultOn: true, labelLayer: true },
  { id: "hydro", label: "水文测站", kind: "diamond", color: "#ff4d5e", stroke: "#eaf6f9", size: 8, group: "eng", defaultOn: true, labelLayer: true },
  { id: "gate", label: "闸门", kind: "triangle", color: "#4aa3ff", stroke: "#eaf6f9", size: 8, group: "eng", defaultOn: true, labelLayer: true },
  { id: "mainstem", label: "骨干河道", kind: "line", color: "#7ff0ff", size: 3, group: "geo", defaultOn: true },
  { id: "surface", label: "河道水域", kind: "area", color: "#10607c", size: 6, group: "geo", defaultOn: true },
  { id: "basin", label: "流域边界", kind: "line", color: "#3ae0ff", size: 2, group: "geo", defaultOn: true },
  { id: "surrounding", label: "周边底图", kind: "area", color: "#0b3a4f", size: 6, group: "geo", defaultOn: true },
  { id: "county", label: "区县界", kind: "dash", color: "#16455a", size: 4, group: "geo", defaultOn: true, labelLayer: true },
  { id: "rain-cloud", label: "气象云图", kind: "area", color: "#3ae0ff", size: 6, group: "geo", defaultOn: true },
  { id: "inundation", label: "淹没演进", kind: "area", color: "#2563eb", size: 6, group: "geo", defaultOn: true },
];
export const TYPE_SYMBOL: Record<string, string> = {
  rain: "rain", reservoir: "reservoir", hydro: "hydro", gate: "gate",
};
export interface MapPrefs {
  hidden: Record<string, boolean>;
  showAllRain: boolean;
}
const LS_KEY = "dtx-map-prefs";
export function loadPrefs(): MapPrefs {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return { hidden: {}, showAllRain: false, ...JSON.parse(raw) };
  } catch { /* 首次运行 */ }
  return { hidden: {}, showAllRain: false };
}
export function savePrefs(p: MapPrefs) {
  localStorage.setItem(LS_KEY, JSON.stringify(p));
}
export const RAIN_BINS = [
  { min: 0.5, max: 2, color: "#4aa3ff", label: "0.5–2" },
  { min: 2, max: 5, color: "#3ae0ff", label: "2–5" },
  { min: 5, max: 10, color: "#46e08c", label: "5–10" },
  { min: 10, max: 15, color: "#ffd166", label: "10–15" },
  { min: 15, max: 20, color: "#ffb454", label: "15–20" },
  { min: 20, max: 30, color: "#ff4d5e", label: "20–30" },
  { min: 30, max: 999, color: "#d97bff", label: ">30" },
];

export const DEPTH_BINS = [
  { min: 0.05, max: 0.3, color: "#38bdf8", label: "0.05–0.3m", desc: "浅积水" },
  { min: 0.3, max: 0.8, color: "#0ea5e9", label: "0.3–0.8m", desc: "轻度淹没" },
  { min: 0.8, max: 1.5, color: "#2563eb", label: "0.8–1.5m", desc: "中度淹没" },
  { min: 1.5, max: 2.5, color: "#6366f1", label: "1.5–2.5m", desc: "深度淹没" },
  { min: 2.5, max: 99, color: "#c026d3", label: ">2.5m", desc: "极深淹没" },
];
