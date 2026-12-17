/**
 * 东苕溪流域数字孪生平台 V4.0 · 五大统一数据域 TypeScript 权威契约
 *
 * 与后端 `web-v4/server/schemas.py` 及静态快照 `public/data/v4/*` 100% 同构：
 * 1. 静态数字底座（Static Basin）
 * 2. 实时监测流（Realtime Feed）
 * 3. 未来气象预报流（Forecast Feed）
 * 4. 历史典型事件库（Historical Archive）
 * 5. 模型任务与方案包（Model Run & Scheme Package）
 */

export type SubbasinKey = "QS" | "STZ" | "SL" | "PL";

/** 全流域 16 个核心水文/工程计算节点标准唯一主键 */
export type CoreStationId =
  | "QS" | "STZ" | "SL" | "DHK"
  | "PY" | "YH" | "CL" | "PB" | "HJ" | "WJB" | "DQJ" | "OUT"
  | "BH" | "NH" | "ZC" | "DQ";

/** 机理模型可下发分时段开度控制的 5 座核心闸门标准主键（LS=洛舍大闸 30400170） */
export type ControllableGateId = "BH" | "NH" | "ZC" | "DQ" | "LS";

/** 实时监测态数据溯源标签 */
export type RealtimeSourceTag =
  | "observed"         // 省水利厅/实时水雨情库实测直采
  | "zq-derived"       // 由实测水位经平台 Z-Q 关系曲线反算
  | "routine-default"; // 省厅公开接口暂缺字段，采用非汛期常态工程默认值

/** 模型推演态数据溯源标签（严格对齐《待办1.md》2.3 节） */
export type SimulationSourceTag =
  | "real-mech"     // :10005 机理耦合模型实算直出
  | "real-ai"       // :10004 River-GFNO AI 模型实算直出
  | "mesh-derived"  // 由 322,176 二维三角网格水深提取/空间积分推导
  | "local-derived"; // 本地概化水文调洪模块耦合补算或断网兜底

export type DataSourceTag =
  | RealtimeSourceTag
  | SimulationSourceTag
  | "historical-reconstructed";

export const SOURCE_TAG_META: Record<
  DataSourceTag,
  { label: string; shortLabel: string; tone: "green" | "cyan" | "blue" | "amber" | "slate" }
> = {
  observed: { label: "省厅/数据库实测", shortLabel: "实测", tone: "green" },
  "zq-derived": { label: "实测水位 Z-Q 换算", shortLabel: "Z-Q换算", tone: "cyan" },
  "routine-default": { label: "常态工程默认值", shortLabel: "常态默认", tone: "slate" },
  "real-mech": { label: "机理耦合模型实算", shortLabel: "机理实算", tone: "blue" },
  "real-ai": { label: "River-GFNO AI实算", shortLabel: "AI实算", tone: "cyan" },
  "mesh-derived": { label: "32万二维网格提取", shortLabel: "网格提取", tone: "blue" },
  "local-derived": { label: "本地水文耦合推导", shortLabel: "耦合推导", tone: "amber" },
  "historical-reconstructed": { label: "历史场次重构归档", shortLabel: "历史归档", tone: "amber" },
};

// ============================================================================
// 域 1：静态数字底座（Static Basin）
// ============================================================================

export interface ZqPowerCurve {
  type: "power";
  /** 零流量基准水位 z0 (m)，满足 Z = z0 + a * (Q - baseflow)^b */
  z0: number;
  a: number;
  b: number;
  baseflowM3s?: number;
  calibrated: boolean;
}

export interface StationAliases {
  nodeKey?: CoreStationId;
  legacyCode?: string;
  hydroLegacyCode?: string;
  platformCode?: string;
  waterNowKey?: string;
  mechModelKey?: string;
  aiModelKey?: string;
}

export type StationCategory = "reservoir" | "section" | "gate" | "gate_detention";

