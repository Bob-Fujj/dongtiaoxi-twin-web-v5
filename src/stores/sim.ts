import { defineStore } from "pinia";
import { runSim, NODE_NAME, buildSafetyAudit } from "../lib/sim";
import {
  FORECAST_FALLBACK_SCENARIOS,
  HISTORICAL_SCENARIOS,
  SCHEME_PRESETS,
  DEFAULT_PARAMS,
  extractRealtimeInitialLevels,
  forecastSummaryToScenario,
  historicalSummaryToScenario,
} from "../lib/scenarios";
import {
  COMPARE_COLORS,
  generateNextCustomSchemeName,
  getSchemeProfile,
  isOptSchemeKey,
  isRuleBaselineKey,
  normalizeSchemeKey,
} from "../lib/dispatchSchemes";
import {
  executeBClassModelRun,
  hasGateInterventionInConfig,
  loadPrecomputedManifest,
  loadPrecomputedSimResult,
  snapAiHours,
} from "../lib/realModelV4";
import { probeUpstreamModelServices, type UpstreamProbeResult } from "../adapters/modelAdapter";
import { useMet } from "./met";
import { useDataV4 } from "./dataV4";
import type {
  CompareSchemeEntry,
  DispatchRule,
  ModelJobState,
  NodeKey,
  PrecomputedManifest,
  RealEngineChoice,
  SafetyAudit,
  SavedCustomScheme,
  Scenario,
  SimParams,
  SimResult,
} from "../lib/types";

const SAVED_SCHEMES_KEY = "dtx-v5-saved-custom-schemes";

function loadSavedCustomSchemes(): SavedCustomScheme[] {
  try {
    const raw = localStorage.getItem(SAVED_SCHEMES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x) => x && typeof x.id === "string" && typeof x.name === "string");
  } catch {
    return [];
  }
}

