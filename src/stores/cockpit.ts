import { defineStore } from "pinia";
import { runSim, buildSafetyAudit } from "../lib/sim";
import {
  DEFAULT_PARAMS,
  FORECAST_FALLBACK_SCENARIOS,
  extractRealtimeInitialLevels,
  forecastSummaryToScenario,
} from "../lib/scenarios";
import { loadPrecomputedManifest, loadPrecomputedSimResult } from "../lib/realModelV4";
import { useDataV4 } from "./dataV4";
import type { NodeKey, RealEngineChoice, SafetyAudit, Scenario, SimResult } from "../lib/types";

let ckTimer: ReturnType<typeof setInterval> | null = null;

function interpCk(
  s: { result: SimResult | null; hour: number },
  k: NodeKey,
): { level: number; flow: number; vol: number } {
  const r = s.result;
  if (!r) return { level: 0, flow: 0, vol: 0 };
  const ser = r.series[k];
  const i = Math.min(ser.level.length - 1, Math.floor(s.hour));
  const j = Math.min(ser.level.length - 1, i + 1);
  const t = s.hour - i;
  const mix = (a: number[]) => a[i] + (a[j] - a[i]) * t;
  return { level: mix(ser.level), flow: mix(ser.flow), vol: ser.vol ? mix(ser.vol) : 0 };
}

/**
 * 驾驶舱独立状态 Store（与工作台的现场推演/历史复盘完全解耦）
 *
 * 按待办 #4 决议：
 * 1. 仅展示后台已预跑就绪的 A 类实时气象预报（当前仅 FC-NORMAL-24H 未来 24h 实况外延）；
 * 2. 默认对接后台预跑的「机理耦合模型 (mech)」结果，同时预留 `setEngine("ai")` 无缝切换 AI 预跑结果的能力。
 */
export const useCockpit = defineStore("cockpit", {
  state: () => ({
    forecastId: "FC-NORMAL-24H",
    /** 默认消费机理模型预跑成果，预留切换 AI 模型预跑成果的能力 */
    engine: "mech" as RealEngineChoice,
    precomputedForecastIds: ["FC-NORMAL-24H"] as string[],
    result: null as SimResult | null,
    hour: 0,
    playing: false,
    speed: 6 as 1 | 6,
    selectedSection: "PY" as NodeKey,
    focusCoords: null as { lon: number; lat: number; zoom?: number; ts: number } | null,
  }),
  getters: {
    /** 仅保留后台已预存的 A 类实时预报源（剔除未预跑的演练包与设计暴雨，归口工作台现场推演） */
    forecastOptions(): Scenario[] {
      const dataV4 = useDataV4();
      const rt = dataV4.realtime;
      const allowed = new Set(this.precomputedForecastIds);
      const all = dataV4.forecastCatalog?.items?.length
        ? dataV4.forecastCatalog.items.map((fc) => forecastSummaryToScenario(fc, rt))
        : FORECAST_FALLBACK_SCENARIOS.map((sc) => ({
            ...sc,
            startTime: `${(rt?.observedAt || "2026-12-10 15:00:00").slice(0, 13)}:00`,
            initialLevels: extractRealtimeInitialLevels(rt),
          }));
      const filtered = all.filter((sc) => sc.id === "FC-NORMAL-24H" || allowed.has(sc.id));
      return filtered.length ? filtered : [all[0]];
    },
    scenario(): Scenario {
      return (
        this.forecastOptions.find((x) => x.id === this.forecastId) ??
        this.forecastOptions[0]
      );
    },
    isBaselineOnly: () => true,
    schemeName(): string {
      if (this.result?.realMeta?.source === "real-mech") return "机理模型预跑基线";
      if (this.result?.realMeta?.source === "real-ai") return "AI大模型预跑基线";
      return "实时监测与自然演进";
    },
    safetyAudit(): SafetyAudit {
      if (this.result?.audit) return this.result.audit;
      const r = runSim(this.scenario, "physical", DEFAULT_PARAMS, []);
      return r.audit ?? buildSafetyAudit(r.series, r.baseSeries, r.metrics);
    },
    hours: (s) => s.result?.hours ?? 24,
    hourInt: (s) => Math.floor(s.hour),
    progress: (s) => (s.result ? s.hour / s.result.hours : 0),
    stage(): number {
      const z = interpCk(this, "PY").level;
      return Math.max(0, Math.min(1, (z - 5.66) / 2.03));
    },
    activeAlerts: (s) => (s.result ? s.result.alerts.filter((a) => a.h <= s.hour) : []),
    reachFlows(): { south: number; middle: number; north: number; main: number; dq: number } {
      return {
        south: interpCk(this, "YH").flow,
        middle: interpCk(this, "STZ").flow + 12,
        north: interpCk(this, "SL").flow + 10,
        main: interpCk(this, "PY").flow,
        dq: interpCk(this, "DQ").flow,
      };
    },
  },
  actions: {
    cur(k: NodeKey): { level: number; flow: number; vol: number } {
      return interpCk(this, k);
    },
    computeFallback(keepHour = false) {
      const prevH = this.hour;
      this.result = runSim(this.scenario, this.engine === "ai" ? "ai" : "physical", DEFAULT_PARAMS, []);
      this.hour = keepHour ? Math.min(prevH, this.result.hours) : 0;
    },
    async loadPrecomputed(keepHour = false) {
      const prevH = this.hour;
      const sc = this.scenario;
      // 优先加载配置的默认引擎（mech），若该槽位尚未落盘则自动回退读取另一已预跑引擎（ai），再兜底本地
      let pre = await loadPrecomputedSimResult(sc, this.engine);
      if (!pre) {
        const alt: RealEngineChoice = this.engine === "mech" ? "ai" : "mech";
        pre = await loadPrecomputedSimResult(sc, alt);
      }
      if (pre) {
        this.result = pre;
        this.hour = keepHour ? Math.min(prevH, pre.hours) : 0;
      } else if (!this.result) {
        this.computeFallback(keepHour);
      }
    },
    async boot() {
      const dataV4 = useDataV4();
      const defId = dataV4.forecastCatalog?.defaultForecastId || "FC-NORMAL-24H";
      this.forecastId = defId;
      this.computeFallback(false);

      const manifest = await loadPrecomputedManifest();
      const fcIds = Object.keys(manifest.scenarios || {}).filter((id) => id.startsWith("FC-"));
      if (fcIds.length) {
        this.precomputedForecastIds = Array.from(new Set(["FC-NORMAL-24H", ...fcIds]));
      }
      await this.loadPrecomputed(false);

      if (!ckTimer) {
        ckTimer = setInterval(() => {
          if (!this.playing || !this.result || document.hidden) return;
          this.hour = Math.min(this.result.hours, this.hour + this.speed * 0.125);
          if (this.hour >= this.result.hours) this.playing = false;
        }, 125);
      }
    },
    async setForecast(id: string) {
      this.forecastId = id;
      this.playing = false;
      this.hour = 0;
      this.computeFallback(false);
      await this.loadPrecomputed(false);
    },
    /** 预留接口：支持一键将驾驶舱切换为读取后台预跑的 AI 模型或机理模型成果 */
    async setEngine(eng: RealEngineChoice) {
      this.engine = eng;
      await this.loadPrecomputed(true);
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
    focusMap(lon: number, lat: number, zoom = 10.6) {
      this.focusCoords = { lon, lat, zoom, ts: Date.now() };
    },
  },
});