export interface StationMasterRecord {
  stationId: string;
  name: string;
  category: StationCategory;
  isCoreNode: boolean;
  river: string;
  subbasin: SubbasinKey;
  county: string;
  lon: number;
  lat: number;
  thresholds: {
    floodLimit?: number | null;
    normal?: number | null;
    warn?: number | null;
    guar?: number | null;
    histMaxLevel?: number | null;
    histMaxFlow?: number | null;
  };
  reservoirSpec?: {
    totalCapacityWm3: number;
    surfaceAreaM2: number;
    maxDischargeM3s: number;
  };
  gateSpec?: {
    controllableInMech: boolean;
    holes?: number;
    maxOpeningM?: number;
    maxDischargeM3s?: number;
    detentionName?: string;
    detentionAreaKm2?: number;
    detentionCapacityWm3?: number;
    triggerPyLevelM?: number;
    triggerYhLevelM?: number;
    detentionPlatformCode?: string;
  };
  zqCurve?: ZqPowerCurve;
  aliases: StationAliases;
  modelCoverage: {
    mech: string;
    ai: string;
  };
}

export interface StationRegistry {
  schemaVersion: "4.0.0";
  generatedAt: string;
  elevationDatum: {
    current: string;
    datumOffsetM: number;
    pendingConfirmation: string;
  };
  coreNodeIds: CoreStationId[];
  mechControllableGateIds: ControllableGateId[];
  stationCount: number;
  rainStationCount: number;
  stations: StationMasterRecord[];
  /** 任意历史站码 / 省厅站码 / 模型键名 / 中文站名 -> 唯一标准 stationId 的 O(1) 映射表 */
  aliasLookup: Record<string, string>;
}

export interface RainStationRecord {
  stationId: string;
  platformCode: string;
  name: string;
  county: string;
  subbasin: SubbasinKey;
  lon: number;
  lat: number;
}

export interface RainGridMeta {
  schemaVersion: "4.0.0";
  gridId: "dongtiaoxi_001deg_v1";
  crs: "EPSG:4326";
  rows: 81;
  cols: 68;
  cellCount: 5508;
  originLon: number;
  originLat: number;
  dLon: number;
  dLat: number;
  cellSizeDeg: number;
  bbox: [number, number, number, number];
  subbasinOrder: SubbasinKey[];
  subbasinCenters: Record<SubbasinKey, [number, number]>;
  inBasinCellCount: number;
  inBasinIndices: number[];
  subbasinInBasinIndices: Record<SubbasinKey, number[]>;
  /** 长度为 5508，0=QS, 1=STZ, 2=SL, 3=PL */
  cellPrimaryZone: number[];
}

// ============================================================================
// 域 2：实时监测流（Realtime Feed）
// ============================================================================

export interface RealtimeReservoirState {
  stationId: string;
  name: string;
  online: boolean;
  reportedAt: string;
  waterLevelM: number | null;
  levelSource: RealtimeSourceTag;
  floodLimitLevelM: number | null;
  overLimitM: number | null;
  storageWm3: number | null;
  storageSource: RealtimeSourceTag;
  inflowM3s: number;
  inflowSource: RealtimeSourceTag;
  outflowM3s: number;
  outflowSource: RealtimeSourceTag;
}

export interface RealtimeSectionState {
  stationId: string;
  name: string;
  river: string;
  online: boolean;
  reportedAt: string;
  waterLevelM: number;
  levelSource: RealtimeSourceTag;
  flowM3s: number;
  flowSource: RealtimeSourceTag;
  warnLevelM: number | null;
  guarLevelM: number | null;
  marginToWarnM: number | null;
  alertStatus: "normal" | "warn" | "guar";
}

export interface RealtimeGateState {
  stationId: string;
  name: string;
  controllableInMech: boolean;
  online: boolean;
  reportedAt: string;
  waterLevelM: number | null;
  levelSource: RealtimeSourceTag;
  /** 滞洪区内河实时水位（如北湖滞洪区 63002701、南湖滞洪区 63002501） */
  interiorLevelM?: number | null;
  interiorLevelSource?: RealtimeSourceTag;
  status: "open" | "closed" | "partial";
  openingPct: number;
  openingM: number;
  dischargeM3s: number;
  gateSource: RealtimeSourceTag;
}

export interface RealtimeRainfallState {
  windowHours: number;
  source: RealtimeSourceTag;
  basinMeanMm: number;
  subbasinMeanMm: Record<SubbasinKey, number>;
  maxStation: {
    stationId: string;
    name: string;
    mm: number;
  };
  stationValues: Record<string, number>;
}

