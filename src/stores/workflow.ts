import { defineStore } from "pinia";
import type { DispatchSubTab, NodeKey, StationProps, WorkflowStage } from "../lib/types";

export interface WorkflowStepDef {
  id: WorkflowStage;
  num: string;
  title: string;
  desc: string;
}

export const STAGE_DEFS: Record<WorkflowStage, WorkflowStepDef> = {
  live: { id: "live", num: "00", title: "实时态势", desc: "流域实时水雨工情与空间底图" },
  meteo: { id: "meteo", num: "01", title: "气象预报", desc: "未来降雨预报情景与自定义暴雨" },
  history: { id: "history", num: "H", title: "历史复盘", desc: "历史洪水演进、调度推演与精度评估" },
  warning: { id: "warning", num: "02", title: "洪水预警", desc: "全流域风险体检与河道纵剖面研判" },
  dispatch: { id: "dispatch", num: "03", title: "调度推演", desc: "方案编排、多方案对比与二维演进" },
  order: { id: "order", num: "04", title: "调令发布", desc: "签发审核与红头公文预览导出" },
};

/** 隐式四阶段业务闭环顺序（用于手动流转与全流程推演） */
export const WORKFLOW_STEPS: WorkflowStepDef[] = [
  STAGE_DEFS.meteo,
  STAGE_DEFS.warning,
  STAGE_DEFS.dispatch,
  STAGE_DEFS.order,
];

export const useWorkflow = defineStore("workflow", {
  state: () => ({
    step: "live" as WorkflowStage,
    dispatchSubTab: "schemes" as DispatchSubTab,
    dataDrawerOpen: false,
    spatialAnchor: null as StationProps | null,
    /** 历史典型事件复盘页当前聚焦预览的场次 ID */
    selectedHistoryId: "HIS-2026",
    /** 调度推演页左栏手风琴当前聚焦展开的方案 Key（与智能体联动） */
    focusedSchemeKey: "OPT" as string,
    /** 调度推演页右栏地图测站原位过程线弹窗打开请求 */
    stationPopupReq: null as { node: NodeKey; metric?: "level" | "flow"; ts: number } | null,
    /** 智能体驱动画布连续动态演进时的状态提示 */
    choreoRunning: false,
    choreoText: "",
    choreoIndex: 0,
    choreoTotal: 0,
    /** 工作台各业务页共享流域底图视角（消除切页跳帧与视角漂移） */
    basinCamera: null as { center: [number, number]; zoom: number } | null,
  }),
  getters: {
    stepDef: (s): WorkflowStepDef => STAGE_DEFS[s.step] ?? STAGE_DEFS.live,
    nextStepDef: (s): WorkflowStepDef | null => {
      const idx = WORKFLOW_STEPS.findIndex((x) => x.id === s.step);
      return idx >= 0 && idx < WORKFLOW_STEPS.length - 1 ? WORKFLOW_STEPS[idx + 1] : null;
    },
  },
  actions: {
    setStep(step: WorkflowStage) {
      this.step = step;
    },
    nextStep() {
      const n = this.nextStepDef;
      if (n) this.step = n.id;
    },
    setDispatchSubTab(tab: DispatchSubTab) {
      this.dispatchSubTab = tab;
    },
    focusScheme(schemeKey: string) {
      this.focusedSchemeKey = schemeKey;
    },
    requestStationPopup(node: NodeKey, metric?: "level" | "flow") {
      this.stationPopupReq = { node, metric, ts: Date.now() };
    },
    openDataDrawer(open: boolean) {
      this.dataDrawerOpen = open;
    },
    setSpatialAnchor(s: StationProps | null) {
      this.spatialAnchor = s;
    },
    selectHistory(eventId: string) {
      this.selectedHistoryId = eventId;
    },
    setChoreo(running: boolean, text = "", index = 0, total = 0) {
      this.choreoRunning = running;
      this.choreoText = text;
      this.choreoIndex = index;
      this.choreoTotal = total;
    },
    setBasinCamera(center: [number, number], zoom: number) {
      this.basinCamera = { center, zoom };
    },
  },
});
