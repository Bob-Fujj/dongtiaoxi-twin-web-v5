import { defineStore } from "pinia";
import type { AgentRole, CanvasMode, GenUiWidgetKey, StationProps } from "../lib/types";

export interface AgentDef {
  id: AgentRole;
  name: string;
  short: string;
  accent: string;
  role: string;
  badge: string;
}

export const AGENT_DEFS: Record<AgentRole, AgentDef> = {
  coordinator: { id: "coordinator", name: "总控协调官", short: "总控", accent: "#3ae0ff", role: "意图拆解 · 专家调度", badge: "COORD" },
  meteo: { id: "meteo", name: "气象研判 Agent", short: "气象", accent: "#d97bff", role: "台风路径 · QPF 降雨", badge: "METEO" },
  hydro: { id: "hydro", name: "水文预报 Agent", short: "水文", accent: "#4aa3ff", role: "双模型 · 十断面淹没", badge: "HYDRO" },
  dispatch: { id: "dispatch", name: "调度优化 Agent", short: "调度", accent: "#46e08c", role: "闸库联调 · 方案寻优", badge: "OPT" },
  doc: { id: "doc", name: "复盘调令 Agent", short: "调令", accent: "#ffb454", role: "知识归因 · 调令签发", badge: "ORDER" },
};

export const AGENT_LIST: AgentDef[] = [
  AGENT_DEFS.coordinator,
  AGENT_DEFS.meteo,
  AGENT_DEFS.hydro,
  AGENT_DEFS.dispatch,
  AGENT_DEFS.doc,
];

export const CANVAS_DEFS: Record<CanvasMode, { id: CanvasMode; label: string; en: string; accent: string }> = {
  twin: { id: "twin", label: "流域态势", en: "BASIN DIGITAL TWIN", accent: "#3ae0ff" },
  meteo: { id: "meteo", label: "洋面台风", en: "TYPHOON & RAINFIELD", accent: "#d97bff" },
  hub3d: { id: "hub3d", label: "三维枢纽", en: "3D HUB GATEWAY", accent: "#ffb454" },
  graph: { id: "graph", label: "知识图谱", en: "KNOWLEDGE GRAPH", accent: "#17c3cf" },
};

export const WIDGET_CATALOG: Record<GenUiWidgetKey, { title: string; en: string; agent: AgentRole; height?: number }> = {
  basin_brief: { title: "流域实时态势摘要", en: "BASIN BRIEF", agent: "coordinator" },
  qpf: { title: "未来72h 分区面雨量预报", en: "QPF 72H", agent: "meteo", height: 280 },
  typhoon: { title: "台风路径预报与洋面演进", en: "TYPHOON TRACK", agent: "meteo", height: 320 },
  storm: { title: "暴雨中心路径分析", en: "STORM CENTER", agent: "meteo", height: 230 },
  flood_compare: { title: "洪水预报 · 断面与方案对比", en: "FLOOD COMPARE", agent: "hydro", height: 420 },
  alerts: { title: "洪涝预警 · 实时联动", en: "FLOOD ALERTS", agent: "hydro", height: 250 },
  assets: { title: "重点工程与断面状态", en: "KEY ASSETS", agent: "hydro", height: 270 },
  detention: { title: "南北湖蓄滞洪区演算", en: "DETENTION", agent: "hydro", height: 250 },
  model_cmp: { title: "物理 / AI 双模型对比", en: "MODEL CMP", agent: "hydro", height: 220 },
  schemes: { title: "四方案并行比选", en: "SCHEME COMPARE", agent: "dispatch", height: 390 },
  params: { title: "调度参数微调 · 无感重算", en: "LIVE PARAMS", agent: "dispatch", height: 215 },
  gates: { title: "南北湖分洪闸门动画", en: "GATE ANIMATION", agent: "dispatch", height: 270 },
  order: { title: "调令生成与签发", en: "DISPATCH ORDER", agent: "doc", height: 290 },
  rain: { title: "实测雨量监测", en: "OBSERVED RAIN", agent: "meteo", height: 290 },
  scenario: { title: "暴雨情景复现", en: "SCENARIO", agent: "hydro", height: 280 },
  history: { title: "历史调度序列评判", en: "HISTORY EVAL", agent: "doc", height: 260 },
};

