/**
 * 域 3 适配器：未来气象预报流（支持官方 5508 网格包、默认实时常态外延、以及前后端同构 IDW 格点插值）
 */
import type {
  CustomForecastInput,
  ForecastCatalog,
  ForecastFeedPackage,
  SubbasinHourlySeries,
  SubbasinKey,
} from "../schemas/v4";
import { fetchV4WithFallback, getV4TransportMode, postV4Api } from "./client";
import { loadRainGridMeta } from "./stationAdapter";

const SUBBASINS: SubbasinKey[] = ["QS", "STZ", "SL", "PL"];
const SUBBASIN_CENTERS: Record<SubbasinKey, [number, number]> = {
  QS: [119.70, 30.22],
  STZ: [119.68, 30.35],
  SL: [119.74, 30.44],
  PL: [120.02, 30.52],
};

let catalogCache: Promise<ForecastCatalog> | null = null;
const packageCache = new Map<string, Promise<ForecastFeedPackage>>();
let idwWeightsCache: Float32Array[] | null = null;

function getCellIdwWeights(): Float32Array[] {
  if (idwWeightsCache) return idwWeightsCache;
  const rows = 81;
  const cols = 68;
  const maps = SUBBASINS.map(() => new Float32Array(rows * cols));
  for (let r = 0; r < rows; r++) {
    const lat = 30.895 - r * 0.01;
    for (let c = 0; c < cols; c++) {
      const lon = 119.465 + c * 0.01;
      const idx = r * cols + c;
      let sum = 0;
      const ws = SUBBASINS.map((sb) => {
        const [cx, cy] = SUBBASIN_CENTERS[sb];
        const d2 = (lon - cx) ** 2 + (lat - cy) ** 2 + 0.0025;
        const w = 1 / d2;
        sum += w;
        return w;
      });
      for (let i = 0; i < 4; i++) {
        maps[i][idx] = ws[i] / (sum || 1);
      }
    }
  }
  idwWeightsCache = maps;
  return maps;
}

/** 在前端即时将四分区逐时雨量展开为标准 H × 5508 格点降雨矩阵（与后端算法严格一致） */
export function expandSubbasinHourlyToGrid5508(subbasinHourly: SubbasinHourlySeries): number[][] {
  const hours = subbasinHourly.QS.length;
  const maps = getCellIdwWeights();
  const grid: number[][] = [];
  for (let h = 0; h < hours; h++) {
    const q0 = subbasinHourly.QS[h] ?? 0;
    const q1 = subbasinHourly.STZ[h] ?? 0;
    const q2 = subbasinHourly.SL[h] ?? 0;
    const q3 = subbasinHourly.PL[h] ?? 0;
    if (Math.max(q0, q1, q2, q3) <= 0.0001) {
      grid.push(new Array<number>(5508).fill(0));
      continue;
    }
    const row = new Array<number>(5508);
    for (let idx = 0; idx < 5508; idx++) {
      const val =
        maps[0][idx] * q0 +
        maps[1][idx] * q1 +
        maps[2][idx] * q2 +
        maps[3][idx] * q3;
      row[idx] = Math.round(val * 1000) / 1000;
    }
    grid.push(row);
  }
  return grid;
}

function buildHyetograph(
  hours: number,
  total: number,
  peakAt: number,
  isPlain: boolean,
  doublePeak: boolean,
): number[] {
  if (total <= 0) return new Array<number>(hours).fill(0);
  const tp = Math.max(1, peakAt * hours);
  const a = isPlain ? 2.6 : 2.1;
  const ws: number[] = [];
  let sum = 0;
  for (let h = 0; h < hours; h++) {
    const x = (h + 0.5) / tp;
    let v = Math.pow(x, a) * Math.exp(a * (1 - x));
    if (doublePeak) {
      const x2 = (h + 0.5) / (tp * 0.45);
      v += 0.55 * Math.pow(x2, 2.2) * Math.exp(2.2 * (1 - x2));
    }
    ws.push(v);
    sum += v;
  }
  return ws.map((v) => Math.round(((v / (sum || 1)) * total) * 1000) / 1000);
}

export async function loadForecastCatalog(force = false): Promise<ForecastCatalog> {
  if (!catalogCache || force) {
    catalogCache = fetchV4WithFallback<ForecastCatalog>(
      "api/v4/forecasts",
      "forecasts/index.json",
    ).then(({ data }) => data);
  }
  return catalogCache;
}