export interface RealtimeFeedSnapshot {
  schemaVersion: "4.0.0";
  observedAt: string;
  fetchedAt: string;
  provider: string;
  providerNote: string;
  refreshPolicy: "manual-only";
  summary: {
    onlineEngineeringCount: number;
    totalEngineeringCount: number;
    monitoredRainStationCount: number;
    rainingStationCount: number;
    warnStationCount: number;
    guarStationCount: number;
    reservoirOverLimitCount: number;
    overallStatus: "normal" | "warn" | "guar";
  };
  reservoirs: Record<string, RealtimeReservoirState>;
  sections: Record<string, RealtimeSectionState>;
  gates: Record<string, RealtimeGateState>;
  rainfall: RealtimeRainfallState;
}

// ============================================================================
// 域 3：未来气象预报流（Forecast Feed）
// ============================================================================

export interface CloudOverlayFrame {
  hour: number;
  timestamp?: string;
  imageUrl: string;
  bbox: [number, number, number, number];
}

export interface TyphoonTrackPoint {
  lon: number;
  lat: number;
  time: string;
  windScale: number;
}

export interface TyphoonTrack {
  typhoonId: string;
  name: string;
  landfall: string;
  landfallPoint: [number, number];
  trackPoints: TyphoonTrackPoint[];
}

export type ForecastCategory =
  | "realtime-forecast"
  | "drill-sample"
  | "design-storm"
  | "custom-forecast";

export type ForecastSourceType =
  | "cma-api"
  | "realtime-extrap"
  | "sample-pack"
  | "custom-interp";

export interface SubbasinHourlySeries {
  QS: number[];
  STZ: number[];
  SL: number[];
  PL: number[];
  basinMean: number[];
}

export interface SubbasinTotalsSummary {
  QS: number;
  STZ: number;
  SL: number;
  PL: number;
  basinMean: number;
}

export interface ForecastSummary {
  schemaVersion: "4.0.0";
  forecastId: string;
  name: string;
  category: ForecastCategory;
  isDefaultStartup: boolean;
  source: ForecastSourceType;
  sourceNote: string;
  issuedAt: string;
  endTime?: string;
  horizonHours: number;
  gridId: "dongtiaoxi_001deg_v1";
  subbasinHourly: SubbasinHourlySeries;
  totals: SubbasinTotalsSummary;
  peakHour: number;
  peakHourlyMm: number;
  defaultReservoirRelease?: {
    qingshan: number[];
    siling: number[];
    shuitaozhuang: number[];
  };
  overlays: {
    cloudFrames: CloudOverlayFrame[];
    typhoonTrack: TyphoonTrack | null;
  };
  gridSynthesisMode?: "idw-on-demand";
}

export interface ForecastFeedPackage extends ForecastSummary {
  /** H × 5508 二维格点降雨数组 (mm/h)，对齐 dongtiaoxi_001deg_v1 网格 */
  gridRainfall?: number[][];
}

export interface ForecastCatalog {
  schemaVersion: "4.0.0";
  defaultForecastId: string;
  gridId: "dongtiaoxi_001deg_v1";
  pendingApiNote: string;
  items: ForecastSummary[];
}

export interface CustomForecastInput {
  name?: string;
  issuedAt?: string;
  horizonHours: number;
  totals: Record<SubbasinKey, number>;
  peakAtRatio?: number;
  doublePeak?: boolean;
}

// ============================================================================
// 域 4：历史典型事件库（Historical Archive）
// ============================================================================

export interface HistoricalDispatchReview {
  keyActions: string;
  timingVerdict: string;
  score: number;
  improvementAdvice: string;
}

export interface HistoricalEventSummary {
  schemaVersion: "4.0.0";
  eventId: string;
  name: string;
  year: number;
  rainKind: "typhoon" | "meiyu";
  dataSource: "historical-reconstructed" | "observed";
  pendingRealArchiveNote?: string;
  startTime: string;
  durationHours: number;
  peakAtRatio: number;
  doublePeak: boolean;
  totals: SubbasinTotalsSummary;
  observedPeaks: Record<
    string,
    { stationId: string; name: string; peakLevelM: number; peakFlowM3s?: number; peakTime: string }
  >;
  summary: string;
  highlights: string[];
  dispatchReview: HistoricalDispatchReview;
  typhoonTrack: TyphoonTrack | null;
}