export interface StudioWidget {
  id: string;
  key: GenUiWidgetKey;
  title: string;
  en: string;
  agent: AgentRole;
  height?: number;
  props?: Record<string, any>;
  pinned: boolean;
  collapsed: boolean;
}

export interface AgentRuntimeState {
  status: "idle" | "working" | "done";
  task: string;
}

let wid = 0;
let orchSeq = 0;
let bannerTimer: ReturnType<typeof setTimeout> | undefined;

export const useStudio = defineStore("studio", {
  state: () => ({
    canvasMode: "twin" as CanvasMode,
    canvasBanner: null as { mode: CanvasMode; title: string; reason: string; seq: number } | null,
    bannerSeq: 0,
    widgets: [
      {
        id: `w-${++wid}`,
        key: "basin_brief",
        title: WIDGET_CATALOG.basin_brief.title,
        en: WIDGET_CATALOG.basin_brief.en,
        agent: WIDGET_CATALOG.basin_brief.agent,
        pinned: false,
        collapsed: false,
      },
    ] as StudioWidget[],
    agentStates: {
      coordinator: { status: "done", task: "就绪 · 监听指令" },
      meteo: { status: "idle", task: "待命" },
      hydro: { status: "idle", task: "待命" },
      dispatch: { status: "idle", task: "待命" },
      doc: { status: "idle", task: "待命" },
    } as Record<AgentRole, AgentRuntimeState>,
    spatialAnchor: null as StationProps | null,
    dockVisible: true,
  }),
  actions: {
    setCanvas(mode: CanvasMode, reason?: string) {
      this.canvasMode = mode;
      const def = CANVAS_DEFS[mode];
      this.bannerSeq++;
      this.canvasBanner = {
        mode,
        title: def.label,
        reason: reason || def.en,
        seq: this.bannerSeq,
      };
      if (bannerTimer) clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => {
        this.canvasBanner = null;
      }, 1900);
    },
    presentWidgets(specs: { key: GenUiWidgetKey; props?: Record<string, any>; agent?: AgentRole }[]) {
      const pinned = this.widgets.filter((w) => w.pinned);
      const pinnedKeys = new Set(pinned.map((w) => w.key));
      const fresh = specs
        .filter((s) => !pinnedKeys.has(s.key))
        .slice(0, Math.max(1, 3 - pinned.length))
        .map((s) => {
          const meta = WIDGET_CATALOG[s.key];
          return {
            id: `w-${++wid}`,
            key: s.key,
            title: meta.title,
            en: meta.en,
            agent: s.agent ?? meta.agent,
            height: meta.height,
            props: s.props,
            pinned: false,
            collapsed: false,
          } satisfies StudioWidget;
        });
      this.widgets = [...pinned, ...fresh].slice(0, 3);
      this.dockVisible = true;
    },
    pinWidget(id: string) {
      const w = this.widgets.find((x) => x.id === id);
      if (w) w.pinned = !w.pinned;
    },
    toggleCollapse(id: string) {
      const w = this.widgets.find((x) => x.id === id);
      if (w) w.collapsed = !w.collapsed;
    },
    removeWidget(id: string) {
      this.widgets = this.widgets.filter((x) => x.id !== id);
    },
    clearWidgets() {
      this.widgets = [];
    },
    resetBrief() {
      this.presentWidgets([{ key: "basin_brief", agent: "coordinator" }]);
    },
    setSpatialAnchor(s: StationProps | null) {
      this.spatialAnchor = s;
    },
    runOrchestration(steps: { agent: AgentRole; task: string }[]) {
      const seq = ++orchSeq;
      for (const role of Object.keys(this.agentStates) as AgentRole[]) {
        this.agentStates[role] = { status: "idle", task: "待命" };
      }
      if (!steps.length) return;
      steps.forEach((step, idx) => {
        setTimeout(() => {
          if (seq !== orchSeq) return;
          if (idx > 0) {
            const prev = steps[idx - 1];
            this.agentStates[prev.agent] = { status: "done", task: prev.task };
          }
          this.agentStates[step.agent] = { status: "working", task: step.task };
          if (idx === steps.length - 1) {
            setTimeout(() => {
              if (seq !== orchSeq) return;
              this.agentStates[step.agent] = { status: "done", task: step.task };
            }, 340);
          }
        }, idx * 220);
      });
    },
  },
});