function persistSavedCustomSchemes(list: SavedCustomScheme[]): void {
  try {
    localStorage.setItem(SAVED_SCHEMES_KEY, JSON.stringify(list));
  } catch {
    /* ignore quota errors */
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
// 只限制自动播放跨整点；拖动时间轴、切换任务不等待前一帧。
const pendingFrames = new Set<symbol>();
export function holdPlaybackFrame() {
  const token = Symbol();
  pendingFrames.add(token);
  const release = () => {
    clearTimeout(timeout);
    pendingFrames.delete(token);
  };
  // 网络或 WebGL 上下文失效时，不能让整个工作台永久停播。
  const timeout = setTimeout(release, 5000);
  return release;
}

let jobElapsedTimer: ReturnType<typeof setInterval> | null = null;
let activeJobCtrl: AbortController | null = null;
let ruleSeq = 0;
const localSchemeCache = new Map<string, Record<string, SimResult>>();

const LEGACY_ID_MAP: Record<string, string> = {
  "RT-NOW": "FC-NORMAL-24H",
  "DES-50": "FC-DESIGN-50",
  "DES-100": "FC-DESIGN-100",
  "DES-150": "FC-DESIGN-150",
};

export interface SchemeDelta {
  text: string;
  pyPeak: [number, number];
  cut: [number, number];
  inund: [number, number];
  dqFlow: [number, number];
  outLevel: [number, number];
}

function idleJob(engine: RealEngineChoice = "ai"): ModelJobState {
  return {
    status: "idle",
    engine,
    modeLabel: "",
    taskId: "",
    progress: 0,
    stage: "",
    startedAt: 0,
    elapsedSec: 0,
    error: "",
  };
}

function interp(s: { result: SimResult | null; hour: number }, k: NodeKey): { level: number; flow: number; vol: number } {
  const r = s.result;
  if (!r) return { level: 0, flow: 0, vol: 0 };
  const ser = r.series[k];
  const i = Math.min(ser.level.length - 1, Math.floor(s.hour));
  const j = Math.min(ser.level.length - 1, i + 1);
  const t = s.hour - i;
  const mix = (a: number[]) => a[i] + (a[j] - a[i]) * t;
  return { level: mix(ser.level), flow: mix(ser.flow), vol: ser.vol ? mix(ser.vol) : 0 };
}

export const useSim = defineStore("sim", {
  state: () => ({
    scenarioId: "FC-NORMAL-24H",
    customScenarios: [] as Scenario[],
    /** 用户在模型选择小组件中选定的计算引擎（"mech" 机理耦合 | "ai" AI 大模型） */
    selectedEngine: "mech" as RealEngineChoice,
    model: "physical" as "physical" | "ai",
    schemeKey: "RULE",
    params: { ...DEFAULT_PARAMS } as SimParams,
    dispatchRules: [] as DispatchRule[],
    /** 已保存的自定义调度方案库（持久化至 localStorage，存放于方案池中） */
    savedCustomSchemes: loadSavedCustomSchemes() as SavedCustomScheme[],
    /** 多方案对比篮：已加入对比的方案 key（最多 4 个）与对比视图开关 */
    compareSchemeIds: [] as string[],
    compareViewActive: false,
    /** 自定义方案草稿参数与指令 */
    customDraftParams: { ...DEFAULT_PARAMS } as SimParams,
    customDraftRules: [] as DispatchRule[],
    /** 当前情景/工程修改后是否尚未提交真实模型计算（待现场实算态） */
    pendingRealCalc: false,
    result: null as SimResult | null,
    precomputedManifest: null as PrecomputedManifest | null,
    upstreamHealth: null as UpstreamProbeResult | null,
    job: idleJob("mech") as ModelJobState,
    /** 按 `${scenarioId}|${engine}` 存储已获取的真实模型基线（供调度推演对比） */
    realBaselineMap: {} as Record<string, SimResult>,
    /** 按 `${scenarioId}|${engine}|${schemeKey}` 存储调度推演 B 类现场请求的多方案实算结果 */
    realSchemesMap: {} as Record<string, SimResult>,
    hour: 0,
    playing: false,
    speed: 6,
    /** 跨页共享二维淹没展示模式（预警 / 调度 / 复盘保持一致，避免切页 HUD 弹跳） */
    inundMode: "hourly" as "all" | "hourly" | "hmax",
    interjects: [] as { h: number; text: string }[],
    lastDelta: null as SchemeDelta | null,
    resultsTick: 0,
    selectedSection: "PY" as NodeKey,
    focusCoords: null as { lon: number; lat: number; zoom?: number; ts: number } | null,
  }),
  getters: {
    /** 纯未来气象预报列表（含自定义暴雨，绝不混入历史典型洪水） */
    forecastScenarios(s): Scenario[] {
      const dataV4 = useDataV4();
      const rt = dataV4.realtime;
      const init = extractRealtimeInitialLevels(rt);
      const rawObs = (rt?.observedAt || "2026-12-10 15:00:00").trim();
      const baseTm = `${rawObs.slice(0, 13)}:00`;
      const baseList = dataV4.forecastCatalog?.items?.length
        ? dataV4.forecastCatalog.items.map((fc) => forecastSummaryToScenario(fc, rt))
        : FORECAST_FALLBACK_SCENARIOS.map((sc) => ({
            ...sc,
            startTime: baseTm,
            initialLevels: init,
          }));
      const customs = s.customScenarios.map((c) => ({
        ...c,
        startTime: c.startTime ?? baseTm,
        initialLevels: c.initialLevels ?? init,
      }));
      return [...customs, ...baseList];
    },
    /** 独立历史典型事件列表（仅在「历史典型事件复盘」按需呈现） */
    historicalScenarios(): Scenario[] {
      const dataV4 = useDataV4();
      if (dataV4.historicalCatalog?.items?.length) {
        return dataV4.historicalCatalog.items.map((ev) => historicalSummaryToScenario(ev));
      }
      return HISTORICAL_SCENARIOS;
    },
    allScenarios(): Scenario[] {
      return [...this.forecastScenarios, ...this.historicalScenarios];
    },
    scenario(): Scenario {
      return this.allScenarios.find((x) => x.id === this.scenarioId) ?? this.forecastScenarios[0];
    },
    isHistorical(): boolean {
      return this.scenario.kind === "history";
    },
    isBaselineOnly: (s) =>
      isRuleBaselineKey(s.schemeKey) && s.dispatchRules.filter((r) => r.enabled !== false).length === 0,
    isJobRunning: (s) =>
      s.job.status === "submitting" || s.job.status === "running" || s.job.status === "fetching",
    isRealResult: (s) =>
      s.result?.realMeta?.source === "real-ai" || s.result?.realMeta?.source === "real-mech",
    hasGateChanges: (s) => hasGateInterventionInConfig(s.params, s.dispatchRules),
    aiSnappedHours(): 24 | 48 | 72 {
      return snapAiHours(this.scenario.hours);
    },
    resultSourceBadge(s): { label: string; tone: "green" | "cyan" | "amber"; detail: string } {
      const rm = s.result?.realMeta;
      if (!rm || rm.source === "local-derived") {
        return {
          label: "快速预览",
          tone: "amber",
          detail: "点击启动计算可获取模型精确结果",
        };
      }
      const engName = rm.source === "real-mech" ? "机理耦合模型" : "AI 模型";
      return {
        label: engName,
        tone: rm.source === "real-mech" ? "green" : "cyan",
        detail: `${rm.startTime.slice(5, 16)} (${rm.forecastHours}h)`,
      };
    },
    schemeName: (s) => {
      if (isRuleBaselineKey(s.schemeKey)) return "调令调度";
      if (isOptSchemeKey(s.schemeKey)) return "优化调度";
      const saved = s.savedCustomSchemes.find((c) => c.id === s.schemeKey);
      if (saved) return saved.name;
      if (s.schemeKey === "CUSTOM") {
        const activeCnt = s.dispatchRules.filter((r) => r.enabled !== false).length;
        return activeCnt ? `自定义调度（${activeCnt}条）` : "自定义调度";
      }
      return SCHEME_PRESETS[s.schemeKey]?.name ?? s.schemeKey;
    },
    safetyAudit(): SafetyAudit {
      if (this.result?.audit) return this.result.audit;
      const r = runSim(this.scenario, this.model, this.params, this.dispatchRules);
      return r.audit ?? buildSafetyAudit(r.series, r.baseSeries, r.metrics);
    },
    baseSafetyAudit(): SafetyAudit {
      if (this.result?.baseAudit) return this.result.baseAudit;
      const r = runSim(this.scenario, this.model, DEFAULT_PARAMS, []);
      return r.baseAudit;
    },
    hours: (s) => s.result?.hours ?? 24,
    hourInt: (s) => Math.floor(s.hour),
    progress: (s) => (s.result ? s.hour / s.result.hours : 0),
    stage(): number {
      const z = interp(this, "PY").level;
      return Math.max(0, Math.min(1, (z - 5.66) / 2.03));
    },
    activeAlerts: (s) => (s.result ? s.result.alerts.filter((a) => a.h <= s.hour) : []),
    reachFlows(): { south: number; middle: number; north: number; main: number; dq: number } {
      return {
        south: interp(this, "YH").flow,
        middle: interp(this, "STZ").flow + 12,
        north: interp(this, "SL").flow + 10,
        main: interp(this, "PY").flow,
        dq: interp(this, "DQ").flow,
      };
    },
  },
  actions: {
    cur(k: NodeKey): { level: number; flow: number; vol: number } {
      return interp(this, k);
    },
    /** 判断某情景 + 引擎是否属于已落盘就绪的 A 类后台预存（实时仅 FC-NORMAL-24H，历史为 HIS-*） */
    isPrecomputedReady(scenarioId: string, engine: RealEngineChoice): boolean {
      const isAClassCandidate = scenarioId === "FC-NORMAL-24H" || scenarioId.startsWith("HIS-");
      if (!isAClassCandidate) return false;
      return Boolean(this.precomputedManifest?.scenarios?.[scenarioId]?.engines?.[engine]?.ready);
    },
    async refreshPrecomputedManifest(force = false) {
      this.precomputedManifest = await loadPrecomputedManifest(force);
    },
    async probeModelHealth() {
      this.upstreamHealth = await probeUpstreamModelServices();
      return this.upstreamHealth;
    },
    computeLocalPreview(keepHour = false) {
      const h = this.hour;
      const local = runSim(this.scenario, this.model, this.params, this.dispatchRules);
      const realBase = this.realBaselineMap[`${this.scenarioId}|${this.selectedEngine}`];
      if (realBase && realBase.hours === local.hours && !this.isBaselineOnly) {
        local.baseSeries = realBase.series;
        local.baseMetrics = realBase.metrics;
        local.baseAudit = realBase.audit;
      }
      this.result = local;
      this.hour = keepHour ? Math.min(h, this.result.hours) : 0;
      localSchemeCache.clear();
    },
    async boot() {
      const dataV4 = useDataV4();
      this.scenarioId = dataV4.forecastCatalog?.defaultForecastId || "FC-NORMAL-24H";
      this.computeLocalPreview(false);

      const met = useMet();
      const sc = this.scenario;
      met.typhoon = sc.typhoonId ?? "";
      met.layers.typhoon = Boolean(sc.typhoonId);

      await this.refreshPrecomputedManifest();
      // 默认加载 FC-NORMAL-24H 后台预存成果（优先 selectedEngine，若未落盘则回退已就绪引擎）
      if (this.isPrecomputedReady(this.scenarioId, this.selectedEngine)) {
        const pre = await loadPrecomputedSimResult(this.scenario, this.selectedEngine);
        if (pre) {
          this.result = pre;
          this.realBaselineMap[`${this.scenarioId}|${this.selectedEngine}`] = pre;
          this.pendingRealCalc = false;
        }
      } else {
        const alt: RealEngineChoice = this.selectedEngine === "mech" ? "ai" : "mech";
        if (this.isPrecomputedReady(this.scenarioId, alt)) {
          this.selectedEngine = alt;
          this.model = alt === "ai" ? "ai" : "physical";
          const pre = await loadPrecomputedSimResult(this.scenario, alt);
          if (pre) {
            this.result = pre;
            this.realBaselineMap[`${this.scenarioId}|${alt}`] = pre;
            this.pendingRealCalc = false;
          }
        }
      }

      if (!timer) {
        timer = setInterval(() => {
          if (!this.playing || !this.result || document.hidden) return;
          const next = Math.min(this.result.hours, this.hour + this.speed * 0.125);
          if (pendingFrames.size && Math.floor(next) !== Math.floor(this.hour)) return;
          this.hour = next;
          if (this.hour >= this.result.hours) this.playing = false;
        }, 125);
      }
    },
    setEngineChoice(eng: RealEngineChoice) {
      this.selectedEngine = eng;
      this.model = eng === "ai" ? "ai" : "physical";
      // 若已有该情景+引擎的实算缓存，直接切换展示；否则标为待启动计算并刷新本地预览
      const schemeSlot = `${this.scenarioId}|${eng}|${this.schemeKey}`;
      const baseSlot = `${this.scenarioId}|${eng}`;
      if (this.isBaselineOnly && this.realBaselineMap[baseSlot]) {
        this.result = this.realBaselineMap[baseSlot];
        this.pendingRealCalc = false;
        this.resultsTick++;
        return;
      }
      if (!this.isBaselineOnly && this.realSchemesMap[schemeSlot]) {
        this.result = this.realSchemesMap[schemeSlot];
        this.pendingRealCalc = false;
        this.resultsTick++;
        return;
      }
      if (this.isBaselineOnly && this.isPrecomputedReady(this.scenarioId, eng)) {
        void loadPrecomputedSimResult(this.scenario, eng).then((pre) => {
          if (pre && this.selectedEngine === eng && this.isBaselineOnly) {
            this.realBaselineMap[baseSlot] = pre;
            this.result = pre;
            this.pendingRealCalc = false;
            this.resultsTick++;
          }
        });
        return;
      }
      this.pendingRealCalc = true;
      this.computeLocalPreview(true);
      this.resultsTick++;
    },
    setScenario(id: string) {
      const normalized = LEGACY_ID_MAP[id] ?? id;
      this.cancelModelJob();
      this.scenarioId = normalized;
      this.playing = false;
      this.lastDelta = null;
      this.schemeKey = "RULE";
      this.params = { ...DEFAULT_PARAMS };
      this.dispatchRules = [];
      this.customDraftParams = { ...DEFAULT_PARAMS };
      this.customDraftRules = [];
      this.compareViewActive = false;
      const met = useMet();
      const sc = this.scenario;
      met.typhoon = sc.typhoonId ?? "";
      met.layers.typhoon = Boolean(sc.typhoonId);
      met.fh = Math.min(12, Math.floor(sc.hours * 0.35));

      const baseSlot = `${this.scenarioId}|${this.selectedEngine}`;
      if (this.realBaselineMap[baseSlot]) {
        this.result = this.realBaselineMap[baseSlot];
        this.hour = 0;
        this.pendingRealCalc = false;
      } else if (this.isPrecomputedReady(this.scenarioId, this.selectedEngine)) {
        this.computeLocalPreview(false);
        this.pendingRealCalc = false;
        void loadPrecomputedSimResult(sc, this.selectedEngine).then((pre) => {
          if (pre && this.scenarioId === sc.id && this.isBaselineOnly) {
            this.realBaselineMap[baseSlot] = pre;
            this.result = pre;
            this.resultsTick++;
          }
        });
      } else {
        this.computeLocalPreview(false);
        this.pendingRealCalc = true;
      }
      this.resultsTick++;
    },
    resetToRealtime() {
      const dataV4 = useDataV4();
      const defId = dataV4.forecastCatalog?.defaultForecastId || "FC-NORMAL-24H";
      this.setScenario(defId);
    },
    addCustomScenario(sc: Scenario) {
      const dataV4 = useDataV4();
      const rt = dataV4.realtime;
      const enriched: Scenario = {
        ...sc,
        initialLevels: sc.initialLevels ?? extractRealtimeInitialLevels(rt),
        startTime: sc.startTime ?? `${(rt?.observedAt || "2026-12-10 15:00:00").slice(0, 13)}:00`,
      };
      this.customScenarios = [enriched, ...this.customScenarios.filter((x) => x.id !== enriched.id)].slice(0, 8);
      this.setScenario(enriched.id);
    },
    cancelModelJob() {
      if (activeJobCtrl) {
        activeJobCtrl.abort();
        activeJobCtrl = null;
      }
      if (jobElapsedTimer) {
        clearInterval(jobElapsedTimer);
        jobElapsedTimer = null;
      }
      this.job = idleJob(this.selectedEngine);
    },
    /**
     * 核心跨页过渡动作（气象预报 / 历史复盘 -> 洪水预警）：
     * - 若命中 A 类后台预存（FC-NORMAL-24H 或已预跑的 HIS-*），直接秒取预存结果；
     * - 否则自动发起 B 类远端模型异步任务并驱动进度条。
     */
    async executeBaselineForWarning(opts?: {
      engine?: RealEngineChoice;
      forceRemote?: boolean;
    }): Promise<{ mode: "precomputed" | "remote" | "aborted" | "error"; result: SimResult | null }> {
      const eng = opts?.engine ?? this.selectedEngine;
      this.selectedEngine = eng;
      this.model = eng === "ai" ? "ai" : "physical";
      this.schemeKey = "RULE";
      this.params = { ...DEFAULT_PARAMS };
      this.dispatchRules = [];

      const sc = this.scenario;
      const baseSlot = `${sc.id}|${eng}`;

      if (!opts?.forceRemote && this.realBaselineMap[baseSlot]) {
        this.result = this.realBaselineMap[baseSlot];
        this.pendingRealCalc = false;
        this.job = {
          ...idleJob(eng),
          status: "ready",
          taskId: this.result.realMeta?.taskId ?? "",
          progress: 100,
          stage: "已加载预存/缓存实算结果",
        };
        this.resultsTick++;
        return { mode: "precomputed", result: this.result };
      }

      if (!opts?.forceRemote && this.isPrecomputedReady(sc.id, eng)) {
        const pre = await loadPrecomputedSimResult(sc, eng);
        if (pre) {
          this.realBaselineMap[baseSlot] = pre;
          this.result = pre;
          this.pendingRealCalc = false;
          this.job = {
            ...idleJob(eng),
            status: "ready",
            taskId: pre.realMeta?.taskId ?? "",
            progress: 100,
            stage: "已加载后台预存实算结果",
          };
          this.resultsTick++;
          return { mode: "precomputed", result: pre };
        }
      }

      const res = await this.runLiveModelJob({
        engine: eng,
        force: opts?.forceRemote,
        contextLabel: `「${sc.name}」洪水预警基线计算`,
      });
      if (!res) {
        return { mode: this.job.status === "error" ? "error" : "aborted", result: this.result };
      }
      this.realBaselineMap[baseSlot] = res;
      return { mode: "remote", result: res };
    },
    /**
     * B 类现场异步调用远端真实模型（供跨页洪水预警计算、调度推演自定义指令计算及智能体实时调用）
     */
    async runLiveModelJob(opts?: {
      engine?: RealEngineChoice;
      force?: boolean;
      useM3Optimal?: boolean;
      contextLabel?: string;
    }): Promise<SimResult | null> {
      const eng = opts?.engine ?? this.selectedEngine;
      this.selectedEngine = eng;
      this.model = eng === "ai" ? "ai" : "physical";

      const sc = this.scenario;
      const paramsSnap: SimParams = { ...this.params };
      const rulesSnap: DispatchRule[] = this.dispatchRules.map((r) => ({ ...r }));
      const schemeSnap = opts?.useM3Optimal ? "OPT" : normalizeSchemeKey(this.schemeKey);
      if (opts?.useM3Optimal) {
        this.schemeKey = "OPT";
      }

      if (activeJobCtrl) activeJobCtrl.abort();
      const ctrl = new AbortController();
      activeJobCtrl = ctrl;

      if (jobElapsedTimer) clearInterval(jobElapsedTimer);
      const startedAt = Date.now();
      this.job = {
        status: "submitting",
        engine: eng,
        modeLabel: eng === "ai" ? "AI 大模型 (River-GFNO)" : "机理耦合模型 (SWMM-ANUGA)",
        taskId: "",
        progress: 2,
        stage: "准备降雨网格与工程调度边界…",
        startedAt,
        elapsedSec: 0,
        error: "",
        contextLabel: opts?.contextLabel || `「${sc.name}」模型实算`,
      };
      jobElapsedTimer = setInterval(() => {
        this.job.elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
      }, 1000);

      const baseSlot = `${sc.id}|${eng}`;
      const baseSeriesOverride = !this.isBaselineOnly ? this.realBaselineMap[baseSlot]?.series : undefined;

      try {
        const before = this.result;
        const merged = await executeBClassModelRun({
          sc,
          engine: eng,
          params: paramsSnap,
          dispatchRules: rulesSnap,
          force: opts?.force,
          useM3OptimalRelease: opts?.useM3Optimal,
          baseSeriesOverride,
          signal: ctrl.signal,
          onProgress: (patch) => {
            if (activeJobCtrl !== ctrl) return;
            this.job = {
              ...this.job,
              ...patch,
              elapsedSec: Math.floor((Date.now() - startedAt) / 1000),
            };
          },
        });

        if (activeJobCtrl !== ctrl) return null;

        this.result = merged;
        this.pendingRealCalc = false;
        if (isRuleBaselineKey(schemeSnap) && rulesSnap.filter((r) => r.enabled !== false).length === 0) {
          this.realBaselineMap[baseSlot] = merged;
        }
        this.realSchemesMap[`${sc.id}|${eng}|${schemeSnap}`] = merged;
        this.markDelta(before, `${eng === "ai" ? "AI大模型" : "机理模型"}实算完成`);
        return merged;
      } catch (err: any) {
        if (err?.name === "AbortError" || ctrl.signal.aborted) {
          if (activeJobCtrl === ctrl) {
            this.job = idleJob(eng);
          }
          return null;
        }
        const msg = err?.message || String(err);
        this.job = {
          ...this.job,
          status: "error",
          error: msg,
          stage: `远端模型异常（已保留本地预览）：${msg}`,
        };
        return null;
      } finally {
        if (activeJobCtrl === ctrl) {
          activeJobCtrl = null;
          if (jobElapsedTimer) {
            clearInterval(jobElapsedTimer);
            jobElapsedTimer = null;
          }
        }
      }
    },
    /**
     * 调度推演页 B 类现场批量请求：按所选引擎（AI 或 机理）现场计算对比方案集
     */
    async runDispatchSchemeComparisonBatch(opts?: {
      engine?: RealEngineChoice;
      schemeKeys?: string[];
      force?: boolean;
    }): Promise<number> {
      const eng = opts?.engine ?? this.selectedEngine;
      this.selectedEngine = eng;
      this.model = eng === "ai" ? "ai" : "physical";
      const sc = this.scenario;
      const keys = (opts?.schemeKeys ?? ["RULE", "OPT"]).map((k) => normalizeSchemeKey(k));

      if (activeJobCtrl) activeJobCtrl.abort();
      const ctrl = new AbortController();
      activeJobCtrl = ctrl;

      if (jobElapsedTimer) clearInterval(jobElapsedTimer);
      const startedAt = Date.now();
      this.job = {
        status: "submitting",
        engine: eng,
        modeLabel: eng === "ai" ? "AI 多方案现场推演" : "机理多方案现场推演",
        taskId: "",
        progress: 2,
        stage: `准备对 ${keys.length} 套调度方案发起现场请求…`,
        startedAt,
        elapsedSec: 0,
        error: "",
        contextLabel: `多方案调度对比（共 ${keys.length} 套）`,
      };
      jobElapsedTimer = setInterval(() => {
        this.job.elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
      }, 1000);

      let completed = 0;
      const baseSlot = `${sc.id}|${eng}`;

      try {
        for (let idx = 0; idx < keys.length; idx++) {
          if (ctrl.signal.aborted) break;
          const k = normalizeSchemeKey(keys[idx]);
          const cfg = this.resolveSchemeConfig(k);
          const prName = cfg.title;

          if (cfg.isRule && !opts?.force && (this.realBaselineMap[baseSlot] || this.isPrecomputedReady(sc.id, eng))) {
            let preBase: SimResult | null = this.realBaselineMap[baseSlot] ?? null;
            if (!preBase) preBase = await loadPrecomputedSimResult(sc, eng);
            if (preBase) {
              this.realBaselineMap[baseSlot] = preBase;
              this.realSchemesMap[`${sc.id}|${eng}|RULE`] = preBase;
              completed++;
              continue;
            }
          }

          const sliceStart = Math.round((idx / keys.length) * 100);
          const sliceSpan = Math.round(100 / keys.length);

          const res = await executeBClassModelRun({
            sc,
            engine: eng,
            params: cfg.params,
            dispatchRules: cfg.rules,
            force: opts?.force,
            useM3OptimalRelease: cfg.isOpt,
            baseSeriesOverride: cfg.isRule ? undefined : this.realBaselineMap[baseSlot]?.series,
            signal: ctrl.signal,
            onProgress: (patch) => {
              if (activeJobCtrl !== ctrl) return;
              const subPct = typeof patch.progress === "number" ? patch.progress : 15;
              this.job = {
                ...this.job,
                status: patch.status === "ready" ? "running" : (patch.status ?? "running"),
                taskId: patch.taskId ?? this.job.taskId,
                schemeKey: k,
                schemeName: prName,
                progress: Math.min(99, sliceStart + Math.round((subPct / 100) * sliceSpan)),
                stage: `[方案 ${idx + 1}/${keys.length} · ${prName}] ${patch.stage ?? "计算中"}`,
                elapsedSec: Math.floor((Date.now() - startedAt) / 1000),
              };
            },
          });

          if (cfg.isRule) {
            this.realBaselineMap[baseSlot] = res;
          }
          this.realSchemesMap[`${sc.id}|${eng}|${k}`] = res;
          completed++;

          if (normalizeSchemeKey(this.schemeKey) === k) {
            this.result = res;
            this.pendingRealCalc = false;
          }
          this.resultsTick++;
        }

        if (activeJobCtrl === ctrl) {
          let targetKey = normalizeSchemeKey(this.schemeKey);
          const baseRes = this.realSchemesMap[`${sc.id}|${eng}|RULE`] ?? this.realBaselineMap[baseSlot];
          if (isRuleBaselineKey(targetKey) && baseRes && baseRes.audit.overall !== "safe") {
            const nonBase = keys
              .map((k) => normalizeSchemeKey(k))
              .filter((k) => !isRuleBaselineKey(k) && this.realSchemesMap[`${sc.id}|${eng}|${k}`])
              .map((k) => ({ k, r: this.realSchemesMap[`${sc.id}|${eng}|${k}`] }));
            nonBase.sort((a, b) => a.r.metrics.pyPeak - b.r.metrics.pyPeak);
            if (nonBase.length) {
              targetKey = nonBase[0].k;
            }
          }
          const curRes = this.realSchemesMap[`${sc.id}|${eng}|${targetKey}`];
          if (curRes) {
            const cfg = this.resolveSchemeConfig(targetKey);
            this.schemeKey = targetKey;
            this.params = cfg.params;
            this.dispatchRules = cfg.rules;
            this.result = curRes;
            this.pendingRealCalc = false;
          }
          this.job = {
            ...this.job,
            status: "ready",
            schemeKey: undefined,
            schemeName: undefined,
            progress: 100,
            stage: `已完成 ${completed} 套方案计算对比`,
          };
          this.resultsTick++;
        }
        return completed;
      } catch (err: any) {
        if (err?.name === "AbortError" || ctrl.signal.aborted) {
          if (activeJobCtrl === ctrl) this.job = idleJob(eng);
          return completed;
        }
        const msg = err?.message || String(err);
        this.job = {
          ...this.job,
          status: "error",
          error: msg,
          stage: `多方案推演中断：${msg}`,
        };
        return completed;
      } finally {
        if (activeJobCtrl === ctrl) {
          activeJobCtrl = null;
          if (jobElapsedTimer) {
            clearInterval(jobElapsedTimer);
            jobElapsedTimer = null;
          }
        }
      }
    },
    setModel(m: "physical" | "ai") {
      this.setEngineChoice(m === "ai" ? "ai" : "mech");
    },
    resolveSchemeConfig(rawKey: string): {
      key: string;
      title: string;
      params: SimParams;
      rules: DispatchRule[];
      isOpt: boolean;
      isRule: boolean;
      saved?: SavedCustomScheme;
    } {
      const key = normalizeSchemeKey(rawKey);
      if (isRuleBaselineKey(key)) {
        return {
          key: "RULE",
          title: "调令调度",
          params: { ...DEFAULT_PARAMS },
          rules: [],
          isOpt: false,
          isRule: true,
        };
      }
      if (isOptSchemeKey(key)) {
        return {
          key: "OPT",
          title: "优化调度",
          params: { ...DEFAULT_PARAMS, ...(SCHEME_PRESETS.OPT?.patch ?? {}) },
          rules: [],
          isOpt: true,
          isRule: false,
        };
      }
      const saved = this.savedCustomSchemes.find((s) => s.id === rawKey || s.id === key);
      if (saved) {
        return {
          key: saved.id,
          title: saved.name,
          params: { ...DEFAULT_PARAMS, ...saved.params },
          rules: saved.rules.map((r) => ({ ...r })),
          isOpt: false,
          isRule: false,
          saved,
        };
      }
      return {
        key: "CUSTOM",
        title: "自定义调度",
        params: { ...DEFAULT_PARAMS, ...this.customDraftParams },
        rules: this.customDraftRules.map((r) => ({ ...r })),
        isOpt: false,
        isRule: false,
      };
    },
    /** 获取指定方案+引擎已实算缓存的结果（含调令基线预存） */
    getRealSchemeResult(rawKey: string, engine?: RealEngineChoice): SimResult | null {
      const key = normalizeSchemeKey(rawKey);
      const scId = this.scenario.id;
      const eng = engine ?? this.selectedEngine;
      const hit = this.realSchemesMap[`${scId}|${eng}|${key}`];
      if (hit) return hit;
      if (isRuleBaselineKey(key) && this.realBaselineMap[`${scId}|${eng}`]) {
        return this.realBaselineMap[`${scId}|${eng}`];
      }
      return null;
    },
    hasRealSchemeForEngine(rawKey: string, engine: RealEngineChoice): boolean {
      const key = normalizeSchemeKey(rawKey);
      if (this.getRealSchemeResult(key, engine)) return true;
      if (isRuleBaselineKey(key) && this.isPrecomputedReady(this.scenario.id, engine)) return true;
      return false;
    },
    /**
     * 切换右侧视图展示已算好的方案（或随时切回调令调度），不触发未算方案的闪烁冲刷
     */
    async activateSchemeView(rawKey: string, engine?: RealEngineChoice): Promise<boolean> {
      const cfg = this.resolveSchemeConfig(rawKey);
      const eng = engine ?? this.selectedEngine;
      const sc = this.scenario;
      const before = this.result;

      let target: SimResult | null = this.getRealSchemeResult(cfg.key, eng);
      if (!target && cfg.isRule && this.isPrecomputedReady(sc.id, eng)) {
        target = await loadPrecomputedSimResult(sc, eng);
        if (target) {
          this.realBaselineMap[`${sc.id}|${eng}`] = target;
          this.realSchemesMap[`${sc.id}|${eng}|RULE`] = target;
        }
      }
      if (!target && cfg.isRule) {
        this.selectedEngine = eng;
        this.model = eng === "ai" ? "ai" : "physical";
        this.schemeKey = "RULE";
        this.params = { ...DEFAULT_PARAMS };
        this.dispatchRules = [];
        this.computeLocalPreview(true);
        this.pendingRealCalc = true;
        this.markDelta(before, "切换至调令调度");
        return true;
      }
      if (!target) {
        // 允许在对比态中切换预览任意已选方案
        this.selectedEngine = eng;
        this.model = eng === "ai" ? "ai" : "physical";
        this.schemeKey = cfg.key;
        this.params = cfg.params;
        this.dispatchRules = cfg.rules;
        this.computeLocalPreview(true);
        this.pendingRealCalc = true;
        this.markDelta(before, `切换预览「${cfg.title}」`);
        return true;
      }

      this.selectedEngine = eng;
      this.model = eng === "ai" ? "ai" : "physical";
      this.schemeKey = cfg.key;
      this.params = cfg.params;
      this.dispatchRules = cfg.rules;
      this.result = target;
      this.pendingRealCalc = false;
      this.markDelta(before, `切换展示「${cfg.title}」`);
      return true;
    },
    /**
     * 调度方案池无损推演：计算过程中保持右侧当前已生效地图与过程线不变，计算完成后一次性联动更新右侧
     */
    async runSchemeCandidateJob(opts: {
      schemeKey: string;
      schemeTitle?: string;
      engine: RealEngineChoice;
      force?: boolean;
    }): Promise<SimResult | null> {
      const cfg = this.resolveSchemeConfig(opts.schemeKey);
      const schemeKey = cfg.key;
      const eng = opts.engine;
      const sc = this.scenario;
      const useM3 = cfg.isOpt;
      const targetParams = cfg.params;
      const targetRules = cfg.rules.filter((r) => r.enabled !== false);
      const title = opts.schemeTitle || cfg.title;

      if (activeJobCtrl) activeJobCtrl.abort();
      const ctrl = new AbortController();
      activeJobCtrl = ctrl;

      if (jobElapsedTimer) clearInterval(jobElapsedTimer);
      const startedAt = Date.now();
      this.job = {
        status: "submitting",
        engine: eng,
        modeLabel: eng === "ai" ? "AI 模型" : "机理耦合模型",
        taskId: "",
        progress: 2,
        stage: `准备「${title}」计算边界…`,
        startedAt,
        elapsedSec: 0,
        error: "",
        contextLabel: `「${title}」计算`,
        schemeKey,
        schemeName: title,
      };
      jobElapsedTimer = setInterval(() => {
        this.job.elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
      }, 1000);

      const baseSlot = `${sc.id}|${eng}`;
      try {
        let baseRef: SimResult | null = this.realBaselineMap[baseSlot] ?? null;
        if (!baseRef && !cfg.isRule && this.isPrecomputedReady(sc.id, eng)) {
          baseRef = await loadPrecomputedSimResult(sc, eng);
          if (baseRef) {
            this.realBaselineMap[baseSlot] = baseRef;
          }
        }
        const fallbackBaseSeries =
          !baseRef && !cfg.isRule && this.result?.baseSeries ? this.result.baseSeries : undefined;
        const baseSeriesOverride = cfg.isRule ? undefined : (baseRef?.series ?? fallbackBaseSeries);

        const before = this.result;
        const merged = await executeBClassModelRun({
          sc,
          engine: eng,
          params: targetParams,
          dispatchRules: targetRules,
          force: opts.force,
          useM3OptimalRelease: useM3,
          baseSeriesOverride,
          signal: ctrl.signal,
          onProgress: (patch) => {
            if (activeJobCtrl !== ctrl) return;
            this.job = {
              ...this.job,
              ...patch,
              schemeKey,
              schemeName: title,
              elapsedSec: Math.floor((Date.now() - startedAt) / 1000),
            };
          },
        });

        if (activeJobCtrl !== ctrl) return null;

        if (cfg.isRule && targetRules.length === 0) {
          this.realBaselineMap[baseSlot] = merged;
        }
        this.realSchemesMap[`${sc.id}|${eng}|${schemeKey}`] = merged;

        this.selectedEngine = eng;
        this.model = eng === "ai" ? "ai" : "physical";
        this.schemeKey = schemeKey;
        this.params = targetParams;
        this.dispatchRules = cfg.rules;
        this.result = merged;
        this.pendingRealCalc = false;
        this.markDelta(before, `「${title}」计算完成`);
        return merged;
      } catch (err: any) {
        if (err?.name === "AbortError" || ctrl.signal.aborted) {
          if (activeJobCtrl === ctrl) {
            this.job = idleJob(eng);
          }
          return null;
        }
        const msg = err?.message || String(err);
        this.job = {
          ...this.job,
          status: "error",
          error: msg,
          schemeKey,
          schemeName: title,
          stage: `计算失败：${msg}`,
        };
        return null;
      } finally {
        if (activeJobCtrl === ctrl) {
          activeJobCtrl = null;
          if (jobElapsedTimer) {
            clearInterval(jobElapsedTimer);
            jobElapsedTimer = null;
          }
        }
      }
    },
    /** 自定义方案库管理（保存、编辑、复制、删除、命名自增） */
    nextCustomSchemeName(): string {
      return generateNextCustomSchemeName(this.savedCustomSchemes);
    },
    getSavedCustomScheme(id: string): SavedCustomScheme | undefined {
      return this.savedCustomSchemes.find((s) => s.id === id);
    },
    saveCustomScheme(input: {
      id?: string;
      name: string;
      desc?: string;
      params?: Partial<SimParams>;
      rules: DispatchRule[];
    }): SavedCustomScheme {
      const now = new Date().toISOString();
      const cleanName = input.name.trim() || this.nextCustomSchemeName();
      const rulesCopy = input.rules.map((r) => ({
        ...r,
        id: r.id || `rule-${++ruleSeq}`,
        enabled: r.enabled !== false,
      }));
      const paramsCopy: SimParams = { ...DEFAULT_PARAMS, ...(input.params ?? {}) };
      const existIdx = input.id ? this.savedCustomSchemes.findIndex((s) => s.id === input.id) : -1;

      let saved: SavedCustomScheme;
      if (existIdx >= 0) {
        saved = {
          ...this.savedCustomSchemes[existIdx],
          name: cleanName,
          desc: (input.desc ?? "").trim(),
          params: paramsCopy,
          rules: rulesCopy,
          updatedAt: now,
        };
        this.savedCustomSchemes.splice(existIdx, 1, saved);
        // 清除该方案旧的实算缓存，确保修改后重新计算生效
        for (const k of Object.keys(this.realSchemesMap)) {
          if (k.endsWith(`|${saved.id}`)) delete this.realSchemesMap[k];
        }
      } else {
        saved = {
          id: `CUSTOM-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          name: cleanName,
          desc: (input.desc ?? "").trim(),
          params: paramsCopy,
          rules: rulesCopy,
          createdAt: now,
          updatedAt: now,
        };
        this.savedCustomSchemes.push(saved);
      }
      persistSavedCustomSchemes(this.savedCustomSchemes);
      this.customDraftParams = { ...paramsCopy };
      this.customDraftRules = rulesCopy.map((r) => ({ ...r }));
      this.resultsTick++;
      return saved;
    },
    duplicateCustomScheme(id: string): SavedCustomScheme | null {
      const src = this.savedCustomSchemes.find((s) => s.id === id);
      if (!src) return null;
      return this.saveCustomScheme({
        name: this.nextCustomSchemeName(),
        desc: src.desc,
        params: { ...src.params },
        rules: src.rules.map((r) => ({ ...r, id: `rule-${++ruleSeq}` })),
      });
    },
    deleteCustomScheme(id: string) {
      this.savedCustomSchemes = this.savedCustomSchemes.filter((s) => s.id !== id);
      persistSavedCustomSchemes(this.savedCustomSchemes);
      this.compareSchemeIds = this.compareSchemeIds.filter((x) => x !== id);
      if (this.compareSchemeIds.length < 2) this.compareViewActive = false;
      for (const k of Object.keys(this.realSchemesMap)) {
        if (k.endsWith(`|${id}`)) delete this.realSchemesMap[k];
      }
      if (this.schemeKey === id) {
        void this.activateSchemeView("RULE", this.selectedEngine);
      }
      this.resultsTick++;
    },
    /** 多方案对比篮管理 */
    toggleCompareScheme(rawKey: string) {
      const key = normalizeSchemeKey(rawKey);
      const idx = this.compareSchemeIds.indexOf(key);
      if (idx >= 0) {
        this.compareSchemeIds.splice(idx, 1);
        if (this.compareSchemeIds.length < 2) this.compareViewActive = false;
        return;
      }
      if (this.compareSchemeIds.length >= 4) {
        this.compareSchemeIds.shift();
      }
      this.compareSchemeIds.push(key);
    },
    removeCompareScheme(rawKey: string) {
      const key = normalizeSchemeKey(rawKey);
      this.compareSchemeIds = this.compareSchemeIds.filter((x) => x !== key);
      if (this.compareSchemeIds.length < 2) this.compareViewActive = false;
    },
    clearCompareSchemes() {
      this.compareSchemeIds = [];
      this.compareViewActive = false;
    },
    setCompareViewActive(active: boolean) {
      this.compareViewActive = active && this.compareSchemeIds.length >= 2;
    },
    getComparableResult(rawKey: string, engine?: RealEngineChoice): { result: SimResult; isReal: boolean } {
      const cfg = this.resolveSchemeConfig(rawKey);
      const eng = engine ?? this.selectedEngine;
      const real = this.getRealSchemeResult(cfg.key, eng) ?? this.getRealSchemeResult(cfg.key, eng === "ai" ? "mech" : "ai");
      if (real) return { result: real, isReal: true };

      const local = runSim(this.scenario, this.model, cfg.params, cfg.rules);
      const realBase = this.realBaselineMap[`${this.scenarioId}|${eng}`];
      if (realBase && realBase.hours === local.hours && !cfg.isRule) {
        local.baseSeries = realBase.series;
        local.baseMetrics = realBase.metrics;
        local.baseAudit = realBase.audit;
        // 若基线采用 32 万网二维实算淹没口径，将未实算对比方案的淹没面积与水深按同口径折算，确保比选可比
        if (realBase.realMeta?.inundationStats?.deductedChannel && local.metrics.baseInundKm2 > 0) {
          const areaRatio = Math.max(0.15, Math.min(1.25, local.metrics.inundKm2 / local.metrics.baseInundKm2));
          local.metrics.inundKm2 = +(realBase.metrics.inundKm2 * areaRatio).toFixed(2);
          local.metrics.baseInundKm2 = realBase.metrics.inundKm2;
          const depthRatio = local.metrics.baseDepthM > 0 ? Math.max(0.2, Math.min(1.25, local.metrics.depthM / local.metrics.baseDepthM)) : areaRatio;
          local.metrics.depthM = +(realBase.metrics.depthM * depthRatio).toFixed(2);
          local.metrics.baseDepthM = realBase.metrics.depthM;
          local.metrics.depthReduceM = +Math.max(0, local.metrics.baseDepthM - local.metrics.depthM).toFixed(2);
        }
      }
      return { result: local, isReal: false };
    },
    getCompareEntries(): CompareSchemeEntry[] {
      return this.compareSchemeIds.map((id, idx) => {
        const prof = getSchemeProfile(id, this.savedCustomSchemes);
        const { result, isReal } = this.getComparableResult(id);
        return {
          id,
          name: prof.title,
          shortTag: prof.shortTag,
          color: COMPARE_COLORS[idx % COMPARE_COLORS.length],
          isReal,
          result,
        };
      });
    },
    /** 自定义方案草稿维护 */
    patchCustomDraftParams(patch: Partial<SimParams>) {
      this.customDraftParams = { ...this.customDraftParams, ...patch };
    },
    addCustomDraftRule(rule: Omit<DispatchRule, "id">) {
      const idx = this.customDraftRules.findIndex(
        (r) =>
          r.asset === rule.asset &&
          r.action === rule.action &&
          r.startHour === rule.startHour &&
          r.endHour === rule.endHour,
      );
      const nextRule: DispatchRule = {
        ...rule,
        enabled: rule.enabled !== false,
        id: idx >= 0 ? this.customDraftRules[idx].id : `rule-${++ruleSeq}`,
      };
      if (idx >= 0) this.customDraftRules.splice(idx, 1, nextRule);
      else this.customDraftRules.push(nextRule);
    },
    removeCustomDraftRule(id: string) {
      this.customDraftRules = this.customDraftRules.filter((r) => r.id !== id);
    },
    clearCustomDraftRules() {
      this.customDraftRules = [];
      this.customDraftParams = { ...DEFAULT_PARAMS };
    },
    applyScheme(rawKey: string) {
      const cfg = this.resolveSchemeConfig(rawKey);
      const before = this.result;
      this.schemeKey = cfg.key;
      this.params = cfg.params;
      this.dispatchRules = cfg.rules;

      const real = this.getRealSchemeResult(cfg.key, this.selectedEngine);
      if (real) {
        this.result = real;
        this.pendingRealCalc = false;
      } else {
        this.computeLocalPreview(true);
        this.pendingRealCalc = true;
      }
      this.markDelta(before, `切换至${cfg.title}`);
    },
    interject(patch: Partial<SimParams>, text: string) {
      const before = this.result;
      this.params = { ...this.params, ...patch };
      this.customDraftParams = { ...this.customDraftParams, ...patch };
      this.schemeKey = "CUSTOM";
      this.interjects.push({ h: this.hour, text });
      this.pendingRealCalc = true;
      this.computeLocalPreview(true);
      this.markDelta(before, text);
    },
    addDispatchRule(rule: Omit<DispatchRule, "id">) {
      const before = this.result;
      const idx = this.dispatchRules.findIndex(
        (r) =>
          r.asset === rule.asset &&
          r.action === rule.action &&
          r.startHour === rule.startHour &&
          r.endHour === rule.endHour,
      );
      const nextRule: DispatchRule = {
        ...rule,
        enabled: rule.enabled !== false,
        id: idx >= 0 ? this.dispatchRules[idx].id : `rule-${++ruleSeq}`,
      };
      if (idx >= 0) this.dispatchRules.splice(idx, 1, nextRule);
      else this.dispatchRules.push(nextRule);
      this.customDraftRules = this.dispatchRules.map((r) => ({ ...r }));
      this.schemeKey = "CUSTOM";
      this.interjects.push({ h: this.hour, text: nextRule.note });
      this.pendingRealCalc = true;
      this.computeLocalPreview(true);
      this.markDelta(before, nextRule.note);
    },
    removeDispatchRule(id: string) {
      const before = this.result;
      this.dispatchRules = this.dispatchRules.filter((r) => r.id !== id);
      this.customDraftRules = this.customDraftRules.filter((r) => r.id !== id);
      const sameDefault = (Object.keys(DEFAULT_PARAMS) as (keyof SimParams)[]).every(
        (k) => this.params[k] === DEFAULT_PARAMS[k],
      );
      if (!this.dispatchRules.length && sameDefault) {
        this.schemeKey = "RULE";
        const baseSlot = `${this.scenarioId}|${this.selectedEngine}`;
        if (this.realBaselineMap[baseSlot]) {
          this.result = this.realBaselineMap[baseSlot];
          this.pendingRealCalc = false;
          this.markDelta(before, "恢复调令调度成果");
          return;
        }
      }
      this.pendingRealCalc = true;
      this.computeLocalPreview(true);
      this.markDelta(before, "移除工程调度指令");
    },
    clearDispatchRules() {
      const before = this.result;
      this.dispatchRules = [];
      this.customDraftRules = [];
      const sameDefault = (Object.keys(DEFAULT_PARAMS) as (keyof SimParams)[]).every(
        (k) => this.params[k] === DEFAULT_PARAMS[k],
      );
      if (sameDefault) {
        this.schemeKey = "RULE";
        const baseSlot = `${this.scenarioId}|${this.selectedEngine}`;
        if (this.realBaselineMap[baseSlot]) {
          this.result = this.realBaselineMap[baseSlot];
          this.pendingRealCalc = false;
          this.markDelta(before, "清空工程指令并恢复调令调度");
          return;
        }
      }
      this.pendingRealCalc = true;
      this.computeLocalPreview(true);
      this.markDelta(before, "清空工程指令");
    },
    markDelta(before: SimResult | null, text: string) {
      const after = this.result;
      if (before && after) {
        const mx = (r: SimResult, k: "DQ" | "OUT", f: "flow" | "level") => Math.max(...r.series[k][f]);
        this.lastDelta = {
          text,
          pyPeak: [before.metrics.pyPeak, after.metrics.pyPeak],
          cut: [before.metrics.peakCutPct, after.metrics.peakCutPct],
          inund: [before.metrics.inundKm2, after.metrics.inundKm2],
          dqFlow: [mx(before, "DQ", "flow"), mx(after, "DQ", "flow")],
          outLevel: [mx(before, "OUT", "level"), mx(after, "OUT", "level")],
        };
      }
      this.resultsTick++;
    },
    play() {
      if (this.result && this.hour >= this.result.hours) this.hour = 0;
      this.playing = true;
    },
    pause() {
      this.playing = false;
    },
    seek(h: number) {
      this.hour = Math.max(0, Math.min(this.hours, h));
    },
    schemes(): Record<string, SimResult> {
      const out: Record<string, SimResult> = {};
      for (const k of ["RULE", "OPT"]) {
        out[k] = this.getComparableResult(k).result;
      }
      for (const cs of this.savedCustomSchemes) {
        out[cs.id] = this.getComparableResult(cs.id).result;
      }
      return out;
    },
    hasRealScheme(rawKey: string): boolean {
      const key = normalizeSchemeKey(rawKey);
      const scId = this.scenario.id;
      const eng = this.selectedEngine;
      if (this.realSchemesMap[`${scId}|${eng}|${key}`]) return true;
      if (isRuleBaselineKey(key) && this.realBaselineMap[`${scId}|${eng}`]) return true;
      return false;
    },
    nodeName: (k: NodeKey) => NODE_NAME[k],
    focusMap(lon: number, lat: number, zoom = 10.6) {
      this.focusCoords = { lon, lat, zoom, ts: Date.now() };
    },
  },
});