export interface HistoricalEventDetail extends HistoricalEventSummary {
  subbasinHourly: SubbasinHourlySeries;
  gridRainfall?: number[][];
}

export interface HistoricalArchiveIndex {
  schemaVersion: "4.0.0";
  isolationRule: string;
  evolutionTimeline: { year: number; text: string; tone: string }[];
  overallSummary: string;
  items: HistoricalEventSummary[];
}

// ============================================================================
// 域 5：模型任务与多方案推演包（Model Run & Scheme Package — 供待办 #4~#7 统一消费）
// ============================================================================

export type ModelEngineKind =
  | "ai-mode1"
  | "ai-mode2"
  | "ai-mode3"
  | "mech-mode1"
  | "mech-mode2"
  | "mech-mode3"
  | "mech-mode4"
  | "local-fast";

export interface GateControlSchedule {
  gateId: ControllableGateId;
  /** 机理接口编码：BH / NH / ZC / 30400169 / 30400170 */
  mechGateCode: string;
  /** 距起报时刻的秒数序列 */
  breakTimeSeconds: number[];
  /** 对应时刻开度比例 0~1 */
  openPercent: number[];
}

export interface ModelRunRequest {
  engine: ModelEngineKind;
  startTime: string;
  endTime: string;
  horizonHours: number;
  forecastId: string;
  gridId: "dongtiaoxi_001deg_v1";
  reservoirRelease: {
    QS: number[];
    STZ: number[];
    SL: number[];
    DHK?: number[];
  };
  gateControls?: GateControlSchedule[];
}

export interface ModelJobProgress {
  jobId: string;
  upstreamTaskId?: string;
  engine: ModelEngineKind;
  state: "queued" | "running" | "converting" | "succeeded" | "failed";
  progressPct: number;
  stageText: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

export interface ProvenancedNodeSeries {
  stationId: CoreStationId;
  name: string;
  waterLevelM: number[];
  levelSource: SimulationSourceTag;
  flowM3s: number[];
  flowSource: SimulationSourceTag;
  volumeWm3?: number[];
  volumeSource?: SimulationSourceTag;
}

export interface GateOperationSeries {
  gateId: ControllableGateId;
  name: string;
  stepMinutes: number;
  openingM: number[];
  openingPct: number[];
  dischargeM3s: number[];
  totalTransferredWm3: number;
  source: SimulationSourceTag;
}

export interface InundationFrame {
  hour: number;
  timestamp?: string;
  /** 后端由 322,176 网格光栅化产出的透明水深色斑 PNG/WebP 地址 */
  imageUrl: string | null;
  inundatedAreaKm2: number;
  maxDepthM: number;
  bhVolumeWm3: number;
  nhVolumeWm3: number;
  source: SimulationSourceTag;
}

export interface InundationPackage {
  schemaVersion: "4.0.0";
  meshCellCount: 322176;
  bbox: [number, number, number, number];
  colorStops: { minDepthM: number; rgba: [number, number, number, number] }[];
  frames: InundationFrame[];
}

export interface SchemeNarrative {
  /** 调度核心思路一句话定位 */
  strategyHeadline: string;
  /** 关键工程动作自然语言摘要 */
  engineeringActionsText: string;
  /** 削峰与减淹核心收益说明 */
  benefitsText: string;
  /** 潜在风险与滞洪代价提示 */
  riskAndCostText: string;
  /** 推荐适用情形 */
  applicableConditionText: string;
  generatedBy: "template" | "llm-enhanced";
}

export interface DispatchSchemePackage {
  schemeId: string;
  name: string;
  origin: "baseline" | "m3-optimal" | "preset-strategy" | "custom-whatif";
  engine: ModelEngineKind;
  horizonHours: number;
  narrative: SchemeNarrative;
  nodeSeries: Record<CoreStationId, ProvenancedNodeSeries>;
  gateOperations: Partial<Record<ControllableGateId, GateOperationSeries>>;
  inundation?: InundationPackage;
  summaryMetrics: {
    pyPeakLevelM: number;
    pyPeakFlowM3s: number;
    pyPeakHour: number;
    levelDropVsBaseM: number;
    peakFlowCutPct: number;
    maxInundatedAreaKm2: number;
    bhMaxVolumeWm3: number;
    nhMaxVolumeWm3: number;
  };
}
