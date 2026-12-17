/**
 * V4 真实水文 / AI / 调度模型统一客户端引擎（待办 #4）
 *
 * 职责：
 * 1. 加载 A 类后台预跑成果（public/data/v4/precomputed/ 或 /api/v4/model/precomputed/*）：
 *    - 实时主线默认预跑：FC-NORMAL-24H（机理 M1 + AI Mode 3 双套）
 *    - 历史典型洪水归档：HIS-2026 / 1999 / 2013 / 2019 / 2021（机理 + AI 双槽位）
 * 2. 编译 B 类现场推演请求载荷：
 *    - 原生对齐域 3 的 H × 5508 网格降雨（供气象云图与远端模型同源共用，“所见即所算”）
 *    - 将 V4 分时段调度指令（dispatchRules）编译为三库逐时出流与机理 M1 五闸（BH/NH/ZC/30400169/30400170）开度表
 * 3. 执行异步任务状态机（提交 → 进度轮询 → 取消 AbortController → 服务端/本地双级缓存 → 异常降级）
 * 4. 按待办 #1/#2 契约完成 16 节点序列融合、省厅 T0 实测水位平滑锚定与全节点 source 溯源标记
 */
import { expandSubbasinHourlyToGrid5508, loadForecastPackage } from "../adapters/forecastAdapter";
import { fetchV4WithFallback } from "../adapters/client";
import { loadStationRegistry } from "../adapters/stationAdapter";
import { DEFAULT_PARAMS, hyeto } from "./scenarios";
import { buildSafetyAudit, inundArea, KEY_SECTIONS, NODE_NAME, RSV_FL, runSim } from "./sim";
import type {
  CulvertOpSummary,
  DispatchRule,
  GateOpSummary,
  ModelJobState,
  NodeKey,
  NodeSeries,
  NodeSourceTag,
  PrecomputedManifest,
  RealEngineChoice,
  RealInundationStats,
  RealModelMeta,
  Scenario,
  SimAlert,
  SimMetrics,
  SimParams,
  SimResult,
} from "./types";

const BASE = import.meta.env.BASE_URL || "/";
export const GRID_ID = "dongtiaoxi_001deg_v1";
export const TOTAL_ANUGA_CELLS = 322176;

const LOCAL_CACHE_KEY = "dtx-v4-real-model-cache";
const MAX_LOCAL_CACHE = 18;

export interface ReleaseTriple {
  qingshan: number[];
  siling: number[];
  shuitaozhuang: number[];
}

export interface UpstreamBundle {
  schemaVersion: string;
  kind: "ai" | "mechanistic";
  engine?: RealEngineChoice;
  taskId: string;
  serviceUrl: string;
  fetchedAt?: string;
  computedAt?: string;
  elapsedSeconds?: number;
  startTime?: string;
  endTime?: string;
  horizonHours?: number;
  sectionFlows: Partial<Record<NodeKey, number[]>>;
  hadNegativeFlow?: boolean;
  reservoirFlows?: Partial<Record<"QS" | "SL" | "STZ", { flow?: number[]; inflow?: number[]; level?: number[] }>>;
  reservoirRelease?: ReleaseTriple;
  gateOperations?: Record<string, GateOpSummary>;
  culvertSummary?: Record<string, CulvertOpSummary>;
  inundationStats?: RealInundationStats | null;
  surfaceForecast?: unknown;
  hydrologyColumns?: Record<string, number[]> | null;
  dispatchPlan?: unknown;
  availableFiles?: string[];
}

// ---------------------------------------------------------------------------
// 1. 时间、哈希与辅助工具
// ---------------------------------------------------------------------------
export function snapAiHours(hours: number): 24 | 48 | 72 {
  if (hours <= 24) return 24;
  if (hours <= 48) return 48;
  return 72;
}

export function alignStartTimeToWholeHour(raw?: string): string {
  const clean = String(raw || "2026-12-10 15:00:00").trim().replace("T", " ");
  const m = clean.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{1,2})/);
  if (m) {
    return `${m[1]} ${m[2].padStart(2, "0")}:00:00`;
  }
  return "2026-12-10 15:00:00";
}

