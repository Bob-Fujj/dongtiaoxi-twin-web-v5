import { hyeto } from "./scenarios";
import { hav } from "./geo";
import type { Scenario } from "./types";

export const QPF_SCENARIO: Scenario = {
  id: "QPF", name: "未来72h分区面雨量预报", kind: "design", year: "2026",
  hours: 72, peakAt: 0.45, dispatch: "current",
  totals: { QS: 68, STZ: 55, SL: 60, PL: 45 },
  desc: "未来72小时东苕溪分区面雨量与暴雨中心预报演进场。", facts: [],
};
export const QPF_TOTAL = (Object.values(QPF_SCENARIO.totals) as number[]).reduce((a, b) => a + b, 0) / 4;
export const QPF_PEAK_H = Math.round(QPF_SCENARIO.peakAt * 72);
export const QPF_SUBS = ["QS", "STZ", "SL", "PL"] as const;
export const QPF_NAMES = ["南苕溪·青山", "中苕溪·水涛庄", "北苕溪·四岭", "平原区间"];
export const qpfBars = (sb: (typeof QPF_SUBS)[number]) => hyeto(QPF_SCENARIO, sb);

export function centerAt(h: number) {
  const t = h / 72;
  const lon = 119.62 + t * 0.42 + 0.05 * Math.sin(t * 5);
  const lat = 30.22 + t * 0.34 + 0.03 * Math.sin(t * 3.4);
  const i = 4 + 16 * Math.exp(-Math.pow((h - QPF_PEAK_H) / 14, 2)) + 6 * Math.exp(-Math.pow((h - 52) / 9, 2));
  return { lon, lat, i };
}

export interface Typhoon {
  name: string;
  landfall: string;
  landfallPt: [number, number];
  pts: [number, number, string, number][];
  rain: number;
}
export const TYPHOONS: Record<string, Typhoon> = {
  lekima: {
    name: "2019 利奇马（超强台风）",
    landfall: "温岭登陆",
    landfallPt: [121.38, 28.36],
    rain: 236,
    pts: [
      [125.1, 25.4, "08-08 20", 16],
      [123.9, 26.4, "08-09 02", 17],
      [122.8, 27.3, "08-09 10", 17],
      [121.9, 28.0, "08-09 20", 16],
      [121.38, 28.36, "08-10 01:45", 16],
      [120.85, 29.15, "08-10 08", 13],
      [120.32, 29.92, "08-10 20", 11],
      [119.95, 30.58, "08-11 08", 9],
      [119.62, 31.35, "08-11 20", 8],
    ],
  },
  infa: {
    name: "2021 烟花（台风·慢速）",
    landfall: "舟山/平湖二次登陆",
    landfallPt: [121.18, 30.65],
    rain: 286,
    pts: [
      [125.4, 26.8, "07-23 08", 14],
      [124.2, 27.8, "07-24 00", 14],
      [123.1, 28.9, "07-24 14", 13],
      [122.4, 29.7, "07-25 06", 13],
      [122.1, 30.0, "07-25 12:30", 13],
      [121.4, 30.45, "07-26 04", 12],
      [121.18, 30.65, "07-26 09:50", 12],
      [120.75, 30.88, "07-27 08", 10],
      [120.32, 31.18, "07-28 08", 8],
    ],
  },
  baihaitun: {
    name: "2026 白海豚（强台风）",
    landfall: "浙中沿海登陆",
    landfallPt: [121.65, 29.45],
    rain: 206.7,
    pts: [
      [125.6, 26.1, "08-06 08", 13],
      [124.5, 27.1, "08-07 08", 14],
      [123.3, 28.1, "08-08 08", 15],
      [122.3, 28.9, "08-09 08", 15],
      [121.65, 29.45, "08-10 02", 14],
      [121.15, 30.05, "08-10 14", 13],
      [120.65, 30.55, "08-11 08", 11],
      [120.22, 30.92, "08-12 08", 9],
      [119.88, 31.38, "08-13 08", 8],
    ],
  },
};

export function typhoonAt(ty: Typhoon, fh: number) {
  const n = ty.pts.length;
  const f = Math.max(0, Math.min(1, fh / 72)) * (n - 1);
  const idx = Math.min(n - 2, Math.floor(f));
  const frac = f - idx;
  const a = ty.pts[idx], b = ty.pts[idx + 1];
  const lon = a[0] + (b[0] - a[0]) * frac;
  const lat = a[1] + (b[1] - a[1]) * frac;
  const wind = a[3] + (b[3] - a[3]) * frac;
  const distKm = hav([lon, lat], [119.9661, 30.3980]);
  return { lon, lat, wind, fracIdx: f, idx, distKm };
}

export function tyGrade(w: number): string {
  return w >= 16 ? "超强台风" : w >= 14 ? "强台风" : w >= 12 ? "台风" : w >= 10 ? "强热带风暴" : "热带风暴";
}
