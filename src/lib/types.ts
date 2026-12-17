export interface StationProps {
  code: string; name: string; type: string; lon: number; lat: number;
  county: string; river: string; warn: number | null; guar: number | null;
  flood_limit: number | null; normal: number | null; capacity: number | null; approx: boolean;
}
export type NodeKey =
  | "QS" | "STZ" | "SL" | "DHK"
  | "NH" | "YH" | "BH" | "PY" | "DQ" | "OUT"
  | "WJB" | "CL" | "PB" | "ZC" | "HJ" | "DQJ";
export interface SectionDef {
  key: NodeKey;
  name: string;
  river: string;
  warn: number;
  guar: number;
  authoritative?: boolean;
  lon: number;
  lat: number;
}
export type NodeSourceTag = "real-mech" | "real-ai" | "mesh-derived" | "local-derived";
export type RealEngineChoice = "mech" | "ai";

export interface NodeSeries {
  name: string;
  level: number[];
  flow: number[];
  vol?: number[];
  source?: NodeSourceTag;
}
export interface SimAlert { h: number; node: NodeKey; level: "warn" | "guar" | "info"; text: string; }
export interface SimMetrics {
  pyPeak: number; pyPeakH: number; yhPeak: number; dqPeak: number;
  basePyPeak: number; peakCutPct: number; inundKm2: number; baseInundKm2: number;
  depthM: number; baseDepthM: number; depthReduceM: number; levelDropM: number;
  bhVolWm3: number; nhVolWm3: number; rsvMax: Record<string, number>;
  earlyDQ: number;
}
export interface SimParams {
  preRelease: number; initDrop: number; bhTrigger: number; nhTrigger: number;
  bhRate: number; nhRate: number; dqGate: number;
}
export interface Scenario {
  id: string; name: string; kind: "history" | "design" | "realtime" | "forecast";
  year: string; hours: number; desc: string;
  totals: Record<"QS" | "STZ" | "SL" | "PL", number>;
  peakAt: number; double?: boolean; target?: number; dispatch: string;
  facts: string[];
  custom?: boolean;
  typhoonId?: string;
  rainKind?: "typhoon" | "meiyu" | "realtime" | "design" | "custom" | "forecast";
  startTime?: string;
  subbasinHourly?: Record<"QS" | "STZ" | "SL" | "PL", number[]>;
  initialLevels?: Partial<Record<NodeKey, number>>;
}
export type WorkflowStage = "live" | "meteo" | "history" | "warning" | "dispatch" | "order";
export type DispatchSubTab = "schemes" | "rules" | "twin3d";
export type DispatchAssetKey = "QS" | "STZ" | "SL" | "DHK" | "NH" | "BH" | "ZC" | "DQ" | "LS";
export type DispatchRuleAction = "release_flow" | "pre_drop" | "gate_open" | "divert_trigger";

export interface DispatchRule {
  id: string;
  asset: DispatchAssetKey;
  assetName: string;
  action: DispatchRuleAction;
  value: number;
  unit: string;
  startHour: number;
  endHour: number;
  note: string;
  enabled?: boolean;
  source: "preset" | "manual" | "agent";
}

export interface SavedCustomScheme {
  id: string;
  name: string;
  desc: string;
  params: SimParams;
  rules: DispatchRule[];
  createdAt: string;
  updatedAt: string;
}

export interface CompareSchemeEntry {
  id: string;
  name: string;
  shortTag: string;
  color: string;
  isReal: boolean;
  result: SimResult;
}

export interface SafetyItem {
  node: NodeKey;
  name: string;
  kind: "section" | "reservoir" | "detention";
  severity: "guar" | "warn" | "safe";
  peak: number;
  peakHour: number;
  threshold: number;
  thresholdLabel: "保证" | "警戒" | "汛限";
  exceed: number;
  basePeak: number;
  deltaVsBase: number;
  advice: string;
}

export interface SafetyCheckCard {
  ok: boolean;
  status: "safe" | "warn" | "danger";
  label: string;
  valueText: string;
  detail: string;
}

export interface SafetyAudit {
  overall: "danger" | "warn" | "safe";
  headline: string;
  guarCount: number;
  warnCount: number;
  rsvOverCount: number;
  items: SafetyItem[];
  checks: {
    reservoir: SafetyCheckCard;
    mainstem: SafetyCheckCard;
    detention: SafetyCheckCard;
    plain: SafetyCheckCard;
  };
}

export interface GateOpSummary {
  gateId: string;
  stepMinutes: number;
  hourlyOpeningM: number[];
  hourlyDischargeM3s: number[];
  peakDischargeM3s: number;
  maxOpeningM: number;
  totalTransferredWm3: number;
  source?: NodeSourceTag;
}

export interface CulvertOpSummary {
  gateId: string;
  mechCode: string;
  transferredWm3: number;
  maxFlowM3s: number;
  status: string;
  source?: NodeSourceTag;
}

export interface InundationDepthStop {
  minDepthM: number;
  maxDepthM?: number;
  label: string;
  shortLabel?: string;
  color: string;
  rgba: number[];
}

export interface InundationHourlyStat {
  hour: number;
  frameFile?: string;
  imageUrl?: string | null;
  wetCells: number;
  inundatedAreaKm2: number;
  maxDepthM: number;
  nhVolumeWm3?: number;
  bhVolumeWm3?: number;
}

