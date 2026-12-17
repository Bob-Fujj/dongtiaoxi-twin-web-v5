import type { NodeKey, Scenario, SimParams } from "./types";
import type {
  ForecastSummary,
  HistoricalEventSummary,
  RealtimeFeedSnapshot,
} from "../schemas/v4";

export const HISTORICAL_SCENARIOS: Scenario[] = [
  {
    id: "HIS-2026", name: "2026·8 白海豚 · 苕溪第1号洪水", kind: "history", year: "2026",
    hours: 72, peakAt: 0.62, double: true, target: 7.69, dispatch: "historical-2026",
    typhoonId: "baihaitun", rainKind: "typhoon", startTime: "2026-08-12 08:00",
    totals: { QS: 312, STZ: 285, SL: 298, PL: 206.7 },
    desc: "台风“白海豚”持续强降雨，流域累计雨量206.7mm；8-10 01:40 瓶窑5.66m编号洪水，08:30 北湖6孔全开525m³/s分洪；8-15 02:30 瓶窑洪峰7.69m，破1999年7.34m纪录。",
    facts: ["瓶窑洪峰 7.69 m（2026-08-15 02:30）", "北湖分洪闸 6 孔 · 525 m³/s", "四岭超汛限 +9.75 m · 水涛庄 +6.64 m · 青山 +7.12 m", "西险大塘“百米一人”巡塘查险"],
  },
  {
    id: "HIS-1999", name: "1999·6·30 梅雨特大洪水", kind: "history", year: "1999",
    hours: 72, peakAt: 0.66, target: 7.34, dispatch: "historical-1999",
    typhoonId: "", rainKind: "meiyu", startTime: "1999-06-27 08:00",
    totals: { QS: 335, STZ: 300, SL: 288, PL: 310 },
    desc: "太湖流域梅雨暴雨，东苕溪瓶窑站7.34m（27年纪录保持至2026年）；南湖、北湖滞洪区全部启用，德清大闸等口门大量东泄，保杭州安全。",
    facts: ["瓶窑洪峰 7.34 m（1999-06-30）", "南湖+北湖 全部启用", "德清大闸等口门东泄入太湖"],
  },
  {
    id: "HIS-2013", name: "2013·10 菲特台风残余暴雨", kind: "history", year: "2013",
    hours: 48, peakAt: 0.6, double: true, target: 6.98, dispatch: "historical-2013",
    typhoonId: "", rainKind: "typhoon", startTime: "2013-10-06 08:00",
    totals: { QS: 268, STZ: 236, SL: 246, PL: 322 },
    desc: "台风“菲特”残余环流致杭嘉湖平原特大暴雨；经上游水库调蓄后北湖滞洪区“两路分洪”保障瓶窑安全。",
    facts: ["北湖“两路分洪”（北湖闸+庄村闸）", "平原面雨量大于山区"],
  },
  {
    id: "HIS-2019", name: "2019·8 利奇马超强台风", kind: "history", year: "2019",
    hours: 48, peakAt: 0.58, target: 6.82, dispatch: "historical-2019",
    typhoonId: "lekima", rainKind: "typhoon", startTime: "2019-08-09 08:00",
    totals: { QS: 236, STZ: 208, SL: 214, PL: 262 },
    desc: "超强台风“利奇马”纵穿浙江，东苕溪山区暴雨中心；上游三库预泄腾库+北湖适时分洪平稳渡峰。",
    facts: ["山区暴雨中心 · 源短流急", "三库联合预泄"],
  },
  {
    id: "HIS-2021", name: "2021·7 烟花慢速双登陆台风", kind: "history", year: "2021",
    hours: 72, peakAt: 0.64, double: true, target: 7.12, dispatch: "historical-2021",
    typhoonId: "infa", rainKind: "typhoon", startTime: "2021-07-24 08:00",
    totals: { QS: 286, STZ: 252, SL: 262, PL: 330 },
    desc: "台风“烟花”两次登陆、移速缓慢，流域持续强降雨；水库拦蓄错峰+北湖分洪+德清大闸下泄联合调度。",
    facts: ["移速慢 · 降雨历时长", "平原河网水位顶托"],
  },
];

