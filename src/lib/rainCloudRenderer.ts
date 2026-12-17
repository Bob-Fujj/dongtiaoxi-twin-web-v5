/**
 * 东苕溪 H × 5508 (81×68, 0.01°) 格点降雨云图共享双线性渲染器（待办 #5）
 *
 * 供「气象预报专页 (MetMapModule.vue)」与「驾驶舱主底图 (MapCanvas.vue)」共用同一套同源雨格渲染逻辑，
 * 支持与各自 PlaybackBar 时间轴平滑插值联动，并预留外部雷达回波栅格（imageUrl + bbox）直替能力。
 */
import type { Map as MLMap } from "maplibre-gl";
import { mulberry } from "./geo";
import { RAIN_BINS } from "./mapRegistry";

export const RAIN_GRID_ROWS = 81;
export const RAIN_GRID_COLS = 68;
// dongtiaoxi_001deg_v1 精确地理边界：[west, south, east, north]
export const RAIN_GRID_BOUNDS: [number, number, number, number] = [119.46, 30.09, 120.14, 30.90];

export interface RainHourCenterStat {
  lon: number;
  lat: number;
  maxMm: number;
  meanMm: number;
}

const BIN_RGBA = RAIN_BINS.map((b) => {
  const n = parseInt(b.color.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
});

// 柔和云团自然纹理微扰（保持各格点真实雨强量级不变，消除 0.01° 方格锯齿感）
const rnd = mulberry(17);
const NG = 28;
const noise = Array.from({ length: NG * NG }, () => rnd());

function nval(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const g = (a: number, b: number) => noise[(((b % NG) + NG) % NG) * NG + (((a % NG) + NG) % NG)];
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  return (
    g(xi, yi) * (1 - sx) * (1 - sy) +
    g(xi + 1, yi) * sx * (1 - sy) +
    g(xi, yi + 1) * (1 - sx) * sy +
    g(xi + 1, yi + 1) * sx * sy
  );
}

export function sampleRainGridBilinear(
  rowA: number[],
  rowB: number[],
  fracH: number,
  gr: number,
  gc: number,
): number {
  const r0 = Math.max(0, Math.min(RAIN_GRID_ROWS - 1, Math.floor(gr)));
  const r1 = Math.max(0, Math.min(RAIN_GRID_ROWS - 1, r0 + 1));
  const c0 = Math.max(0, Math.min(RAIN_GRID_COLS - 1, Math.floor(gc)));
  const c1 = Math.max(0, Math.min(RAIN_GRID_COLS - 1, c0 + 1));
  const fr = gr - r0;
  const fc = gc - c0;

  const at = (arr: number[], r: number, c: number) => arr[r * RAIN_GRID_COLS + c] ?? 0;
  const interp2d = (arr: number[]) => {
    const v00 = at(arr, r0, c0);
    const v01 = at(arr, r0, c1);
    const v10 = at(arr, r1, c0);
    const v11 = at(arr, r1, c1);
    return (v00 * (1 - fc) + v01 * fc) * (1 - fr) + (v10 * (1 - fc) + v11 * fc) * fr;
  };

  if (fracH <= 0.001 || rowA === rowB) return interp2d(rowA);
  return interp2d(rowA) * (1 - fracH) + interp2d(rowB) * fracH;
}

export function computeHourlyRainCenters(
  grid: number[][],
  maskIndices: number[],
): { stats: RainHourCenterStat[]; peakHour: number } {
  const stats: RainHourCenterStat[] = [];
  let globalPeakH = 0;
  let globalPeakVal = -1;
  const useMask = maskIndices.length > 0;

  for (let h = 0; h < grid.length; h++) {
    const row = grid[h];
    let sumMm = 0;
    let maxMm = 0;
    let wLon = 0;
    let wLat = 0;
    let wTotal = 0;
    const count = useMask ? maskIndices.length : row.length;

    for (let k = 0; k < count; k++) {
      const idx = useMask ? maskIndices[k] : k;
      const v = row[idx] ?? 0;
      sumMm += v;
      if (v > maxMm) maxMm = v;
      if (v > 0.05) {
        const r = Math.floor(idx / RAIN_GRID_COLS);
        const c = idx % RAIN_GRID_COLS;
        const lat = 30.895 - r * 0.01;
        const lon = 119.465 + c * 0.01;
        const w = v * v;
        wLon += lon * w;
        wLat += lat * w;
        wTotal += w;
      }
    }

    const meanMm = count > 0 ? sumMm / count : 0;
    if (meanMm > globalPeakVal) {
      globalPeakVal = meanMm;
      globalPeakH = h;
    }

    stats.push({
      lon: wTotal > 0 ? wLon / wTotal : 119.84,
      lat: wTotal > 0 ? wLat / wTotal : 30.38,
      maxMm,
      meanMm,
    });
  }
  return { stats, peakHour: globalPeakH };
}

export function interpolateRainHourStat(stats: RainHourCenterStat[], hour: number): RainHourCenterStat {
  if (!stats.length) return { lon: 119.86, lat: 30.38, maxMm: 0, meanMm: 0 };
  const hIdx = Math.max(0, Math.min(stats.length - 1, Math.floor(hour)));
  const hNext = Math.min(stats.length - 1, hIdx + 1);
  const frac = Math.max(0, Math.min(1, hour - hIdx));
  const a = stats[hIdx];
  const b = stats[hNext];
  return {
    lon: a.lon + (b.lon - a.lon) * frac,
    lat: a.lat + (b.lat - a.lat) * frac,
    maxMm: a.maxMm + (b.maxMm - a.maxMm) * frac,
    meanMm: a.meanMm + (b.meanMm - a.meanMm) * frac,
  };
}

export interface RainCloudOffscreenCache {
  canvas: HTMLCanvasElement;
  imgData: ImageData | null;
  lastSlot: number;
  lastVersion: number;
}

export function createRainCloudCache(): RainCloudOffscreenCache {
  return {
    canvas: document.createElement("canvas"),
    imgData: null,
    lastSlot: -1,
    lastVersion: -1,
  };
}

export function drawRainCloudLayer(opts: {
  ctx: CanvasRenderingContext2D;
  map: MLMap;
  basinRing: [number, number][];
  grid: number[][];
  gridVersion: number;
  hour: number;
  cache: RainCloudOffscreenCache;
  opacity?: number;
}): void {
  const { ctx, map, basinRing, grid, gridVersion, hour, cache, opacity = 0.56 } = opts;
  if (!grid.length || !basinRing.length) return;

  const ow = RAIN_GRID_COLS * 3; // 204
  const oh = RAIN_GRID_ROWS * 3; // 243
  const t = Math.max(0, hour);
  const slot = Math.round(t * 2); // 半小时粒度缓存复用

  if (
    cache.canvas.width !== ow ||
    cache.canvas.height !== oh ||
    slot !== cache.lastSlot ||
    gridVersion !== cache.lastVersion
  ) {
    if (cache.canvas.width !== ow || cache.canvas.height !== oh) {
      cache.canvas.width = ow;
      cache.canvas.height = oh;
      cache.imgData = null;
    }
    const octx = cache.canvas.getContext("2d")!;
    if (!cache.imgData) cache.imgData = octx.createImageData(ow, oh);
    const data = cache.imgData.data;
    data.fill(0);

    const h0 = Math.max(0, Math.min(grid.length - 1, Math.floor(t)));
    const h1 = Math.max(0, Math.min(grid.length - 1, h0 + 1));
    const fracH = Math.max(0, Math.min(1, t - h0));
    const rowA = grid[h0];
    const rowB = grid[h1];

    for (let iy = 0; iy < oh; iy++) {
      const gr = (iy / (oh - 1)) * (RAIN_GRID_ROWS - 1);
      for (let ix = 0; ix < ow; ix++) {
        const gc = (ix / (ow - 1)) * (RAIN_GRID_COLS - 1);
        const rawMm = sampleRainGridBilinear(rowA, rowB, fracH, gr, gc);
        if (rawMm < 0.03) continue;

        const tex = 0.88 + 0.24 * nval(ix * 0.14 - t * 0.08, iy * 0.14 - t * 0.05);
        const r = rawMm * tex;
        const pIdx = (iy * ow + ix) * 4;

        if (r < 0.5) {
          // 0.03~0.5 mm/h 零星微雨（如 FC-NORMAL-24H 实况外延）显示柔和薄雾云层
          data[pIdx] = 58;
          data[pIdx + 1] = 210;
          data[pIdx + 2] = 245;
          data[pIdx + 3] = Math.min(82, Math.max(18, Math.round(r * 165)));
          continue;
        }

        let bi = RAIN_BINS.length - 1;
        for (let k = 0; k < RAIN_BINS.length; k++) {
          if (r >= RAIN_BINS[k].min && r < RAIN_BINS[k].max) {
            bi = k;
            break;
          }
        }
        const rgb = BIN_RGBA[bi];
        data[pIdx] = rgb[0];
        data[pIdx + 1] = rgb[1];
        data[pIdx + 2] = rgb[2];
        data[pIdx + 3] = Math.min(242, 162 + bi * 14);
      }
    }
    octx.putImageData(cache.imgData, 0, 0);
    cache.lastSlot = slot;
    cache.lastVersion = gridVersion;
  }

  const ringPath = new Path2D();
  basinRing.forEach((p, i) => {
    const s = map.project(p as any);
    if (i === 0) ringPath.moveTo(s.x, s.y);
    else ringPath.lineTo(s.x, s.y);
  });
  ringPath.closePath();

  const pTL = map.project([RAIN_GRID_BOUNDS[0], RAIN_GRID_BOUNDS[3]] as any);
  const pBR = map.project([RAIN_GRID_BOUNDS[2], RAIN_GRID_BOUNDS[1]] as any);
  ctx.save();
  ctx.clip(ringPath);
  ctx.imageSmoothingEnabled = true;
  ctx.globalAlpha = opacity;
  ctx.drawImage(cache.canvas, 0, 0, ow, oh, pTL.x, pTL.y, pBR.x - pTL.x, pBR.y - pTL.y);
  ctx.restore();
}