export function addHoursToBeijingStr(startStr: string, addHours: number): string {
  const clean = startStr.trim().replace("T", " ");
  const norm = clean.length === 16 ? `${clean}:00` : clean.slice(0, 19);
  const [dPart, tPart] = norm.split(" ");
  const [y, m, d] = (dPart || "2026-12-10").split("-").map(Number);
  const [hh, mm, ss] = (tPart || "15:00:00").split(":").map(Number);
  const utcMs = Date.UTC(y, (m || 1) - 1, d || 1, (hh || 0) + addHours, mm || 0, ss || 0);
  const dt = new Date(utcMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())} ${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`;
}

function clampNonNeg(v: number, dec = 2): number {
  if (!Number.isFinite(v) || v < 0) return 0;
  const f = Math.pow(10, dec);
  return Math.round(v * f) / f;
}

function fitLength(arr: number[], targetLen: number): number[] {
  if (!arr.length) return new Array<number>(targetLen).fill(0);
  if (arr.length === targetLen) return [...arr];
  if (arr.length > targetLen) return arr.slice(0, targetLen);
  const out = [...arr];
  while (out.length < targetLen) out.push(out[out.length - 1]);
  return out;
}

function alignHourlyToT0(hourly: number[], hours: number): number[] {
  const sliced = fitLength(hourly, hours);
  return [sliced[0] ?? 0, ...sliced].map((v) => clampNonNeg(v, 2));
}

function fastHash(str: string): string {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

export function buildRunSignature(
  sc: Scenario,
  engine: RealEngineChoice,
  params: SimParams,
  rules: DispatchRule[],
  extraTag = "",
): string {
  const obj = {
    id: sc.id,
    h: engine === "ai" ? snapAiHours(sc.hours) : sc.hours,
    tot: sc.totals,
    pk: sc.peakAt,
    dbl: Boolean(sc.double),
    eng: engine,
    p: {
      pre: +(params.preRelease ?? 0).toFixed(1),
      drop: +(params.initDrop ?? 0).toFixed(2),
      bhT: +(params.bhTrigger ?? 6.66).toFixed(2),
      nhT: +(params.nhTrigger ?? 7.4).toFixed(2),
      dqG: +(params.dqGate ?? 0.6).toFixed(2),
    },
    r: rules.map((r) => [r.asset, r.action, +r.value.toFixed(2), r.startHour, r.endHour]),
    ex: extraTag,
  };
  return `v4_${engine}_${fastHash(JSON.stringify(obj))}`;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// ---------------------------------------------------------------------------
// 2. 同源 H × 5508 降雨网格构建（气象云图预览与水文模型输入 100% 共用）
// ---------------------------------------------------------------------------
const scenarioGridMemCache = new Map<string, Promise<number[][]>>();

export async function getScenarioGrid5508(sc: Scenario): Promise<number[][]> {
  const cacheKey = `${sc.id}|${sc.hours}|${sc.totals.QS}|${sc.totals.STZ}|${sc.totals.SL}|${sc.totals.PL}|${sc.peakAt}|${sc.double ? 1 : 0}`;
  if (!scenarioGridMemCache.has(cacheKey)) {
    scenarioGridMemCache.set(
      cacheKey,
      (async () => {
        if (!sc.custom && !sc.id.startsWith("HIS-")) {
          try {
            const pkg = await loadForecastPackage(sc.id, { includeGrid: true });
            if (pkg.gridRainfall && pkg.gridRainfall.length > 0) {
              return pkg.gridRainfall;
            }
          } catch {
            /* 回退至同构 IDW 合成 */
          }
        }
        const QS = hyeto(sc, "QS");
        const STZ = hyeto(sc, "STZ");
        const SL = hyeto(sc, "SL");
        const PL = hyeto(sc, "PL");
        const basinMean = QS.map((_, i) => +(((QS[i] ?? 0) + (STZ[i] ?? 0) + (SL[i] ?? 0) + (PL[i] ?? 0)) / 4).toFixed(3));
        return expandSubbasinHourlyToGrid5508({ QS, STZ, SL, PL, basinMean });
      })(),
    );
  }
  return scenarioGridMemCache.get(cacheKey)!;
}

// ---------------------------------------------------------------------------
// 3. A 类后台预存清单与静态/API 双模读取
// ---------------------------------------------------------------------------
let precomputedManifestPromise: Promise<PrecomputedManifest> | null = null;

export async function loadPrecomputedManifest(force = false): Promise<PrecomputedManifest> {
  if (!precomputedManifestPromise || force) {
    precomputedManifestPromise = fetchV4WithFallback<PrecomputedManifest>(
      "api/v4/model/precomputed",
      "precomputed/index.json",
    )
      .then(({ data }) => data)
      .catch(() => ({
        schemaVersion: "4.0.0",
        updatedAt: "",
        scenarios: {},
      }));
  }
  return precomputedManifestPromise;
}

export async function loadPrecomputedSimResult(
  sc: Scenario,
  engine: RealEngineChoice,
  baseSeriesOverride?: Record<NodeKey, NodeSeries>,
): Promise<SimResult | null> {
  try {
    const { data: bundle } = await fetchV4WithFallback<UpstreamBundle>(
      `api/v4/model/precomputed/${encodeURIComponent(sc.id)}/${engine}`,
      `precomputed/${sc.id}/${engine}.json`,
    );
    if (!bundle || (!Object.keys(bundle.sectionFlows ?? {}).length && !bundle.surfaceForecast)) {
      return null;
    }
    return await mergeBundleIntoSimResult({
      sc,
      engine,
      params: { ...DEFAULT_PARAMS },
      dispatchRules: [],
      bundle,
      originKind: "precomputed",
      notes: [`已加载后台预存的${engine === "ai" ? " AI 大模型 (River-GFNO)" : "机理耦合模型 (SWMM-ANUGA)"}基线计算成果`],
      baseSeriesOverride,
    });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 4. 分时段闸库指令编译器 & 远端请求组装
// ---------------------------------------------------------------------------
export function hasGateInterventionInConfig(params: SimParams, rules: DispatchRule[]): boolean {
  const active = rules.filter((r) => r.enabled !== false);
  if (Math.abs((params.dqGate ?? DEFAULT_PARAMS.dqGate) - DEFAULT_PARAMS.dqGate) > 0.01) return true;
  if (Math.abs((params.bhTrigger ?? DEFAULT_PARAMS.bhTrigger) - DEFAULT_PARAMS.bhTrigger) > 0.02) return true;
  if (Math.abs((params.nhTrigger ?? DEFAULT_PARAMS.nhTrigger) - DEFAULT_PARAMS.nhTrigger) > 0.02) return true;
  return active.some((r) => ["BH", "NH", "ZC", "DQ", "LS"].includes(r.asset));
}

function compileMechGateControls(
  hours: number,
  params: SimParams,
  rawRules: DispatchRule[],
  localSeries: Record<NodeKey, NodeSeries>,
): { gateControl: Record<string, { BREAK_TIME: number[]; PERCENT: number[] }>; notes: string[] } {
  const rules = rawRules.filter((r) => r.enabled !== false);
  const notes: string[] = [];
  const baseDq = Math.max(0, Math.min(1, params.dqGate ?? DEFAULT_PARAMS.dqGate));

  const buildHourlyPct = (asset: "DQ" | "LS" | "BH" | "NH" | "ZC", defaultPct: number): number[] => {
    const arr = new Array<number>(hours).fill(defaultPct);
    // 若北湖/南湖在本地触发分洪（通过调整分洪触发水位），自动生成分洪时段开度
    if ((asset === "BH" || asset === "NH") && localSeries[asset]?.vol) {
      const vols = localSeries[asset].vol!;
      for (let h = 0; h < hours; h++) {
        const dv = (vols[h + 1] ?? vols[h] ?? 0) - (vols[h] ?? 0);
        if (dv > 0.5) arr[h] = 1.0;
      }
    }
    for (const r of rules) {
      if (r.asset !== asset) continue;
      if (r.action === "gate_open") {
        const pct = Math.max(0, Math.min(1, r.value > 1 ? r.value / 100 : r.value));
        for (let h = Math.max(0, r.startHour); h < Math.min(hours, r.endHour); h++) {
          arr[h] = pct;
        }
      }
    }
    return arr;
  };

  const compressSchedule = (hourlyPct: number[]) => {
    const bt: number[] = [0];
    const pct: number[] = [+(hourlyPct[0] ?? 0).toFixed(2)];
    for (let h = 1; h < hourlyPct.length; h++) {
      const v = +(hourlyPct[h] ?? 0).toFixed(2);
      if (Math.abs(v - pct[pct.length - 1]) > 0.005) {
        bt.push(h * 3600);
        pct.push(v);
      }
    }
    return { BREAK_TIME: bt, PERCENT: pct };
  };

  const dqArr = buildHourlyPct("DQ", baseDq);
  const lsArr = buildHourlyPct("LS", 1.0);
  const gateControl: Record<string, { BREAK_TIME: number[]; PERCENT: number[] }> = {
    "30400169": compressSchedule(dqArr),
    "30400170": compressSchedule(lsArr),
  };

  for (const g of ["BH", "NH", "ZC"] as const) {
    const gArr = buildHourlyPct(g, 0);
    if (gArr.some((v) => v > 0.005)) {
      gateControl[g] = compressSchedule(gArr);
      notes.push(`${NODE_NAME[g]}分时段开度已编译下发至机理水动力模块 (${g})`);
    }
  }
  notes.push(`德清大闸(30400169)与洛舍大闸(30400170)开度序列已按 gate_control 下发`);
  return { gateControl, notes };
}

export async function buildRemoteModelRequest(
  sc: Scenario,
  engine: RealEngineChoice,
  params: SimParams,
  dispatchRules: DispatchRule[],
  opts?: { releaseOverride?: ReleaseTriple },
): Promise<{
  payload: Record<string, unknown>;
  hours: number;
  startTime: string;
  endTime: string;
  release: ReleaseTriple;
  notes: string[];
}> {
  const notes: string[] = [];
  const targetHours = engine === "ai" ? snapAiHours(sc.hours) : sc.hours;
  if (engine === "ai" && sc.hours !== targetHours) {
    notes.push(`AI 模型仅支持 24/48/72h 权重，当前历时 ${sc.hours}h 已自动对齐至 ${targetHours}h 计算`);
  }

  const displayStartTime = alignStartTimeToWholeHour(sc.startTime);
  const displayEndTime = addHoursToBeijingStr(displayStartTime, targetHours);

  // 公网模型服务端仅内置 2021 年以后的蒸散发序列，早于 2021 年的历史场次映射到 2025 同月同日同时刻气候态蒸发驱动
  const startYear = Number(displayStartTime.slice(0, 4)) || 2026;
  const solverStartTime = startYear < 2021 ? `2025${displayStartTime.slice(4)}` : displayStartTime;
  const solverEndTime = addHoursToBeijingStr(solverStartTime, targetHours);
  if (startYear < 2021) {
    notes.push(`历史年份 ${startYear} 早于远端蒸发库起点，已采用同月同日气候态蒸发场 (${solverStartTime.slice(0, 10)}) 驱动实算`);
  }

  const rawGrid = await getScenarioGrid5508(sc);
  const rainfall: number[][] = Array.from({ length: targetHours }, (_, h) => {
    const srcRow = rawGrid[Math.min(h, rawGrid.length - 1)] ?? new Array<number>(5508).fill(0);
    return srcRow.map((v) => clampNonNeg(v, 3));
  });

  const localPreview = runSim(sc, "physical", params, dispatchRules);
  const isPureBaseline =
    dispatchRules.length === 0 &&
    (Object.keys(DEFAULT_PARAMS) as (keyof SimParams)[]).every((k) => params[k] === DEFAULT_PARAMS[k]);

  let release: ReleaseTriple;
  if (opts?.releaseOverride) {
    release = {
      qingshan: fitLength(opts.releaseOverride.qingshan, targetHours).map((v) => clampNonNeg(v, 2)),
      siling: fitLength(opts.releaseOverride.siling, targetHours).map((v) => clampNonNeg(v, 2)),
      shuitaozhuang: fitLength(opts.releaseOverride.shuitaozhuang, targetHours).map((v) => clampNonNeg(v, 2)),
    };
    notes.push("三库下泄序列采用机理 M3 三库优化调度实算成果");
  } else if (isPureBaseline && !sc.custom && !sc.id.startsWith("HIS-")) {
    let defRel: ReleaseTriple | undefined;
    try {
      const pkg = await loadForecastPackage(sc.id, { includeGrid: false });
      defRel = pkg.defaultReservoirRelease;
    } catch {
      defRel = undefined;
    }
    if (defRel) {
      release = {
        qingshan: fitLength(defRel.qingshan, targetHours).map((v) => clampNonNeg(v, 2)),
        siling: fitLength(defRel.siling, targetHours).map((v) => clampNonNeg(v, 2)),
        shuitaozhuang: fitLength(defRel.shuitaozhuang, targetHours).map((v) => clampNonNeg(v, 2)),
      };
      notes.push("采用该预报源标准基线三库控泄序列");
    } else {
      release = {
        qingshan: fitLength(localPreview.series.QS.flow, targetHours).map((v) => clampNonNeg(v, 2)),
        siling: fitLength(localPreview.series.SL.flow, targetHours).map((v) => clampNonNeg(v, 2)),
        shuitaozhuang: fitLength(localPreview.series.STZ.flow, targetHours).map((v) => clampNonNeg(v, 2)),
      };
    }
  } else {
    release = {
      qingshan: fitLength(localPreview.series.QS.flow, targetHours).map((v) => clampNonNeg(v, 2)),
      siling: fitLength(localPreview.series.SL.flow, targetHours).map((v) => clampNonNeg(v, 2)),
      shuitaozhuang: fitLength(localPreview.series.STZ.flow, targetHours).map((v) => clampNonNeg(v, 2)),
    };
    if (dispatchRules.length > 0) {
      notes.push(`已将 ${dispatchRules.length} 条分时段调度指令编译为逐时工程边界条件`);
    }
  }

  if (engine === "ai") {
    if (hasGateInterventionInConfig(params, dispatchRules)) {
      notes.push("AI 模型不支持水闸开度输入，闸门分洪影响由本地水力学规则耦合补算（五闸水动力精算可选机理模型）");
    }
    return {
      payload: {
        mode: 3,
        forecast_hours: targetHours,
        start_time: solverStartTime,
        grid_id: GRID_ID,
        reservoir_release: release,
        rainfall,
      },
      hours: targetHours,
      startTime: displayStartTime,
      endTime: displayEndTime,
      release,
      notes,
    };
  }

  const gateCompiled = compileMechGateControls(targetHours, params, dispatchRules, localPreview.series);
  notes.push(...gateCompiled.notes);
  return {
    payload: {
      mode: 1,
      start_time: solverStartTime,
      end_time: solverEndTime,
      grid_id: GRID_ID,
      reservoir_release: release,
      rainfall,
      hydrodynamics: {
        gate_control: gateCompiled.gateControl,
      },
    },
    hours: targetHours,
    startTime: displayStartTime,
    endTime: displayEndTime,
    release,
    notes,
  };
}

// ---------------------------------------------------------------------------
// 5. 统一 Z-Q 换算、省厅 T0 水位锚定与 16 节点融合
// ---------------------------------------------------------------------------
const FALLBACK_ZQ: Record<string, { z0: number; a: number; b: number; baseQ: number }> = {
  PY: { z0: 2.35, a: 0.062, b: 0.70, baseQ: 10.0 },
  YH: { z0: 3.35, a: 0.082, b: 0.70, baseQ: 6.0 },
  CL: { z0: 3.85, a: 0.090, b: 0.68, baseQ: 3.0 },
  PB: { z0: 4.10, a: 0.094, b: 0.70, baseQ: 2.5 },
  HJ: { z0: 2.45, a: 0.066, b: 0.70, baseQ: 6.0 },
  DQ: { z0: 1.75, a: 0.054, b: 0.70, baseQ: 8.0 },
  DQJ: { z0: 1.85, a: 0.060, b: 0.70, baseQ: 8.0 },
  OUT: { z0: 1.95, a: 0.052, b: 0.68, baseQ: 8.0 },
  WJB: { z0: 3.95, a: 0.092, b: 0.68, baseQ: 4.0 },
  ZC: { z0: 3.35, a: 0.072, b: 0.70, baseQ: 4.0 },
};

async function buildFlowToLevelConverter(sc: Scenario) {
  const reg = await loadStationRegistry().catch(() => null);
  const zqMap = new Map<string, { z0: number; a: number; b: number; baseQ: number }>();
  for (const s of reg?.stations ?? []) {
    if (s.zqCurve) {
      zqMap.set(s.stationId, {
        z0: s.zqCurve.z0,
        a: s.zqCurve.a,
        b: s.zqCurve.b,
        baseQ: s.zqCurve.baseflowM3s ?? 3.5,
      });
    }
  }

  return (node: NodeKey, flows: number[]): number[] => {
    const zq = zqMap.get(node) ?? FALLBACK_ZQ[node] ?? { z0: 2.2, a: 0.065, b: 0.7, baseQ: 5.0 };
    const rawZq = (qVal: number) => {
      const q = Math.max(0, qVal);
      if (q <= zq.baseQ) {
        return zq.z0 + zq.a * Math.pow(0.15 * (q / Math.max(1, zq.baseQ)), zq.b);
      }
      return zq.z0 + zq.a * Math.pow(q - zq.baseQ, zq.b);
    };

    const obs0 = sc.kind !== "history" ? sc.initialLevels?.[node] : undefined;
    if (obs0 == null) {
      return flows.map((q) => +rawZq(q).toFixed(3));
    }

    // 针对实时起调预报：锚定省厅 T0 实测水位，同时消除机理干河槽冷启动初期 Q≈0 引起的假跌落/假跳变
    const qAnchor = Math.max(flows[0] ?? 0, zq.baseQ);
    const zAnchorRaw = rawZq(qAnchor);
    const offset0 = obs0 - zAnchorRaw;

    return flows.map((q) => {
      const qEff = q < zq.baseQ && (flows[0] ?? 0) < zq.baseQ * 0.6 ? Math.max(q, zq.baseQ * 0.92) : q;
      const zRaw = rawZq(qEff);
      const decay = Math.exp(-Math.max(0, qEff - qAnchor) / 65);
      return +(zRaw + offset0 * decay).toFixed(3);
    });
  };
}

function generateAlertsFromSeries(
  series: Record<NodeKey, NodeSeries>,
  hours: number,
  gateOps?: Record<string, GateOpSummary>,
): SimAlert[] {
  const alerts: SimAlert[] = [];
  const crossed: Record<string, number> = {};
  const push = (h: number, node: NodeKey, level: SimAlert["level"], text: string) => {
    const k = `${node}_${level}`;
    if ((crossed[k] ?? -99) > h - 6) return;
    crossed[k] = h;
    alerts.push({ h, node, level, text });
  };

  for (let h = 0; h <= hours; h++) {
    for (const rk of ["QS", "STZ", "SL", "DHK"] as const) {
      const z = series[rk]?.level[h] ?? 0;
      if (z > RSV_FL[rk] + 0.05) {
        push(h, rk, "warn", `${NODE_NAME[rk]}超汛限 +${(z - RSV_FL[rk]).toFixed(2)} m`);
      }
    }
    for (const sec of KEY_SECTIONS) {
      const z = series[sec.key]?.level[h] ?? 0;
      if (z > sec.guar) {
        push(h, sec.key, "guar", `${sec.name}超保证 +${(z - sec.guar).toFixed(2)} m`);
      } else if (z > sec.warn) {
        push(h, sec.key, "warn", `${sec.name}超警戒 +${(z - sec.warn).toFixed(2)} m`);
      }
    }
    if (gateOps) {
      for (const gid of ["BH", "NH"] as const) {
        const q = gateOps[gid]?.hourlyDischargeM3s?.[h] ?? 0;
        if (q > 5) {
          push(h, gid, "info", `${NODE_NAME[gid]}分洪闸开启 · ${q.toFixed(0)} m³/s`);
        }
      }
    }
  }
  return alerts;
}

export async function mergeBundleIntoSimResult(opts: {
  sc: Scenario;
  engine: RealEngineChoice;
  params: SimParams;
  dispatchRules: DispatchRule[];
  bundle: UpstreamBundle;
  originKind: RealModelMeta["originKind"];
  releaseUsed?: ReleaseTriple;
  notes?: string[];
  baseSeriesOverride?: Record<NodeKey, NodeSeries>;
}): Promise<SimResult> {
  const { sc, engine, params, dispatchRules, bundle, originKind } = opts;
  const hours = bundle.horizonHours || (engine === "ai" ? snapAiHours(sc.hours) : sc.hours);
  const targetLen = hours + 1;
  const scForLocal: Scenario = sc.hours === hours ? sc : { ...sc, hours };
  const localSim = runSim(scForLocal, "physical", params, dispatchRules);
  const convertSeriesLevels = await buildFlowToLevelConverter(scForLocal);

  const series = {} as Record<NodeKey, NodeSeries>;
  const baseSeries = {} as Record<NodeKey, NodeSeries>;
  for (const k of Object.keys(NODE_NAME) as NodeKey[]) {
    const ls = localSim.series[k];
    series[k] = {
      name: ls.name,
      level: fitLength(ls.level, targetLen),
      flow: fitLength(ls.flow, targetLen),
      vol: ls.vol ? fitLength(ls.vol, targetLen) : undefined,
      source: "local-derived",
    };
    const bs = opts.baseSeriesOverride?.[k] ?? localSim.baseSeries[k];
    baseSeries[k] = {
      name: bs.name,
      level: fitLength(bs.level, targetLen),
      flow: fitLength(bs.flow, targetLen),
      vol: bs.vol ? fitLength(bs.vol, targetLen) : undefined,
      source: bs.source ?? "local-derived",
    };
  }

  const realTag: NodeSourceTag = engine === "ai" ? "real-ai" : "real-mech";
  const realNodes: NodeKey[] = [];

  // 1) 直出控制断面（长乐 / 潘板 / 余杭 / 瓶窑 + AI 何家陡门）
  for (const [node, rawFlows] of Object.entries(bundle.sectionFlows ?? {}) as [NodeKey, number[]][]) {
    if (!rawFlows || !rawFlows.length || !series[node]) continue;
    const alignedFlow = alignHourlyToT0(rawFlows, hours);
    series[node].flow = alignedFlow;
    series[node].level = convertSeriesLevels(node, alignedFlow);
    series[node].source = realTag;
    realNodes.push(node);
  }

  // 2) 三大骨干水库（下泄与 M3/M1 库水位）
  const rel = opts.releaseUsed ?? bundle.reservoirRelease;
  const rsvMap: ["QS" | "SL" | "STZ", keyof ReleaseTriple][] = [
    ["QS", "qingshan"],
    ["SL", "siling"],
    ["STZ", "shuitaozhuang"],
  ];
  for (const [rk, relKey] of rsvMap) {
    const rf = bundle.reservoirFlows?.[rk];
    if (rf?.flow?.length) {
      series[rk].flow = alignHourlyToT0(rf.flow, hours);
      series[rk].source = realTag;
      if (!realNodes.includes(rk)) realNodes.push(rk);
    } else if (rel?.[relKey]?.length) {
      series[rk].flow = alignHourlyToT0(rel[relKey], hours);
      series[rk].source = realTag;
      if (!realNodes.includes(rk)) realNodes.push(rk);
    }
    if (rf?.level?.length) {
      const lv = fitLength(rf.level, hours);
      series[rk].level = [lv[0] ?? series[rk].level[0], ...lv].map((v) => +v.toFixed(3));
      series[rk].source = realTag;
    }
  }

  // 3) 机理五闸（BH / NH / ZC）实算分洪流量与蓄洪量积分
  if (bundle.gateOperations) {
    for (const gid of ["BH", "NH"] as const) {
      const gop = bundle.gateOperations[gid];
      if (gop?.hourlyDischargeM3s?.length) {
        const qArr = alignHourlyToT0(gop.hourlyDischargeM3s, hours);
        series[gid].flow = qArr;
        let accWm3 = 0;
        const volArr: number[] = [0];
        for (let h = 1; h < targetLen; h++) {
          accWm3 += (qArr[h] * 3600) / 1e4;
          volArr.push(+accWm3.toFixed(1));
        }
        series[gid].vol = volArr;
        const capWm3 = gid === "BH" ? 2050 : 2413;
        const baseLv = gid === "BH" ? 3.2 : 3.0;
        series[gid].level = volArr.map((v) => +(baseLv + 4.5 * Math.min(1.2, v / capWm3)).toFixed(2));
        series[gid].source = "real-mech";
        if (!realNodes.includes(gid)) realNodes.push(gid);
      }
    }
  }

  // 4) 下游未直出平原断面（DQ / DQJ / OUT + 机理下 HJ/ZC）按瓶窑实算流量比耦合缩放
  if (realNodes.includes("PY")) {
    const localPy = fitLength(localSim.series.PY.flow, targetLen);
    const realPy = series.PY.flow;
    const scaleTargets: NodeKey[] = engine === "ai" ? ["DQ", "DQJ", "OUT", "ZC"] : ["HJ", "ZC", "DQ", "DQJ", "OUT"];
    for (const dn of scaleTargets) {
      if (realNodes.includes(dn)) continue;
      const origFlow = series[dn].flow;
      const scaledFlow = origFlow.map((q, idx) => {
        const lp = Math.max(8, localPy[idx] ?? 8);
        const rp = Math.max(0, realPy[idx] ?? 0);
        // 避免机理干河槽冷启动初期 Q≈0 把下游基流归零
        if (rp < 3 && lp < 25) return +q.toFixed(1);
        const ratio = Math.max(0.2, Math.min(3.8, rp / lp));
        return +(q * ratio).toFixed(1);
      });
      series[dn].flow = scaledFlow;
      series[dn].level = convertSeriesLevels(dn, scaledFlow);
      series[dn].source = "mesh-derived";
    }
  }

  // 若未显式传入真实基线覆盖，且当前自身就是纯基线工况，则 baseSeries 同步采用当前真实结果
  const isPureBaseline =
    !opts.baseSeriesOverride &&
    dispatchRules.length === 0 &&
    (Object.keys(DEFAULT_PARAMS) as (keyof SimParams)[]).every((k) => params[k] === DEFAULT_PARAMS[k]);
  if (isPureBaseline) {
    for (const k of Object.keys(NODE_NAME) as NodeKey[]) {
      baseSeries[k] = {
        ...series[k],
        level: [...series[k].level],
        flow: [...series[k].flow],
        vol: series[k].vol ? [...series[k].vol] : undefined,
      };
    }
  }

  const peak = (arr: number[]) => (arr.length ? Math.max(...arr) : 0);
  const pyPeak = peak(series.PY.level);
  const pyPeakH = Math.max(0, series.PY.level.indexOf(pyPeak));
  const basePyPeak = isPureBaseline ? pyPeak : Math.max(pyPeak, peak(baseSeries.PY.level));

  // ANUGA 322,176 原生网格中包含常年河槽与湖泊水面（实测常态基流约 6,820 个湿单元 ≈ 48.9 km²），
  // 统计防洪“漫滩淹没面积”时需扣除常年河湖水面基数，避免常态无洪期把固有河道水面误报为洪灾淹没面积
  const PERMANENT_WATER_CELLS = 6850;
  const ist = bundle.inundationStats;
  const overbankInundKm2 = ist
    ? ist.deductedChannel
      ? +(ist.peakAreaKm2 ?? ist.estAreaKm2 ?? 0).toFixed(2)
      : +(Math.max(0, (ist.wetCells - PERMANENT_WATER_CELLS) / TOTAL_ANUGA_CELLS) * 392.55).toFixed(1)
    : +inundArea(pyPeak).toFixed(1);

  const inundKm2 = ist?.deductedChannel
    ? overbankInundKm2
    : pyPeak < 4.2 && overbankInundKm2 < 1.5
      ? 0
      : overbankInundKm2;
  const baseInundKm2 = isPureBaseline ? inundKm2 : Math.max(inundKm2, +inundArea(basePyPeak).toFixed(1));
  const depthM = ist?.deductedChannel
    ? +(ist.maxDepthM ?? 0).toFixed(2)
    : inundKm2 <= 0
      ? 0
      : +(Math.max(0, pyPeak - 5.66) * 0.42 + (pyPeak > 5.66 ? 0.3 : 0.15)).toFixed(2);
  const baseDepthM = isPureBaseline
    ? depthM
    : baseInundKm2 <= 0
      ? 0
      : +(Math.max(0, basePyPeak - 5.66) * 0.42 + (basePyPeak > 5.66 ? 0.3 : 0.15)).toFixed(2);

  // 若二维网格直接积分出南北湖滞洪区蓄洪体积，则同步注入滞洪区序列与峰值指标
  if (ist?.deductedChannel && ist.hourlyFrames?.length) {
    if ((ist.maxBhVolumeWm3 ?? 0) > 0) {
      series.BH.vol = alignHourlyToT0(
        ist.hourlyFrames.map((f) => f.bhVolumeWm3 ?? 0),
        hours,
      );
      series.BH.source = "mesh-derived";
    }
    if ((ist.maxNhVolumeWm3 ?? 0) > 0) {
      series.NH.vol = alignHourlyToT0(
        ist.hourlyFrames.map((f) => f.nhVolumeWm3 ?? 0),
        hours,
      );
      series.NH.source = "mesh-derived";
    }
  }

  const bhVolArr = series.BH.vol ?? [0];
  const nhVolArr = series.NH.vol ?? [0];

  const metrics: SimMetrics = {
    pyPeak,
    pyPeakH,
    yhPeak: peak(series.YH.level),
    dqPeak: peak(series.DQ.level),
    basePyPeak,
    peakCutPct: basePyPeak > 0 ? +(((basePyPeak - pyPeak) / basePyPeak) * 100).toFixed(1) : 0,
    inundKm2,
    baseInundKm2,
    depthM,
    baseDepthM,
    depthReduceM: +Math.max(0, baseDepthM - depthM).toFixed(2),
    levelDropM: +Math.max(0, basePyPeak - pyPeak).toFixed(2),
    bhVolWm3: +(bhVolArr[bhVolArr.length - 1] ?? 0),
    nhVolWm3: +(nhVolArr[nhVolArr.length - 1] ?? 0),
    rsvMax: {
      QS: peak(series.QS.level),
      STZ: peak(series.STZ.level),
      SL: peak(series.SL.level),
      DHK: peak(series.DHK.level),
    },
    earlyDQ: peak(series.DQ.level.slice(0, Math.max(1, pyPeakH - 4))),
  };

  const baseMetrics: SimMetrics = isPureBaseline
    ? { ...metrics, peakCutPct: 0, depthReduceM: 0, levelDropM: 0 }
    : {
        ...localSim.baseMetrics,
        pyPeak: basePyPeak,
        pyPeakH: Math.max(0, baseSeries.PY.level.indexOf(basePyPeak)),
        yhPeak: peak(baseSeries.YH.level),
        dqPeak: peak(baseSeries.DQ.level),
        basePyPeak,
        inundKm2: baseInundKm2,
        baseInundKm2,
        depthM: baseDepthM,
        baseDepthM,
      };

  const alerts = generateAlertsFromSeries(series, hours, bundle.gateOperations);
  const audit = buildSafetyAudit(series, baseSeries, metrics);
  const baseAudit = buildSafetyAudit(baseSeries, baseSeries, baseMetrics);

  const allNodes = Object.keys(NODE_NAME) as NodeKey[];
  const derivedNodes = allNodes.filter((n) => !realNodes.includes(n));

  const mergedNotes = [...(opts.notes ?? [])];
  if (bundle.hadNegativeFlow) {
    mergedNotes.push("机理断面原始流量含流向正负号，过程线已取绝对值展示");
  }
  if (bundle.inundationStats) {
    const tag = bundle.inundationStats.deductedChannel ? "漫滩淹没单元(已扣常年河槽)" : "二维网格有水单元";
    mergedNotes.push(
      `${tag} ${bundle.inundationStats.wetCells.toLocaleString()} / ${TOTAL_ANUGA_CELLS.toLocaleString()}，漫滩面积 ${bundle.inundationStats.estAreaKm2.toFixed(2)}km²，最大水深 ${bundle.inundationStats.maxDepthM.toFixed(2)}m`,
    );
  }

  const startTime = bundle.startTime || sc.startTime || "2026-12-10 15:00:00";
  const endTime = bundle.endTime || addHoursToBeijingStr(startTime, hours);

  const realMeta: RealModelMeta = {
    source: realTag,
    originKind,
    engine,
    taskId: bundle.taskId,
    serviceUrl: bundle.serviceUrl,
    startTime,
    endTime,
    forecastHours: hours,
    realNodes,
    derivedNodes,
    gateOperations: bundle.gateOperations,
    culvertSummary: bundle.culvertSummary,
    inundationStats: bundle.inundationStats ?? undefined,
    surfaceForecast: bundle.surfaceForecast,
    computedAt: bundle.computedAt || bundle.fetchedAt || new Date().toISOString(),
    elapsedSeconds: bundle.elapsedSeconds,
    notes: mergedNotes,
  };

  return {
    hours,
    scenarioId: sc.id,
    model: engine === "ai" ? "ai" : "physical",
    series,
    baseSeries,
    alerts,
    metrics,
    baseMetrics,
    audit,
    baseAudit,
    appliedRules: dispatchRules.map((r) => ({ ...r })),
    calib: 1,
    realMeta,
  };
}

// ---------------------------------------------------------------------------
// 6. 双级运行缓存（localStorage + 8183 服务端磁盘缓存）
// ---------------------------------------------------------------------------
function readLocalBundleCache(): Record<string, UpstreamBundle> {
  try {
    const raw = localStorage.getItem(LOCAL_CACHE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, UpstreamBundle>) : {};
  } catch {
    return {};
  }
}

function writeLocalBundleCache(sig: string, bundle: UpstreamBundle): void {
  try {
    const map = readLocalBundleCache();
    map[sig] = bundle;
    const entries = Object.entries(map).slice(-MAX_LOCAL_CACHE);
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* 忽略浏览器存储配额限制 */
  }
}

async function lookupCachedBundle(sig: string): Promise<UpstreamBundle | null> {
  const local = readLocalBundleCache()[sig];
  if (local) {
    // 保留本地方案，不让旧版低分辨率图片阻止按任务重新取图。
    const stats = local.inundationStats;
    if (stats?.hmaxImageUrl && stats.rasterVersion !== 2) return { ...local, inundationStats: null };
    return local;
  }
  try {
    const res = await fetch(`${BASE}api/v4/model/cache/${encodeURIComponent(sig)}`);
    if (res.ok) {
      const json = await res.json();
      if (json?.hit && json?.bundle) {
        writeLocalBundleCache(sig, json.bundle as UpstreamBundle);
        return json.bundle as UpstreamBundle;
      }
    }
  } catch {
    /* 离线时仅依赖本地缓存 */
  }
  return null;
}

async function storeCachedBundle(sig: string, bundle: UpstreamBundle): Promise<void> {
  writeLocalBundleCache(sig, bundle);
  try {
    await fetch(`${BASE}api/v4/model/cache/${encodeURIComponent(sig)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bundle),
    });
  } catch {
    /* 离线忽略服务端写缓存失败 */
  }
}