export const FORECAST_FALLBACK_SCENARIOS: Scenario[] = [
  {
    id: "FC-NORMAL-24H",
    name: "当前实时预报（24h）",
    kind: "realtime",
    year: "实时",
    hours: 24,
    peakAt: 0.35,
    dispatch: "current",
    typhoonId: "",
    rainKind: "realtime",
    startTime: "2026-12-10 15:00",
    totals: { QS: 0.84, STZ: 1.21, SL: 1.06, PL: 0.96 },
    desc: "未来 24 小时常态微雨预报过程，全流域水库与控制断面运行平稳。",
    facts: ["未来 24h 实时预报"],
  },
  {
    id: "FC-SAMPLE-24H",
    name: "未来 24h 强降雨预报",
    kind: "forecast",
    year: "预报",
    hours: 24,
    peakAt: 0.52,
    dispatch: "current",
    typhoonId: "",
    rainKind: "forecast",
    startTime: "2026-12-10 15:00",
    totals: { QS: 54.3, STZ: 64.8, SL: 99.3, PL: 57.8 },
    desc: "中到大雨预报过程（流域均值 68.1mm，北苕溪四岭区间达 99.3mm）。",
    facts: ["未来 24h 预报", "北苕溪区间偏强"],
  },
  {
    id: "FC-SAMPLE-48H",
    name: "未来 48h 暴雨预报",
    kind: "forecast",
    year: "预报",
    hours: 48,
    peakAt: 0.35,
    double: true,
    dispatch: "current",
    typhoonId: "",
    rainKind: "forecast",
    startTime: "2026-12-10 15:00",
    totals: { QS: 79.0, STZ: 95.9, SL: 140.6, PL: 83.2 },
    desc: "持续强降雨预报过程（流域均值 98.1mm），适合跨日洪水预警与水库预泄推演。",
    facts: ["未来 48h 预报", "跨日连续强降水"],
  },
  {
    id: "FC-SAMPLE-72H",
    name: "未来 72h 大暴雨预报",
    kind: "forecast",
    year: "预报",
    hours: 72,
    peakAt: 0.7,
    double: true,
    dispatch: "current",
    typhoonId: "",
    rainKind: "forecast",
    startTime: "2026-12-10 15:00",
    totals: { QS: 114.0, STZ: 117.5, SL: 189.7, PL: 131.0 },
    desc: "长历时强降雨预报过程（流域均值 138.6mm，山区局部近 190mm）。",
    facts: ["未来 72h 预报", "长历时主峰偏后"],
  },
  {
    id: "FC-DESIGN-50",
    name: "24h 设计暴雨 50mm",
    kind: "design",
    year: "设计",
    hours: 24,
    peakAt: 0.55,
    dispatch: "current",
    typhoonId: "",
    rainKind: "design",
    startTime: "2026-12-10 15:00",
    totals: { QS: 50, STZ: 50, SL: 50, PL: 50 },
    desc: "24h 均匀设计暴雨 50mm，用于常规调度方案灵敏度比选。",
    facts: ["设计情景 · 均匀雨型"],
  },
  {
    id: "FC-DESIGN-100",
    name: "24h 台风型设计暴雨 100mm",
    kind: "design",
    year: "设计",
    hours: 24,
    peakAt: 0.6,
    dispatch: "current",
    typhoonId: "",
    rainKind: "design",
    startTime: "2026-12-10 15:00",
    totals: { QS: 100, STZ: 100, SL: 100, PL: 100 },
    desc: "24h 台风型设计暴雨 100mm（峰值偏后），检验中游干流控泄。",
    facts: ["设计情景 · 台风雨型"],
  },
  {
    id: "FC-DESIGN-150",
    name: "48h 双峰持续暴雨 150mm",
    kind: "design",
    year: "设计",
    hours: 48,
    peakAt: 0.62,
    double: true,
    dispatch: "current",
    typhoonId: "",
    rainKind: "design",
    startTime: "2026-12-10 15:00",
    totals: { QS: 150, STZ: 150, SL: 150, PL: 150 },
    desc: "48h 双峰持续暴雨 150mm，检验水库预泄腾库与滞洪区联合运用能力。",
    facts: ["设计情景 · 双峰雨型"],
  },
];

export const SCENARIOS: Scenario[] = [
  ...FORECAST_FALLBACK_SCENARIOS,
  ...HISTORICAL_SCENARIOS,
];

/** 从省水利厅实时快照提取各水库与断面的 T0 真实起调水位 */
export function extractRealtimeInitialLevels(
  rt?: RealtimeFeedSnapshot | null,
): Partial<Record<NodeKey, number>> {
  if (!rt) {
    return {
      QS: 23.88, STZ: 136.61, SL: 61.62, DHK: 47.31,
      PY: 1.46, YH: 3.36, CL: 4.04, PB: 4.12, HJ: 1.5,
      WJB: 4.15, DQJ: 1.21, OUT: 1.41, ZC: 2.1, DQ: 1.39,
    };
  }
  const init: Partial<Record<NodeKey, number>> = {};
  for (const k of ["QS", "STZ", "SL", "DHK"] as const) {
    const lv = rt.reservoirs[k]?.waterLevelM;
    if (lv != null && Number.isFinite(lv)) init[k] = lv;
  }
  for (const k of ["PY", "YH", "CL", "PB", "HJ", "WJB", "DQJ", "OUT", "ZC", "DQ"] as const) {
    const lv = rt.sections[k]?.waterLevelM;
    if (lv != null && Number.isFinite(lv)) init[k] = lv;
  }
  return init;
}