export async function loadForecastPackage(
  forecastId: string,
  options?: { includeGrid?: boolean },
): Promise<ForecastFeedPackage> {
  const includeGrid = options?.includeGrid ?? false;
  const cacheKey = `${forecastId}::grid=${includeGrid ? 1 : 0}`;
  if (!packageCache.has(cacheKey)) {
    packageCache.set(
      cacheKey,
      fetchV4WithFallback<ForecastFeedPackage>(
        `api/v4/forecasts/${encodeURIComponent(forecastId)}?include_grid=${includeGrid}`,
        `forecasts/${forecastId}.json`,
      ).then(({ data }) => {
        if (includeGrid && !data.gridRainfall && data.subbasinHourly) {
          return {
            ...data,
            gridRainfall: expandSubbasinHourlyToGrid5508(data.subbasinHourly),
          };
        }
        if (!includeGrid && data.gridRainfall) {
          const { gridRainfall: _, ...rest } = data;
          return rest;
        }
        return data;
      }),
    );
  }
  return packageCache.get(cacheKey)!;
}

/**
 * 构造自定义暴雨预报流（后端在线时调接口，离线时由前端同构算法即时生成标准 ForecastFeedPackage）
 */
export async function createCustomForecastFeed(
  input: CustomForecastInput,
  includeGrid = false,
): Promise<ForecastFeedPackage> {
  if (getV4TransportMode() === "backend-api") {
    try {
      return await postV4Api<ForecastFeedPackage>("api/v4/forecasts/custom", {
        ...input,
        includeGrid,
      });
    } catch {
      /* 后端不可用时平滑落入下方同构本地计算 */
    }
  }

  const gridMeta = await loadRainGridMeta();
  const hours = Math.max(6, Math.min(120, Math.round(input.horizonHours || 24)));
  const peakAt = Math.max(0.15, Math.min(0.9, input.peakAtRatio ?? 0.55));
  const dbl = Boolean(input.doublePeak);

  const QS = buildHyetograph(hours, Math.max(0, input.totals.QS), peakAt, false, dbl);
  const STZ = buildHyetograph(hours, Math.max(0, input.totals.STZ), peakAt, false, dbl);
  const SL = buildHyetograph(hours, Math.max(0, input.totals.SL), peakAt, false, dbl);
  const PL = buildHyetograph(hours, Math.max(0, input.totals.PL), peakAt, true, dbl);
  const basinMean = QS.map((_, i) => Math.round(((QS[i] + STZ[i] + SL[i] + PL[i]) / 4) * 1000) / 1000);

  const grid = expandSubbasinHourlyToGrid5508({ QS, STZ, SL, PL, basinMean });
  const inBasin = gridMeta.inBasinIndices;
  const trueBasinHourly = grid.map((row) => {
    let s = 0;
    for (let i = 0; i < inBasin.length; i++) s += row[inBasin[i]];
    return Math.round((s / Math.max(1, inBasin.length)) * 1000) / 1000;
  });

  let peakHour = 0;
  for (let h = 1; h < hours; h++) {
    if (trueBasinHourly[h] > trueBasinHourly[peakHour]) peakHour = h;
  }

  const sumArr = (arr: number[]) => Math.round(arr.reduce((a, b) => a + b, 0) * 100) / 100;
  const nowIso = new Date().toISOString().slice(0, 13).replace("T", " ") + ":00:00";

  return {
    schemaVersion: "4.0.0",
    forecastId: `FC-CUSTOM-${Date.now().toString(36)}`,
    name: input.name || `自定义暴雨预报（${hours}h）`,
    category: "custom-forecast",
    isDefaultStartup: false,
    source: "custom-interp",
    sourceNote: "由四分区雨量目标经反距离加权（IDW）生成标准 H×5508 格点预报流",
    issuedAt: input.issuedAt || nowIso,
    horizonHours: hours,
    gridId: "dongtiaoxi_001deg_v1",
    subbasinHourly: { QS, STZ, SL, PL, basinMean: trueBasinHourly },
    totals: {
      QS: sumArr(QS),
      STZ: sumArr(STZ),
      SL: sumArr(SL),
      PL: sumArr(PL),
      basinMean: sumArr(trueBasinHourly),
    },
    peakHour,
    peakHourlyMm: trueBasinHourly[peakHour] ?? 0,
    defaultReservoirRelease: {
      qingshan: new Array<number>(hours).fill(15),
      siling: new Array<number>(hours).fill(5),
      shuitaozhuang: new Array<number>(hours).fill(5),
    },
    overlays: { cloudFrames: [], typhoonTrack: null },
    ...(includeGrid ? { gridRainfall: grid } : { gridSynthesisMode: "idw-on-demand" as const }),
  };
}