// ---------------------------------------------------------------------------
// 7. B 类远端模型异步任务执行器（支持单次 AI Mode 3 / 机理 M1 及 M2->M3 优化链）
// ---------------------------------------------------------------------------
const STAGE_CN: Record<string, string> = {
  preparing_payload: "组装 5508 雨格与工程控制边界",
  submitting_task: "向远端计算集群提交任务",
  queued: "远端 GPU 队列等待中",
  preparing_rainfall: "预处理流域 5508 降雨网格",
  predicting: "River-GFNO 神经算子推理计算中",
  xaj: "新安江产汇流子模型计算中",
  dhsvm: "分布式山区水文子模型计算中",
  swmm: "河网与闸站一维水力耦合计算中",
  anuga: "32 万三角网格二维水动力演进计算中",
  downloading_bundle: "拉取并解包实算断面流量与水深成果",
  complete: "实算完成",
};

function formatStageLabel(rawStage: string, engine: RealEngineChoice): string {
  const key = rawStage.trim().toLowerCase();
  if (STAGE_CN[key]) return STAGE_CN[key];
  for (const [k, v] of Object.entries(STAGE_CN)) {
    if (key.includes(k)) return v;
  }
  return rawStage || (engine === "ai" ? "AI 大模型推理中" : "机理水动力耦合计算中");
}