function cleanForecastName(id: string, raw: string): string {
  const fixed: Record<string, string> = {
    "FC-NORMAL-24H": "当前实时预报（24h）",
    "FC-SAMPLE-24H": "未来 24h 强降雨预报",
    "FC-SAMPLE-48H": "未来 48h 暴雨预报",
    "FC-SAMPLE-72H": "未来 72h 大暴雨预报",
  };
  if (fixed[id]) return fixed[id];
  return raw
    .replace(/（官方\s*5508\s*网格）/g, "")
    .replace(/（官方网格）/g, "")
    .replace(/（未来\s*\d+h\s*实况外延）/g, "")
    .replace(/演练包/g, "")
    .trim();
}

function toWholeHourMin(raw?: string): string {
  const clean = String(raw || "2026-12-10 15:00:00").trim().replace("T", " ");
  const m = clean.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{1,2})/);
  return m ? `${m[1]} ${m[2].padStart(2, "0")}:00` : "2026-12-10 15:00";
}

/** 将 V4 未来气象预报摘要包转换为仿真引擎 Scenario（自动锚定当前实时 T0 起调水位） */
export function forecastSummaryToScenario(
  fc: ForecastSummary,
  rt?: RealtimeFeedSnapshot | null,
): Scenario {
  const initLevels = extractRealtimeInitialLevels(rt);
  const obsBaseTime = toWholeHourMin(rt?.observedAt || fc.issuedAt);
  const kind: Scenario["kind"] =
    fc.category === "realtime-forecast"
      ? "realtime"
      : fc.category === "design-storm"
        ? "design"
        : "forecast";
  const rainKind: Scenario["rainKind"] =
    fc.category === "realtime-forecast"
      ? "realtime"
      : fc.category === "custom-forecast"
        ? "custom"
        : fc.category === "design-storm"
          ? "design"
          : "forecast";
  const hours = Math.max(6, fc.horizonHours || 24);
  const peakAt = Math.max(0.1, Math.min(0.95, (fc.peakHour || Math.round(hours * 0.5)) / hours));
  return {
    id: fc.forecastId,
    name: cleanForecastName(fc.forecastId, fc.name),
    kind,
    year: kind === "realtime" ? "实时" : kind === "design" ? "设计" : "预报",
    hours,
    peakAt,
    dispatch: "current",
    typhoonId: fc.overlays?.typhoonTrack?.typhoonId ?? "",
    rainKind,
    custom: fc.category === "custom-forecast",
    startTime: obsBaseTime,
    totals: {
      QS: fc.totals.QS,
      STZ: fc.totals.STZ,
      SL: fc.totals.SL,
      PL: fc.totals.PL,
    },
    subbasinHourly: {
      QS: fc.subbasinHourly.QS,
      STZ: fc.subbasinHourly.STZ,
      SL: fc.subbasinHourly.SL,
      PL: fc.subbasinHourly.PL,
    },
    initialLevels: initLevels,
    desc: fc.sourceNote || `未来 ${hours}h 预报过程（流域平均面雨量 ${fc.totals.basinMean.toFixed(1)}mm）。`,
    facts: [
      `起报基准 ${obsBaseTime}`,
      `历时 ${hours}h · 均值 ${fc.totals.basinMean.toFixed(1)}mm`,
    ],
  };
}

/** 将 V4 历史典型洪水归档摘要转换为仿真 Scenario */
export function historicalSummaryToScenario(ev: HistoricalEventSummary): Scenario {
  const existing = HISTORICAL_SCENARIOS.find((h) => h.id === ev.eventId);
  const pyTarget = ev.observedPeaks?.PY?.peakLevelM ?? existing?.target;
  return {
    id: ev.eventId,
    name: ev.name,
    kind: "history",
    year: String(ev.year),
    hours: ev.durationHours,
    peakAt: ev.peakAtRatio,
    double: ev.doublePeak,
    target: pyTarget,
    dispatch: `historical-${ev.year}`,
    typhoonId: ev.typhoonTrack?.typhoonId ?? existing?.typhoonId ?? "",
    rainKind: ev.rainKind === "meiyu" ? "meiyu" : "typhoon",
    startTime: (ev.startTime || existing?.startTime || `${ev.year}-08-08 08:00`).slice(0, 16),
    totals: {
      QS: ev.totals.QS,
      STZ: ev.totals.STZ,
      SL: ev.totals.SL,
      PL: ev.totals.PL,
    },
    desc: ev.summary,
    facts: ev.highlights?.length ? ev.highlights : existing?.facts ?? [],
  };
}