export interface RealInundationStats {
  rasterVersion?: number;
  taskId?: string;
  source?: NodeSourceTag;
  wetCells: number;
  peakWetCells?: number;
  totalCells: number;
  totalMeshAreaKm2?: number;
  perennialChannelCells?: number;
  deductedChannel?: boolean;
  width?: number;
  height?: number;
  bbox?: [number, number, number, number];
  colorStops?: InundationDepthStop[];
  maxDepthM: number;
  estAreaKm2: number;
  peakAreaKm2?: number;
  peakAreaHour?: number;
  maxNhVolumeWm3?: number;
  maxBhVolumeWm3?: number;
  hmaxImageUrl?: string;
  probeUrl?: string;
  manifestUrl?: string;
  cachedZipFile?: string;
  cachedNcFile?: string;
  hourlyFrames?: InundationHourlyStat[];
}

export interface InundationProbePack {
  schemaVersion: string;
  taskId: string;
  cols: number;
  rows: number;
  bbox: [number, number, number, number];
  hours: number;
  deductedChannel: boolean;
  wetProbeCount: number;
  projection?: "mercator";
  /** 精细图层使用像素 → 三角单元，旧包直接以像素为键。 */
  pixelCells?: Record<string, number>;
  /** [hmaxCm, peakHour, ...hourlyDepthCm] */
  cells: Record<string, number[]>;
}

export interface RealModelMeta {
  source: NodeSourceTag;
  originKind: "precomputed" | "live-cache" | "live-remote" | "local-fast";
  engine: RealEngineChoice | "local";
  taskId: string;
  serviceUrl: string;
  startTime: string;
  endTime: string;
  forecastHours: number;
  realNodes: NodeKey[];
  derivedNodes: NodeKey[];
  gateOperations?: Record<string, GateOpSummary>;
  culvertSummary?: Record<string, CulvertOpSummary>;
  inundationStats?: RealInundationStats;
  surfaceForecast?: unknown;
  computedAt: string;
  elapsedSeconds?: number;
  notes: string[];
}

export interface ModelJobState {
  status: "idle" | "submitting" | "running" | "fetching" | "ready" | "error";
  engine: RealEngineChoice;
  modeLabel: string;
  taskId: string;
  progress: number;
  stage: string;
  startedAt: number;
  elapsedSec: number;
  error: string;
  contextLabel?: string;
  schemeKey?: string;
  schemeName?: string;
  subModels?: Record<string, unknown>;
}

export interface PrecomputedEngineEntry {
  ready: boolean;
  taskId?: string;
  computedAt?: string;
  horizonHours?: number;
  startTime?: string;
  endTime?: string;
}

export interface PrecomputedManifest {
  schemaVersion: string;
  updatedAt: string;
  policyNote?: string;
  scenarios: Record<
    string,
    {
      scenarioId: string;
      engines: Partial<Record<RealEngineChoice, PrecomputedEngineEntry>>;
    }
  >;
}

export interface SimResult {
  hours: number; scenarioId: string; model: "physical" | "ai";
  series: Record<NodeKey, NodeSeries>;
  baseSeries: Record<NodeKey, NodeSeries>;
  alerts: SimAlert[]; metrics: SimMetrics; baseMetrics: SimMetrics;
  audit: SafetyAudit; baseAudit: SafetyAudit;
  appliedRules: DispatchRule[];
  calib: number;
  realMeta?: RealModelMeta;
}
export type AgentRole = "coordinator" | "meteo" | "hydro" | "dispatch" | "doc";
export type CanvasMode = "twin" | "meteo" | "hub3d" | "graph";
export type GenUiWidgetKey =
  | "basin_brief" | "qpf" | "typhoon" | "storm" | "flood_compare"
  | "alerts" | "assets" | "detention" | "model_cmp" | "schemes"
  | "params" | "gates" | "order" | "rain" | "scenario" | "history";

export interface HitlProposal {
  id: string;
  title: string;
  summary: string;
  agent: AgentRole;
  metrics: [string, string, string][];
  applyAction: string;
  revertAction?: string;
  status?: "pending" | "applied" | "dismissed";
}

export interface PendingAgentModelTask {
  kind: "baseline" | "dispatch_scheme" | "dispatch_current" | "dispatch_batch" | "choreo";
  scenarioId: string;
  isHistory?: boolean;
  targetStep?: WorkflowStage;
  schemeKey?: string;
  schemeKeys?: string[];
  toOrder?: boolean;
  useM3Optimal?: boolean;
  force?: boolean;
  summary: string;
}

export interface EnginePickProposal {
  id: string;
  title: string;
  targetLabel: string;
  detail?: string;
  hasGateHint?: boolean;
  precomputedEngines?: Partial<Record<RealEngineChoice, boolean>>;
  task: PendingAgentModelTask;
  status: "pending" | "running" | "done" | "cancelled" | "superseded" | "error";
  chosenEngine?: RealEngineChoice;
  errorText?: string;
}

export interface AgentTraceStep {
  agent: AgentRole;
  step: string;
}

export interface ActionItem {
  label: string;
  act: string;
  tone?: "primary" | "cyan" | "green" | "amber" | "ghost";
}

export type Block =
  | { t: "text"; md: string }
  | { t: "card"; title: string; rows: [string, string][]; tone?: string }
  | { t: "chart"; kind: "hydro" | "rain"; node?: string; title: string }
  | { t: "table"; title: string; head: string[]; rows: string[][] }
  | { t: "actions"; items: ActionItem[] }
  | { t: "timeline"; title: string; items: { tm: string; text: string; tone?: string }[] }
  | { t: "hitl"; proposal: HitlProposal }
  | { t: "engine_pick"; proposal: EnginePickProposal };

export interface AgentMsg {
  id: number;
  role: "user" | "agent";
  blocks: Block[];
  thinking?: string[];
  agent?: AgentRole;
  trace?: AgentTraceStep[];
  anchor?: string;
  ts: string;
}