async function submitAndPollBundle(
  kind: "ai" | "mechanistic",
  payload: Record<string, unknown>,
  opts: {
    engine: RealEngineChoice;
    label: string;
    signal?: AbortSignal;
    maxWaitMs?: number;
    onProgress?: (patch: Partial<ModelJobState>) => void;
  },
): Promise<UpstreamBundle> {
  const startedAt = Date.now();
  opts.onProgress?.({
    status: "submitting",
    engine: opts.engine,
    modeLabel: opts.label,
    progress: 3,
    stage: `${opts.label} · 正在提交任务`,
    error: "",
  });

  const runRes = await fetch(`${BASE}api/v4/model/upstream/${kind}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: opts.signal,
  });
  const runJson = await runRes.json().catch(() => ({}));
  if (!runRes.ok || !runJson?.task_id) {
    const detail = runJson?.detail || runJson?.error || `HTTP ${runRes.status}`;
    throw new Error(`提交远端模型失败：${detail}`);
  }

  const taskId = String(runJson.task_id);
  opts.onProgress?.({
    status: "running",
    taskId,
    progress: 6,
    stage: `${opts.label} · 队列已受理 (${taskId.slice(0, 8)})`,
  });

  const pollMs = kind === "ai" ? 2000 : 3500;
  const maxWait = opts.maxWaitMs ?? (kind === "ai" ? 5 * 60 * 1000 : 35 * 60 * 1000);

  while (true) {
    if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (Date.now() - startedAt > maxWait) {
      throw new Error(`${opts.label} 计算超时 (task_id=${taskId})`);
    }
    await sleepAbortable(pollMs, opts.signal);

    const pRes = await fetch(`${BASE}api/v4/model/upstream/${kind}/progress/${encodeURIComponent(taskId)}`, {
      signal: opts.signal,
    }).catch(() => null);
    if (!pRes || !pRes.ok) continue;

    const pJson = await pRes.json().catch(() => ({}));
    const state = String(pJson?.state ?? "");
    const pct = typeof pJson?.progress === "number" ? Math.max(6, Math.min(96, pJson.progress)) : undefined;
    const cnStage = formatStageLabel(String(pJson?.stage ?? state), opts.engine);

    opts.onProgress?.({
      status: "running",
      taskId,
      ...(pct !== undefined ? { progress: pct } : {}),
      stage: `${opts.label} · ${cnStage}`,
      subModels: pJson?.models,
    });

    if (state === "SUCCESS") break;
    if (state === "FAILURE") {
      throw new Error(pJson?.error || `${opts.label} 远端计算失败 (${pJson?.stage ?? "FAILURE"})`);
    }
  }

  opts.onProgress?.({
    status: "fetching",
    taskId,
    progress: 97,
    stage: `${opts.label} · ${STAGE_CN.downloading_bundle}`,
  });

  const bRes = await fetch(`${BASE}api/v4/model/upstream/${kind}/bundle/${encodeURIComponent(taskId)}`, {
    signal: opts.signal,
  });
  const bundleJson = await bRes.json().catch(() => ({}));
  if (!bRes.ok) {
    throw new Error(bundleJson?.detail || bundleJson?.error || `解析远端成果失败 HTTP ${bRes.status}`);
  }
  return {
    ...(bundleJson as UpstreamBundle),
    elapsedSeconds: Math.round(((Date.now() - startedAt) / 1000) * 10) / 10,
  };
}

export async function executeBClassModelRun(opts: {
  sc: Scenario;
  engine: RealEngineChoice;
  params: SimParams;
  dispatchRules: DispatchRule[];
  force?: boolean;
  useM3OptimalRelease?: boolean;
  baseSeriesOverride?: Record<NodeKey, NodeSeries>;
  signal?: AbortSignal;
  onProgress?: (patch: Partial<ModelJobState>) => void;
}): Promise<SimResult> {
  const { sc, engine, params, dispatchRules, signal, onProgress } = opts;
  const sig = buildRunSignature(
    sc,
    engine,
    params,
    dispatchRules,
    opts.useM3OptimalRelease ? "m2m3_opt" : "",
  );

  if (!opts.force) {
    const cached = await lookupCachedBundle(sig);
    if (cached) {
      onProgress?.({
        status: "ready",
        engine,
        taskId: cached.taskId,
        progress: 100,
        stage: "已命中实算缓存成果",
      });
      return mergeBundleIntoSimResult({
        sc,
        engine,
        params,
        dispatchRules,
        bundle: cached,
        originKind: "live-cache",
        releaseUsed: cached.reservoirRelease,
        notes: ["命中相同输入与工程控制边界的真实模型实算缓存"],
        baseSeriesOverride: opts.baseSeriesOverride,
      });
    }
  }

  let releaseOverride: ReleaseTriple | undefined;
  const extraNotes: string[] = [];

  // 可选链式调用：先跑 M2 新安江水文 + M3 三库优化调度，获取服务商最优三库出流序列
  if (opts.useM3OptimalRelease) {
    const targetHours = engine === "ai" ? snapAiHours(sc.hours) : sc.hours;
    const normStart = alignStartTimeToWholeHour(sc.startTime);
    const yr = Number(normStart.slice(0, 4)) || 2026;
    const startTime = yr < 2021 ? `2025${normStart.slice(4)}` : normStart;
    const endTime = addHoursToBeijingStr(startTime, targetHours);
    const subKeys = ["QS", "STZ", "SL", "PL"] as const;
    const subSeries = subKeys.map((k) => hyeto(sc, k));
    const arealHourly = Array.from({ length: targetHours }, (_, h) =>
      clampNonNeg(subSeries.reduce((s, r) => s + (r[Math.min(h, r.length - 1)] ?? 0), 0) / 4, 3),
    );

    const m2Bundle = await submitAndPollBundle(
      "mechanistic",
      { mode: 2, start_time: startTime, end_time: endTime, rainfall: { hourly_mm: arealHourly } },
      { engine: "mech", label: "步骤1/3 新安江水文(M2)", signal, onProgress },
    );

    const riverKeys = [
      "river_qingnan", "river_nanyu", "river_yuzhong", "river_shuichang", "river_changzhong",
      "river_zhongping", "river_sibei", "river_beiping", "river_houde",
    ];
    const initialRiverFlows: Record<string, number> = {};
    riverKeys.forEach((rk, i) => {
      const col = m2Bundle.hydrologyColumns?.[`xaj_local_outlets/Flow_outlet${i + 1}`];
      initialRiverFlows[rk] = clampNonNeg(col?.[0] ?? 5.0, 2);
    });

    const localBase = runSim(sc, "physical", DEFAULT_PARAMS, []);
    const inflowEst = (rk: "QS" | "STZ" | "SL", areaKm2: number) => {
      const rArr = hyeto(sc, rk);
      return Array.from({ length: targetHours }, (_, h) =>
        clampNonNeg(((rArr[Math.min(h, rArr.length - 1)] ?? 0) * areaKm2 * 0.52 * 1000) / 3600 + 4, 2),
      );
    };

    const m3Bundle = await submitAndPollBundle(
      "mechanistic",
      {
        mode: 3,
        start_time: startTime,
        end_time: endTime,
        reservoir: {
          initial_water_levels: {
            reservoir_qingshan: sc.initialLevels?.QS ?? localBase.series.QS.level[0] ?? RSV_FL.QS,
            reservoir_shuitaozhuang: sc.initialLevels?.STZ ?? localBase.series.STZ.level[0] ?? RSV_FL.STZ,
            reservoir_siling: sc.initialLevels?.SL ?? localBase.series.SL.level[0] ?? RSV_FL.SL,
          },
          initial_river_flows: initialRiverFlows,
          inflow_series: {
            reservoir_qingshan: inflowEst("QS", 320),
            reservoir_shuitaozhuang: inflowEst("STZ", 210),
            reservoir_siling: inflowEst("SL", 260),
          },
        },
      },
      { engine: "mech", label: "步骤2/3 三库优化调度(M3)", signal, onProgress },
    );

    releaseOverride = {
      qingshan: m3Bundle.reservoirFlows?.QS?.flow ?? [],
      siling: m3Bundle.reservoirFlows?.SL?.flow ?? [],
      shuitaozhuang: m3Bundle.reservoirFlows?.STZ?.flow ?? [],
    };
    extraNotes.push(`已完成 M2 新安江产汇流 (${m2Bundle.taskId.slice(0, 8)}) → M3 三库优化调度 (${m3Bundle.taskId.slice(0, 8)}) 链式求解`);
  }

  onProgress?.({
    status: "submitting",
    engine,
    progress: 2,
    stage: STAGE_CN.preparing_payload,
  });

  const req = await buildRemoteModelRequest(sc, engine, params, dispatchRules, { releaseOverride });
  const kind = engine === "ai" ? "ai" : "mechanistic";
  const label = opts.useM3OptimalRelease
    ? `步骤3/3 ${engine === "ai" ? "AI 大模型验算" : "机理水动力校核(M1)"}`
    : engine === "ai"
      ? "AI 大模型 (River-GFNO)"
      : "机理耦合模型 (SWMM-ANUGA)";

  const bundle = await submitAndPollBundle(kind, req.payload, {
    engine,
    label,
    signal,
    onProgress,
  });

  const enrichedBundle: UpstreamBundle = {
    ...bundle,
    engine,
    startTime: req.startTime,
    endTime: req.endTime,
    horizonHours: req.hours,
    reservoirRelease: req.release,
    computedAt: new Date().toISOString(),
  };

  await storeCachedBundle(sig, enrichedBundle);

  const merged = await mergeBundleIntoSimResult({
    sc,
    engine,
    params,
    dispatchRules,
    bundle: enrichedBundle,
    originKind: "live-remote",
    releaseUsed: req.release,
    notes: [...extraNotes, ...req.notes],
    baseSeriesOverride: opts.baseSeriesOverride,
  });

  onProgress?.({
    status: "ready",
    engine,
    taskId: bundle.taskId,
    progress: 100,
    stage: STAGE_CN.complete,
  });

  return merged;
}