let custSeq = 0;

/** Build an ad-hoc rainfall scenario from operator inputs or LLM parameters (anchored on realtime initial levels). */
export function createCustomScenario(input: {
  name: string;
  hours: number;
  totals: Record<"QS" | "STZ" | "SL" | "PL", number>;
  peakAt?: number;
  double?: boolean;
  desc?: string;
  initialLevels?: Partial<Record<NodeKey, number>>;
  startTime?: string;
}): Scenario {
  custSeq++;
  const hours = Math.max(6, Math.min(120, Math.round(input.hours || 24)));
  const clampRain = (v: number) => Math.max(0, Math.min(800, Math.round(v * 10) / 10));
  const totals = {
    QS: clampRain(input.totals.QS),
    STZ: clampRain(input.totals.STZ),
    SL: clampRain(input.totals.SL),
    PL: clampRain(input.totals.PL),
  };
  const meanMm = (totals.QS + totals.STZ + totals.SL + totals.PL) / 4;
  return {
    id: `CUST-${Date.now().toString(36)}-${custSeq}`,
    name: input.name,
    kind: "forecast",
    year: "自定义",
    hours,
    peakAt: Math.max(0.25, Math.min(0.85, input.peakAt ?? 0.55)),
    double: Boolean(input.double),
    dispatch: "current",
    typhoonId: "",
    rainKind: "custom",
    custom: true,
    startTime: input.startTime ?? "2026-12-10 15:00",
    initialLevels: input.initialLevels ?? extractRealtimeInitialLevels(null),
    totals,
    desc:
      input.desc ??
      `基于当前实时水情起调的自定义预报暴雨：历时 ${hours}h，流域均值 ${meanMm.toFixed(0)}mm（青山 ${totals.QS} / 水涛庄 ${totals.STZ} / 四岭 ${totals.SL} / 平原 ${totals.PL} mm）。`,
    facts: [
      `自定义预报 · 历时 ${hours}h`,
      `南苕溪 ${totals.QS}mm · 平原 ${totals.PL}mm`,
    ],
  };
}

export function hyeto(sc: Scenario, sb: "QS" | "STZ" | "SL" | "PL"): number[] {
  const direct = sc.subbasinHourly?.[sb];
  if (direct && direct.length > 0) {
    if (direct.length === sc.hours) return direct.slice();
    if (direct.length > sc.hours) return direct.slice(0, sc.hours);
    return [...direct, ...new Array(sc.hours - direct.length).fill(0)];
  }
  const H = sc.hours, total = sc.totals[sb], tp = sc.peakAt * H;
  const a = sb === "PL" ? 2.6 : 2.1;
  const w: number[] = [];
  let sum = 0;
  for (let h = 0; h < H; h++) {
    const x = (h + 0.5) / tp;
    let v = Math.pow(x, a) * Math.exp(a * (1 - x));
    if (sc.double) v += 0.55 * Math.pow((h + 0.5) / (tp * 0.45), 2.2) * Math.exp(2.2 * (1 - (h + 0.5) / (tp * 0.45)));
    w.push(v); sum += v;
  }
  return w.map((v) => (v / (sum || 1)) * total);
}

export const SCHEME_PRESETS: Record<string, { name: string; desc: string; patch: Partial<SimParams> }> = {
  RULE: {
    name: "调令调度",
    desc: "严格遵循东苕溪防洪调度规程与现行调令规则运行，水库按汛限控泄，余杭超 7.40m 启南湖、瓶窑超 6.66m 启北湖分洪，德清大闸按规程开度下泄。",
    patch: { preRelease: 0, initDrop: 0, bhTrigger: 6.66, nhTrigger: 7.4, dqGate: 0.6 },
  },
  OPT: {
    name: "优化调度",
    desc: "以降低瓶窑洪峰水位与最小化流域出口流量为优化目标，联合寻优求解青山、四岭、水涛庄三库逐时控泄过程并联动全流域演进。",
    patch: { preRelease: 90, initDrop: 1.8, bhTrigger: 6.45, nhTrigger: 6.6, dqGate: 0.9 },
  },
  // 兼容旧标识符别名
  BASE: {
    name: "调令调度",
    desc: "严格遵循东苕溪防洪调度规程与现行调令规则运行，作为各调度方案评估的统一规则基准。",
    patch: { preRelease: 0, initDrop: 0, bhTrigger: 6.66, nhTrigger: 7.4, dqGate: 0.6 },
  },
};

export const DEFAULT_PARAMS: SimParams = {
  preRelease: 0, initDrop: 0, bhTrigger: 6.66, nhTrigger: 7.4, bhRate: 525, nhRate: 180, dqGate: 0.6,
};
