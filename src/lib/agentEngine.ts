import type {
  ActionItem,
  AgentRole,
  AgentTraceStep,
  Block,
  DispatchAssetKey,
  DispatchRule,
  DispatchRuleAction,
  DispatchSubTab,
  EnginePickProposal,
  NodeKey,
  PendingAgentModelTask,
  RealEngineChoice,
  SafetyAudit,
  Scenario,
  SimParams,
  SimResult,
  StationProps,
  WorkflowStage,
} from "./types";
import { SCHEME_PRESETS, DEFAULT_PARAMS, createCustomScenario } from "./scenarios";
import {
  DISPATCH_SCHEME_POOL,
  buildSchemeEngineeringSettings,
  getSchemeProfile,
  type DispatchSchemeKey,
} from "./dispatchSchemes";
import { HISTORY_ROWS, HISTORY_HEAD, HISTORY_TIMELINE, HISTORY_SUMMARY } from "./history";
import { KEY_SECTIONS, NODE_NAME, RSV_FL, runSim } from "./sim";
import { fmt } from "./geo";

export type Surface = "cockpit" | "workspace";

export interface EngineCtx {
  stationNames: { code: string; name: string; type: string; warn: number | null; guar: number | null; lon?: number; lat?: number }[];
  cur: (k: NodeKey) => { level: number; flow: number; vol: number };
  scenarioId: string;
  scenarioName: string;
  scenarioObj: Scenario;
  allScenarios: Scenario[];
  currentStep: WorkflowStage;
  selectedHistoryId: string;
  focusedSchemeKey: string;
  selectedEngine: RealEngineChoice;
  model: "physical" | "ai";
  schemeKey: string;
  params: SimParams;
  dispatchRules: DispatchRule[];
  customDraftParams: SimParams;
  customDraftRules: DispatchRule[];
  isPrecomputedReady: (scenarioId: string, engine: RealEngineChoice) => boolean;
  hasRealSchemeForEngine: (schemeKey: string, engine: RealEngineChoice) => boolean;
  result: SimResult | null;
  audit: SafetyAudit;
  baseAudit: SafetyAudit;
  hour: number;
  playing: boolean;
  rainTop: { name: string; mm: number }[];
  schemes: { key: string; name: string; pyPeak: number; cut: number; inund: number; realAi?: boolean; realMech?: boolean }[];
  meta: unknown;
  spatialAnchor?: StationProps | null;
}

export interface EngineOut {
  blocks: Block[];
  actions: string[];
  thinking: string[];
  agent?: AgentRole;
  trace?: AgentTraceStep[];
}

export const NODE_ALIAS: [RegExp, NodeKey, string][] = [
  [/瓶窑/, "PY", "瓶窑站"],
  [/余杭(?!塘)/, "YH", "余杭站"],
  [/德清大闸|德清闸|洛舍/, "DQ", "德清大闸"],
  [/长乐/, "CL", "长乐站"],
  [/潘板/, "PB", "潘板站"],
  [/汪家埠/, "WJB", "汪家埠站"],
  [/庄村/, "ZC", "庄村分洪闸"],
  [/何家陡门/, "HJ", "何家陡门站"],
  [/德清交界/, "DQJ", "德清交界口"],
  [/杭长桥|出口/, "OUT", "杭长桥出口"],
  [/青山/, "QS", "青山水库"],
  [/水涛庄/, "STZ", "水涛庄水库"],
  [/四岭/, "SL", "四岭水库"],
  [/对河口/, "DHK", "对河口水库"],
  [/北湖/, "BH", "北湖滞洪区"],
  [/南湖/, "NH", "南湖滞洪区"],
];

export const ASSET_LABEL_MAP: Record<DispatchAssetKey, string> = {
  QS: "青山水库",
  STZ: "水涛庄水库",
  SL: "四岭水库",
  DHK: "对河口水库",
  NH: "南湖分洪闸",
  BH: "北湖分洪闸",
  ZC: "庄村分洪闸",
  DQ: "德清大闸",
  LS: "洛舍大闸",
};

const ASSET_MAP: [RegExp, DispatchAssetKey][] = [
  [/青山/, "QS"],
  [/水涛庄/, "STZ"],
  [/四岭/, "SL"],
  [/对河口/, "DHK"],
  [/德清/, "DQ"],
  [/洛舍/, "LS"],
  [/北湖/, "BH"],
  [/南湖/, "NH"],
  [/庄村/, "ZC"],
];

let epSeq = 0;

/**
 * 识别用户原话中明确指定的计算模型引擎（AI 洪涝大模型 vs 机理耦合模型）
 */
export function detectExplicitEngine(text: string, allowShortReply = false): RealEngineChoice | null {
  const s = text.trim();
  if (!s) return null;
  if (/^model:confirm:ai$/i.test(s)) return "ai";
  if (/^model:confirm:mech$/i.test(s)) return "mech";

  // 机理耦合模型明确表达
  if (
    /(?:机理|物理模型|物理耦合|耦合模型|物理精算|水动力精算|五闸精算|SWMM|ANUGA|(?:用|使用|采用|选|选择|跑|调|切|换)\s*物理|物理\s*(?:算|计算|实算|推演|模拟|复盘))/i.test(
      s,
    )
  ) {
    return "mech";
  }

  // AI 洪涝大模型明确表达（含“ai快算”、“用AI”、“AI算”、“快算”等自然口语）
  if (
    /(?:(?<![a-zA-Z])AI\s*(?:模型|大模型|洪涝|快算|实算|计算|推演|模拟|复盘|预测|引擎|跑|算)|River-GFNO|深度学习|洪涝大模型|大模型快算|快算|(?:用|使用|采用|选|选择|跑|调)\s*AI(?![a-zA-Z]))/i.test(
      s,
    )
  ) {
    return "ai";
  }

  if (allowShortReply) {
    if (/^(?:选|用|跑|选择|采用)?\s*(?:ai|AI|快的|快的那个|快速模型|第一个|方案1|1)\s*(?:吧|呗|模型|算|计算)?$/i.test(s)) {
      return "ai";
    }
    if (/^(?:选|用|跑|选择|采用)?\s*(?:机理|物理|精算|慢的|精细的|第二个|方案2|2)\s*(?:吧|呗|模型|算|计算)?$/.test(s)) {
      return "mech";
    }
  }
  return null;
}

export function isCancelModelIntent(text: string): boolean {
  const s = text.trim();
  return (
    /^model:cancel$/i.test(s) ||
    /^(?:取消|算了|不用了|先不(?:算|跑|计算)|不(?:算|跑|计算)了|放弃|关闭)(?:吧|本次|计算|待算|模型)?$/.test(s) ||
    /取消(?:本次)?(?:待算|模型计算|远端计算)/.test(s)
  );
}

/**
 * 构建自包含任务载荷的模型引擎交互确认卡（点击卡片直接触发执行，绝不经过脆弱字符串拼接）
 */
export function createEnginePickBlock(opts: {
  title: string;
  targetLabel: string;
  detail?: string;
  hasGateHint?: boolean;
  precomputedEngines?: Partial<Record<RealEngineChoice, boolean>>;
  task: PendingAgentModelTask;
}): Block & { t: "engine_pick" } {
  const proposal: EnginePickProposal = {
    id: `ep-${Date.now()}-${++epSeq}`,
    title: opts.title,
    targetLabel: opts.targetLabel,
    detail: opts.detail,
    hasGateHint: opts.hasGateHint,
    precomputedEngines: opts.precomputedEngines,
    task: opts.task,
    status: "pending",
  };
  return { t: "engine_pick", proposal };
}

/**
 * 匹配调度推演 7 槽位方案池中的具体方案
 */
export function matchDispatchSchemeKey(text: string): DispatchSchemeKey | null {
  const t = text.trim();
  if (/优化调度|算法寻优|数学规划寻优|三库优化|M2\s*\+\s*M3|(?<![a-zA-Z0-9])M3(?![a-zA-Z0-9])/i.test(t)) return "OPT";
  if (/调令调度|按调令|规则调度|调度规程|现状常规基线|方案\s*BASE/i.test(t)) return "RULE";
  if (/自定义(?:工程)?(?:调度)?方案/.test(t)) return "CUSTOM";
  return null;
}

/**
 * 根据当前业务画布阶段与水情风险，生成契合下一步流程的快捷引导按钮
 */
export function buildStageNextActions(opts: {
  step: WorkflowStage;
  isHistorical: boolean;
  scenarioId: string;
  selectedHistoryId: string;
  schemeKey: string;
  safetyOverall: "safe" | "warn" | "danger";
}): Block & { t: "actions" } {
  const items: ActionItem[] = [];
  if (opts.step === "live") {
    items.push(
      { label: "查看未来气象预报", act: "ask:查看未来气象预报", tone: "primary" },
      { label: "查询当前洪水预警", act: "ask:查询洪水预警情况" },
      { label: "按预定计划模拟72h强降雨", act: "ask:按预定计划模拟未来72h强降雨" },
      { label: "历史典型事件复盘", act: "ask:进行历史典型事件复盘" },
    );
  } else if (opts.step === "history") {
    const hid = opts.selectedHistoryId || "HIS-2021";
    items.push(
      { label: "⚡ 载入 AI 预存看洪水预警", act: `direct:load_history:${hid}:ai:warning`, tone: "primary" },
      { label: "🎛️ 载入 AI 预存进调度复盘", act: `direct:load_history:${hid}:ai:dispatch` },
      { label: "🚀 按预定计划全流程复盘", act: "ask:按预定计划模拟" },
      { label: "返回流域实时态势", act: "ask:返回流域实时态势", tone: "ghost" },
    );
  } else if (opts.step === "meteo") {
    items.push(
      { label: "进入洪水预警研判", act: "ask:查询洪水预警情况", tone: "primary" },
      { label: "按预定计划全流程模拟", act: "ask:按预定计划模拟" },
      { label: "切换未来72h强降雨预报", act: "ask:切换未来72h强降雨预报" },
      { label: "返回流域实时态势", act: "ask:返回流域实时态势", tone: "ghost" },
    );
  } else if (opts.step === "warning") {
    if (opts.safetyOverall === "safe") {
      items.push(
        { label: "进入调度推演查看方案池", act: "ask:进入调度推演", tone: "primary" },
        { label: "切换未来72h强降雨预演", act: "ask:切换未来72h强降雨预报" },
        { label: opts.isHistorical ? "返回历史复盘专页" : "返回流域实时态势", act: opts.isHistorical ? "ask:进行历史典型事件复盘" : "ask:返回流域实时态势", tone: "ghost" },
      );
    } else {
      items.push(
        { label: "试算优化调度方案", act: "ask:运行优化调度方案", tone: "primary" },
        { label: "对比优化与调令调度", act: "ask:对比优化调度与调令调度" },
        { label: "进入调度推演自定义规则", act: "ask:进入调度推演" },
      );
    }
  } else if (opts.step === "dispatch") {
    if (opts.schemeKey !== "RULE" && opts.schemeKey !== "BASE") {
      items.push(
        { label: "查看瓶窑站水位对比曲线", act: "direct:popup_station:PY:level" },
        { label: "前往调令发布预览", act: "ask:进入调令发布", tone: "primary" },
        { label: "生成并下载 Word 调令", act: "ask:生成并下载正式 Word 调令", tone: "green" },
      );
    } else {
      items.push(
        { label: "试算优化调度方案", act: "ask:运行优化调度方案", tone: "primary" },
        { label: "对比优化与调令调度", act: "ask:对比优化调度与调令调度" },
      );
    }
  } else {
    items.push(
      { label: "生成并下载正式 Word 调令", act: "ask:生成并下载正式 Word 调令", tone: "primary" },
      { label: "返回调度推演调整方案", act: "ask:返回调度推演" },
      { label: "返回流域实时态势", act: "ask:返回流域实时态势", tone: "ghost" },
    );
  }
  return { t: "actions", items };
}

export function buildWorkflowGuideBlocks(ctx: EngineCtx): Block[] {
  const stageMap: Record<WorkflowStage, string> = {
    live: "实时态势（当前所在）",
    meteo: "气象预报（当前所在）",
    warning: "洪水预警（当前所在）",
    dispatch: "调度推演（当前所在）",
    order: "调令发布（当前所在）",
    history: "历史复盘（当前所在）",
  };
  return [
    {
      t: "text",
      md: `**东苕溪流域大模型（V5）** 包含 **态势感知驾驶舱** 与 **预报调度智能体（6 大统一左控右图业务页）**，我已全面掌握并可随时为您驱动切换或发起模型计算：`,
    },
    {
      t: "card",
      title: `预报调度智能体业务总览（当前阶段：${stageMap[ctx.currentStep]}）`,
      tone: "cyan",
      rows: [
        ["① 实时态势 (live)", "流域实时水雨工情与空间底图，支持测站图表弹窗"],
        ["② 气象预报 (meteo)", "降雨情景选择/自定义暴雨 + 分区面雨量 + 全高气象降雨云图"],
        ["③ 洪水预警 (warning)", "全流域风险体检 + 断面过程线/河道纵剖面双模分析 + 二维淹没演进"],
        ["④ 调度推演 (dispatch)", "三类调度方案池（优化调度 / 调令调度 / 自定义调度）+ 多方案指标对比"],
        ["⑤ 调令发布 (order)", "左侧签发审核 + 右侧 A4 红头 Word 公文实时预览与导出"],
        ["⑥ 历史复盘 (history)", "5 场典型洪水折叠切换，原位联动洪水演进、调度推演与复盘精度评估"],
      ],
    },
    {
      t: "text",
      md: `> **双计算引擎机制**：常态实时外延（\`FC-NORMAL-24H\`）与 5 场历史洪水 AI 基线已 **A 类后台预存秒读**；演练暴雨、自定义暴雨与各调度方案采用 **B 类现场调用**——您可自由选择 **⚡ AI 大模型快算（River-GFNO，~20s）** 或 **🔬 机理耦合模型精算（SWMM-ANUGA，支持五闸一二维水动力）**。`,
    },
    {
      t: "actions",
      items: [
        { label: "查看未来气象预报", act: "ask:查看未来气象预报", tone: "primary" },
        { label: "查询当前洪水预警", act: "ask:查询洪水预警情况" },
        { label: "进入调度推演方案池", act: "ask:进入调度推演" },
        { label: "进行历史典型事件复盘", act: "ask:进行历史典型事件复盘" },
        { label: "按预定计划模拟72h强降雨", act: "ask:按预定计划模拟未来72h强降雨" },
      ],
    },
  ];
}

function fuzzyStation(text: string, ctx: EngineCtx): { name: string; corrected: boolean } | null {
  const direct = ctx.stationNames.find((s) => text.includes(s.name));
  if (direct) return { name: direct.name, corrected: false };
  const m = text.match(/([一-龥]{2,6}?)(站|水库|闸|镇|乡|村)/);
  if (!m) return null;
  const stem = m[1];
  const cand = ctx.stationNames.find((s) => s.name.includes(stem) || stem.includes(s.name.slice(0, 2)));
  if (cand) return { name: cand.name, corrected: cand.name !== stem + m[2] };
  return null;
}

const num = (t: string): number | null => {
  const m = t.match(/(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : null;
};

function parseTimeWindow(t: string): [number, number] {
  const range = t.match(/(\d+)\s*[-~到至]\s*(\d+)\s*(?:小时|h)/i);
  if (range) {
    const a = Math.max(0, parseInt(range[1], 10));
    const b = Math.max(a + 1, parseInt(range[2], 10));
    return [a, b];
  }
  const future = t.match(/未来\s*(\d+)\s*(?:个)?(?:小时|h)/i) || t.match(/(\d+)\s*(?:个)?(?:小时|h)\s*内/i);
  if (future) {
    return [0, Math.max(1, parseInt(future[1], 10))];
  }
  return [0, 6];
}

export function matchNamedScenarioId(t: string): string | null {
  if (/白海豚|2026.*1号|1号洪水/.test(t)) return "HIS-2026";
  if (/1999|6·30|6\.30|99.*梅雨|梅雨.*99|1999.*梅雨/.test(t)) return "HIS-1999";
  if (/菲特|2013/.test(t)) return "HIS-2013";
  if (/利奇马|2019/.test(t)) return "HIS-2019";
  if (/烟花|2021/.test(t)) return "HIS-2021";
  if (/72\s*(?:h|小时)/i.test(t)) return "FC-SAMPLE-72H";
  if (/48\s*(?:h|小时).*(?:预报|强降雨|演练|暴雨)/i.test(t) && !/150/.test(t)) return "FC-SAMPLE-48H";
  if (/24\s*(?:h|小时).*(?:预报包|强降雨|演练)/i.test(t)) return "FC-SAMPLE-24H";
  if (/150\s*(?:mm|毫米)?/i.test(t) && /设计|持续|48/.test(t)) return "FC-DESIGN-150";
  if (/100\s*(?:mm|毫米)?/i.test(t) && /设计|台风型/.test(t)) return "FC-DESIGN-100";
  if (/50\s*(?:mm|毫米)?/i.test(t) && /设计/.test(t)) return "FC-DESIGN-50";
  if (/实时外延|常态预报|未来24h实况外延/.test(t)) return "FC-NORMAL-24H";
  return null;
}

function tryParseCustomRain(t: string): Scenario | null {
  if (matchNamedScenarioId(t)) return null;
  const mmMatch = t.match(/(\d+(?:\.\d+)?)\s*(?:mm|毫米)/i);
  if (!mmMatch) return null;
  if (!/构建|自定义|假设|设定|模拟|降雨|暴雨|下|普降/.test(t)) return null;

  const baseMm = parseFloat(mmMatch[1]);
  const hrMatch = t.match(/(\d+)\s*(?:个)?(?:小时|h)/i);
  const hours = hrMatch ? Math.max(6, Math.min(120, parseInt(hrMatch[1], 10))) : 24;
  const isDouble = /双峰|两轮|连续/.test(t);

  let totals = { QS: baseMm, STZ: baseMm, SL: baseMm, PL: baseMm };
  let regionLabel = "全流域";
  if (/临安|山区|上游|南苕溪/.test(t)) {
    regionLabel = "临安山区侧重";
    totals = { QS: baseMm, STZ: Math.round(baseMm * 0.88), SL: Math.round(baseMm * 0.9), PL: Math.round(baseMm * 0.58) };
  } else if (/平原|余杭|德清|下游/.test(t)) {
    regionLabel = "下游平原侧重";
    totals = { QS: Math.round(baseMm * 0.65), STZ: Math.round(baseMm * 0.65), SL: Math.round(baseMm * 0.7), PL: baseMm };
  }

  return createCustomScenario({
    name: `${regionLabel} ${hours}h 暴雨 ${baseMm}mm`,
    hours,
    totals,
    double: isDouble,
  });
}

function tryParseDispatchRule(t: string): Omit<DispatchRule, "id"> | null {
  const assetHit = ASSET_MAP.find(([re]) => re.test(t));
  if (!assetHit) return null;
  const asset = assetHit[1];

  const [startHour, endHour] = parseTimeWindow(t);
  const flowMatch =
    t.match(/(?:按|以)?\s*(\d+(?:\.\d+)?)\s*(?:个流量|流量|m³\/s|m3\/s|立方(?:每秒|\/秒)?)/i) ||
    t.match(/(?:下泄|泄洪|预泄|控泄|出库)\s*(\d+(?:\.\d+)?)/);
  const gateMatch = t.match(/开度[^\d]*(\d+(?:\.\d+)?)\s*%?/) || t.match(/(\d+(?:\.\d+)?)\s*%/);
  const levelMatch = t.match(/(?:降|压|调|触发|至|到)[^\d]*(\d+(?:\.\d+)?)\s*(?:m|米)/i);

  let action: DispatchRuleAction | null = null;
  let value = 0;
  let unit = "m³/s";
  let note = "";

  if ((asset === "QS" || asset === "STZ" || asset === "SL" || asset === "DHK") && flowMatch && /下泄|泄|流量|预泄|控泄|放水/.test(t)) {
    action = "release_flow";
    value = parseFloat(flowMatch[1]);
    unit = "m³/s";
    note = `${ASSET_LABEL_MAP[asset]} T+${startHour}~${endHour}h 按 ${value} m³/s 下泄`;
  } else if ((asset === "DQ" || asset === "LS" || asset === "ZC" || asset === "BH" || asset === "NH") && (gateMatch || /开度|大闸|全开|开启|关闭/.test(t)) && !levelMatch) {
    const raw = gateMatch ? parseFloat(gateMatch[1]) : /关闭/.test(t) ? 0 : /全开/.test(t) ? 100 : 80;
    action = "gate_open";
    value = raw > 1 ? raw / 100 : raw;
    unit = "%";
    note = `${ASSET_LABEL_MAP[asset]} T+${startHour}~${endHour}h 开度调至 ${(value * 100).toFixed(0)}%`;
  } else if ((asset === "BH" || asset === "NH") && levelMatch && /触发|分洪|启闸/.test(t)) {
    action = "divert_trigger";
    value = parseFloat(levelMatch[1]);
    unit = "m";
    note = `${ASSET_LABEL_MAP[asset]} 分洪触发水位调至 ${value.toFixed(2)} m`;
  } else if ((asset === "QS" || asset === "STZ" || asset === "SL" || asset === "DHK") && /预降|起调/.test(t) && levelMatch) {
    action = "pre_drop";
    value = parseFloat(levelMatch[1]);
    unit = "m";
    note = `${ASSET_LABEL_MAP[asset]} 起调预降 ${value.toFixed(2)} m`;
  }

  if (!action) return null;
  return { asset, assetName: ASSET_LABEL_MAP[asset], action, value, unit, startHour, endHour, note, source: "agent" };
}

export function chooseBestScheme(sc: Scenario, model: "physical" | "ai"): {
  base: SimResult;
  bestKey: string;
  bestName: string;
  bestRes: SimResult;
} {
  const base = runSim(sc, model, DEFAULT_PARAMS, []);
  if (base.audit.overall === "safe") {
    return { base, bestKey: "RULE", bestName: SCHEME_PRESETS.RULE.name, bestRes: base };
  }
  const optRes = runSim(sc, model, { ...DEFAULT_PARAMS, ...SCHEME_PRESETS.OPT.patch }, []);
  return { base, bestKey: "OPT", bestName: SCHEME_PRESETS.OPT.name, bestRes: optRes };
}

export function interpret(text: string, ctx: EngineCtx, surface: Surface = "workspace"): EngineOut {
  const t = text.trim();
  const blocks: Block[] = [];
  const actions: string[] = [];
  const ws = surface === "workspace";
  const say = (md: string) => blocks.push({ t: "text", md });
  const setStep = (step: WorkflowStage, subTab?: DispatchSubTab) => {
    actions.push(subTab ? `wf:step:${step}|${subTab}` : `wf:step:${step}`);
  };
  const gotoWorkspace = () => {
    if (!ws) actions.push("nav:/workspace");
  };
  const pushPendingCard = (card: Block & { t: "engine_pick" }) => {
    actions.push(`model:pending:${JSON.stringify(card.proposal.task)}`);
    blocks.push(card);
  };

  // 0) Greeting & Workflow Overview ("流程介绍" / "你能做什么" / "怎么操作")
  if (/^(你好|您好|hi|hello|在吗)/i.test(t) || /介绍.*流程|各个流程|有哪些流程|业务流程|全流程说明|你能做什么|怎么用|使用指南|功能介绍|帮助/.test(t)) {
    blocks.push(...buildWorkflowGuideBlocks(ctx));
    return {
      blocks,
      actions,
      thinking: ["梳理 Web-V4 双视图与 6 大业务阶段流程知识"],
      agent: "coordinator",
      trace: [{ agent: "coordinator", step: "输出 Web-V4 全业务流程导览与快捷入口" }],
    };
  }

  // 1) Return to Live Basin State / Exit History Review
  if (/回到实时|返回实时|退出复盘|实时态势|流域现在的情况|当前态势|回首页底图/.test(t) && !/外延/.test(t)) {
    gotoWorkspace();
    actions.push("sim:reset_realtime");
    setStep("live");
    say("已退出当前推演视图，回到 **流域实时态势 (`live`)** 底图（省水利厅最新实测水雨工情基线）。");
    blocks.push(
      buildStageNextActions({
        step: "live",
        isHistorical: false,
        scenarioId: "FC-NORMAL-24H",
        selectedHistoryId: ctx.selectedHistoryId,
        schemeKey: "BASE",
        safetyOverall: "safe",
      }),
    );
    return {
      blocks,
      actions,
      thinking: ["恢复省厅实时起调基线", "切换左侧画布至流域实时态势"],
      agent: "coordinator",
      trace: [{ agent: "coordinator", step: "切回流域当前实时态势底图" }],
    };
  }

  const explicitEngine = detectExplicitEngine(t, true);

  // 2) Full Multi-Stage Choreography ("按预定计划模拟" / "全流程推演" / "按预案自动模拟")
  if (/预定计划|按预案.*(?:模拟|推演)|全流程.*(?:模拟|推演|预演|复盘)|自动.*(?:全流程|预演)/.test(t)) {
    const namedId = matchNamedScenarioId(t);
    const targetId = namedId ?? (ctx.currentStep === "history" ? ctx.selectedHistoryId : ctx.scenarioId);
    const targetSc = ctx.allScenarios.find((s) => s.id === targetId) ?? ctx.scenarioObj;
    const toOrder = /调令|签发|发布/.test(t);
    const { bestKey, bestName, base } = chooseBestScheme(targetSc, ctx.model);
    const preAi = ctx.isPrecomputedReady(targetSc.id, "ai");
    const preMech = ctx.isPrecomputedReady(targetSc.id, "mech");

    gotoWorkspace();
    if (!explicitEngine) {
      if (targetSc.kind === "history") {
        actions.push(`wf:select_history:${targetSc.id}`);
        actions.push(`sim:scenario:${targetSc.id}`);
        setStep("history");
      } else {
        actions.push(`sim:scenario:${targetSc.id}`);
        setStep("meteo");
      }
      say(
        `已锁定全流程推演目标 **「${targetSc.name}」**（历时 ${targetSc.hours}h）。画布将自动依次执行：**装载输入 → 洪水预警风险体检${base.audit.overall !== "safe" ? ` → 投入推荐方案「${bestName}」联合削峰` : " → 确认常规安全控泄"}${toOrder ? " → 调令预览" : ""}**。\n\n请在下方卡片点击选择本次使用的计算引擎：`,
      );
      pushPendingCard(
        createEnginePickBlock({
          title: "按预定计划全流程模拟",
          targetLabel: `${targetSc.name}（${targetSc.hours}h）`,
          detail:
            base.audit.overall === "safe"
              ? "预计基线水情平稳，将核验全流域现状预警并确认常规运行方案。"
              : `预计基线存在超警风险，系统将在预警校核后自动衔接推演「${bestName}」。`,
          hasGateHint: bestKey !== "BASE" && bestKey !== "A",
          precomputedEngines: { ai: preAi, mech: preMech },
          task: {
            kind: "choreo",
            scenarioId: targetSc.id,
            isHistory: targetSc.kind === "history",
            schemeKey: bestKey,
            toOrder,
            summary: `「${targetSc.name}」预定计划全流程模拟`,
          },
        }),
      );
      return {
        blocks,
        actions,
        thinking: [`锁定推演情景：${targetSc.name}`, "展示计算引擎确认卡（AI 大模型快算 / 机理耦合模型精算）"],
        agent: "coordinator",
        trace: [{ agent: "meteo", step: `装载「${targetSc.name}」并等待确认计算引擎` }],
      };
    }

    actions.push(
      `wf:choreo:${JSON.stringify({
        scenarioId: targetSc.id,
        isHistory: targetSc.kind === "history",
        schemeKey: bestKey,
        toOrder,
        engine: explicitEngine,
      })}`,
    );
    say(
      `正在采用 **${explicitEngine === "ai" ? "AI 洪涝大模型 (River-GFNO)" : "机理耦合模型 (SWMM-ANUGA)"}** 对 **「${targetSc.name}」** 执行全流程跨阶段推演，请关注左侧进度。`,
    );
    return {
      blocks,
      actions,
      thinking: [
        `装载情景：${targetSc.name}`,
        `采用 ${explicitEngine === "ai" ? "AI 大模型" : "机理耦合模型"} 发起全流程实算`,
      ],
      agent: "dispatch",
      trace: [
        { agent: "meteo", step: `装载「${targetSc.name}」降雨与起调初态` },
        { agent: "hydro", step: `发起 ${explicitEngine === "ai" ? "AI" : "机理"} 模型全流程实算` },
      ],
    };
  }

  // 3) Dedicated Historical Typical Event Review Intent
  const namedId = matchNamedScenarioId(t);
  const isGenericHistoryIntent = !namedId && /历史.*(?:复盘|典型|场次|洪水|事件)|典型事件|复盘.*历史|^复盘$/.test(t);
  if (isGenericHistoryIntent) {
    gotoWorkspace();
    actions.push("wf:open_history");
    say(
      "已在左侧展开 **历史典型事件复盘 (`history`)** 专页，独立归档东苕溪 **5 场代表性大洪水**（1999 梅雨、2013 菲特、2019 利奇马、2021 烟花、2026 白海豚）。\n\n> **提示**：5 场历史洪水的 **AI 大模型复盘基线均已后台预存（秒级直达）**，同时支持机理耦合模型现场精算与反事实优化调度对比：",
    );
    blocks.push({
      t: "actions",
      items: [
        { label: "复盘 2021 烟花台风", act: "ask:复盘 2021 烟花台风", tone: "primary" },
        { label: "复盘 2019 利奇马台风", act: "ask:复盘 2019 利奇马台风" },
        { label: "复盘 1999 梅雨洪水", act: "ask:复盘 1999 梅雨洪水" },
        { label: "复盘 2026 白海豚洪水", act: "ask:复盘 2026 白海豚洪水" },
      ],
    });
    return {
      blocks,
      actions,
      thinking: ["按需加载历史典型洪水归档库", "切换左侧画布至历史典型事件复盘页"],
      agent: "coordinator",
      trace: [{ agent: "coordinator", step: "展开历史典型事件复盘情景库" }],
    };
  }

  // 4) Ad-hoc Custom Rainfall Scenario Creation
  const customSc = tryParseCustomRain(t);
  if (customSc) {
    actions.push(`sim:custom_rain:${JSON.stringify(customSc)}`);
    gotoWorkspace();

    if (!explicitEngine) {
      setStep("meteo");
      say(
        `已基于省厅实时起调水位构建自定义降雨情景 **「${customSc.name}」**，并在左侧 **气象预报** 页同步生成同源 **5508 网格降雨云图**。\n\n请在下方选择模型引擎启动洪水预警计算：`,
      );
      pushPendingCard(
        createEnginePickBlock({
          title: "自定义暴雨洪水预警计算",
          targetLabel: `${customSc.name}（历时 ${customSc.hours}h）`,
          detail: "选定引擎后将自动切入「洪水预警」页求解全流域断面过程线与 32 万三角网二维淹没演进。",
          task: {
            kind: "baseline",
            scenarioId: customSc.id,
            targetStep: "warning",
            summary: `自定义暴雨「${customSc.name}」洪水预警计算`,
          },
        }),
      );
      return {
        blocks,
        actions,
        thinking: [`合成自定义 5508 雨格：${customSc.name}`, "展示模型引擎选择卡片"],
        agent: "meteo",
        trace: [{ agent: "meteo", step: `构建「${customSc.name}」5508 雨格输入并等待选择计算模型` }],
      };
    }

    setStep("warning");
    actions.push(
      `model:exec:${JSON.stringify({
        kind: "baseline",
        scenarioId: customSc.id,
        targetStep: "warning",
        engine: explicitEngine,
        summary: `自定义暴雨「${customSc.name}」洪水预警计算`,
      })}`,
    );
    say(
      `已构建自定义降雨输入 **「${customSc.name}」**，正在调用远端 **${explicitEngine === "ai" ? "AI 大模型 (River-GFNO)" : "机理耦合模型 (SWMM-ANUGA)"}** 实时计算洪水预警…`,
    );
    return {
      blocks,
      actions,
      thinking: [`合成自定义 5508 雨格：${customSc.name}`, `提交远端 ${explicitEngine} 模型任务`],
      agent: "meteo",
      trace: [
        { agent: "meteo", step: `构建自定义预报「${customSc.name}」` },
        { agent: "hydro", step: `调用远端 ${explicitEngine === "ai" ? "AI" : "机理"} 模型计算基线风险` },
      ],
    };
  }

  // 5) Structured Asset-Window Dispatch Command -> Staged into CUSTOM scheme accordion cleanly!
  const parsedRule = tryParseDispatchRule(t);
  if (parsedRule) {
    actions.push(`sim:draft_rule:${JSON.stringify(parsedRule)}`);
    gotoWorkspace();
    setStep("dispatch");
    actions.push("wf:focus_scheme:CUSTOM");
    const isGateRule = ["BH", "NH", "ZC", "DQ", "LS"].includes(parsedRule.asset);

    if (!explicitEngine) {
      say(
        `已将分时段工程指令 **「${parsedRule.note}」** 装入左侧 **调度推演 → 自定义工程调度方案**（右侧维持当前生效结果不被未算预览冲刷）。\n\n请选择模型引擎启动该自定义方案现场实算：`,
      );
      pushPendingCard(
        createEnginePickBlock({
          title: "自定义工程调度方案实算",
          targetLabel: `${ctx.scenarioName} · ${parsedRule.note}`,
          detail: "求解期间顶部弹出无损进度条，计算完成后一次性联动刷新右侧二维淹没与站点对比曲线。",
          hasGateHint: isGateRule,
          task: {
            kind: "dispatch_scheme",
            scenarioId: ctx.scenarioId,
            schemeKey: "CUSTOM",
            force: true,
            summary: `自定义调度指令「${parsedRule.note}」`,
          },
        }),
      );
      return {
        blocks,
        actions,
        thinking: [`写入自定义方案指令：${parsedRule.note}`, "等待确认 AI 或机理模型现场实算"],
        agent: "dispatch",
        trace: [{ agent: "dispatch", step: `装载自定义指令「${parsedRule.note}」，等待确认计算引擎` }],
      };
    }

    actions.push(
      `model:exec:${JSON.stringify({
        kind: "dispatch_scheme",
        scenarioId: ctx.scenarioId,
        schemeKey: "CUSTOM",
        force: true,
        engine: explicitEngine,
        summary: `自定义调度指令「${parsedRule.note}」`,
      })}`,
    );
    say(
      `已录入工程指令 **「${parsedRule.note}」**，正在调用远端 **${explicitEngine === "ai" ? "AI 大模型" : "机理耦合模型"}** 现场推演自定义方案…`,
    );
    return {
      blocks,
      actions,
      thinking: [`写入自定义方案指令：${parsedRule.note}`, `启动远端 ${explicitEngine} 实算`],
      agent: "dispatch",
      trace: [{ agent: "dispatch", step: `调用 ${explicitEngine === "ai" ? "AI" : "机理"} 模型实算指令「${parsedRule.note}」` }],
    };
  }

  // 6) Specific Named Scheme in Dispatch Pool (BASE / C / A / B / D / M3_OPT / CUSTOM)
  const matchedScheme = matchDispatchSchemeKey(t);
  if (matchedScheme && !/对比.*(?:四套|五套|全部|多套|各套)/.test(t)) {
    const prof = getSchemeProfile(matchedScheme);
    const forceRecalc = /重新|重算|强制/.test(t);
    gotoWorkspace();
    setStep("dispatch");
    actions.push(`wf:focus_scheme:${matchedScheme}`);

    const gateInvolved = matchedScheme === "C" || matchedScheme === "B" || matchedScheme === "D";
    const readyOnSelected = !forceRecalc && matchedScheme !== "CUSTOM" && ctx.hasRealSchemeForEngine(matchedScheme, explicitEngine ?? ctx.selectedEngine);
    const readyOnAi = !forceRecalc && matchedScheme !== "CUSTOM" && ctx.hasRealSchemeForEngine(matchedScheme, "ai");
    const readyOnMech = !forceRecalc && matchedScheme !== "CUSTOM" && ctx.hasRealSchemeForEngine(matchedScheme, "mech");

    if (readyOnSelected || (!explicitEngine && (readyOnAi || readyOnMech))) {
      const targetEng: RealEngineChoice = explicitEngine ?? (readyOnSelected ? ctx.selectedEngine : readyOnMech ? "mech" : "ai");
      actions.push(`sim:activate_scheme:${matchedScheme}:${targetEng}`);
      say(
        `已在 **调度推演** 页展开并切换展示已实算方案 **「${prof.title}」**（${targetEng === "ai" ? "AI 大模型" : "机理耦合模型"}成果已同步至右侧二维淹没底图）。\n\n- **方案策略**：${prof.summary}`,
      );
      blocks.push({
        t: "actions",
        items: [
          { label: "📍 查看瓶窑站水位对比曲线", act: "direct:popup_station:PY:level", tone: "primary" },
          { label: "前往调令发布预览", act: "ask:进入调令发布" },
          { label: `换${targetEng === "ai" ? "机理模型" : "AI 模型"}计算该方案`, act: `ask:用${targetEng === "ai" ? "机理模型" : "AI快算"}计算方案${matchedScheme}` },
        ],
      });
      return {
        blocks,
        actions,
        thinking: [`命中已实算缓存：${prof.title}`, "零延迟切换右侧生效方案视图"],
        agent: "dispatch",
        trace: [{ agent: "dispatch", step: `切换展示已实算方案「${prof.title}」` }],
      };
    }

    if (!explicitEngine) {
      say(
        `已在左侧 **调度推演** 方案池展开 **「${prof.title}」**：\n\n> ${prof.summary}\n\n请选择计算引擎启动该方案现场推演：`,
      );
      pushPendingCard(
        createEnginePickBlock({
          title: `调度方案实算 · ${prof.shortTag}`,
          targetLabel: `${ctx.scenarioName} · ${prof.title}`,
          detail: prof.goalText,
          hasGateHint: gateInvolved,
          task: {
            kind: "dispatch_scheme",
            scenarioId: ctx.scenarioId,
            schemeKey: matchedScheme,
            useM3Optimal: matchedScheme === "OPT",
            force: forceRecalc,
            summary: `调度方案「${prof.title}」`,
          },
        }),
      );
      return {
        blocks,
        actions,
        thinking: [`展开方案池卡片：${prof.title}`, "展示 AI / 机理模型选择卡片"],
        agent: "dispatch",
        trace: [{ agent: "dispatch", step: `展开「${prof.title}」工程设定，等待选择计算模型` }],
      };
    }

    actions.push(
      `model:exec:${JSON.stringify({
        kind: "dispatch_scheme",
        scenarioId: ctx.scenarioId,
        schemeKey: matchedScheme,
        useM3Optimal: matchedScheme === "M3_OPT",
        force: forceRecalc,
        engine: explicitEngine,
        summary: `调度方案「${prof.title}」`,
      })}`,
    );
    say(
      `正在调用远端 **${explicitEngine === "ai" ? "AI 大模型" : "机理耦合模型"}** 现场求解 **「${prof.title}」**，请查看左侧顶部浮动进度弹窗…`,
    );
    return {
      blocks,
      actions,
      thinking: [`展开方案：${prof.title}`, `调用远端 ${explicitEngine} 实算`],
      agent: "dispatch",
      trace: [{ agent: "dispatch", step: `调用 ${explicitEngine === "ai" ? "AI" : "机理"} 实算「${prof.title}」` }],
    };
  }

  // 7) Specific Named Historical Event or Future Forecast Loading
  if (namedId) {
    const sc = ctx.allScenarios.find((s) => s.id === namedId) ?? ctx.scenarioObj;
    const preview = runSim(sc, ctx.model, DEFAULT_PARAMS, []);
    const preAi = ctx.isPrecomputedReady(sc.id, "ai");
    const preMech = ctx.isPrecomputedReady(sc.id, "mech");
    gotoWorkspace();

    if (sc.kind === "history") {
      actions.push(`wf:select_history:${sc.id}`);
      const wantWarn = /预警|风险|体检/.test(t);
      const wantDispatch = /调度|方案|推演/.test(t) && !/复盘$/.test(t) && !/^复盘/.test(t);

      if (wantWarn || wantDispatch) {
        const targetStep: WorkflowStage = wantDispatch ? "dispatch" : "warning";
        const chosenEng: RealEngineChoice | null = explicitEngine ?? (preAi && !preMech ? "ai" : preMech ? "mech" : null);
        if (chosenEng) {
          actions.push(
            `model:exec:${JSON.stringify({
              kind: "baseline",
              scenarioId: sc.id,
              isHistory: true,
              targetStep,
              engine: chosenEng,
              summary: `历史典型洪水「${sc.name}」复盘基线`,
            })}`,
          );
          say(
            `正在载入 **「${sc.name}」** 的 **${chosenEng === "ai" ? "AI 大模型" : "机理耦合模型"}** 复盘基线并切入 **${targetStep === "dispatch" ? "调度推演" : "洪水预警"}** 视图…`,
          );
        } else {
          actions.push(`sim:scenario:${sc.id}`);
          setStep("history");
          say(`已选中 **「${sc.name}」**，请选择用于复盘计算的模型引擎：`);
          pushPendingCard(
            createEnginePickBlock({
              title: "历史典型洪水复盘基线计算",
              targetLabel: `${sc.name}（${sc.hours}h）`,
              precomputedEngines: { ai: preAi, mech: preMech },
              task: {
                kind: "baseline",
                scenarioId: sc.id,
                isHistory: true,
                targetStep,
                summary: `历史典型洪水「${sc.name}」复盘基线`,
              },
            }),
          );
        }
      } else {
        actions.push(`sim:scenario:${sc.id}`);
        if (explicitEngine) {
          actions.push(`sim:model:${explicitEngine === "ai" ? "ai" : "physical"}`);
        }
        setStep("history");
        say(
          `已定位历史典型洪水 **「${sc.name}」**（历时 ${sc.hours}h，实测瓶窑峰值 **${sc.target ?? fmt(preview.metrics.pyPeak)} m**）。\n\n> 左侧已展示该场次灾情纪实、当年调度评判与四分区雨型；该场次 **AI 大模型复盘基线已后台预存（秒开）**，您可直接点击下方按钮进入洪水风险体检或反事实调度复盘：`,
        );
        blocks.push({
          t: "actions",
          items: [
            { label: "⚡ 载入 AI 预存看洪水预警", act: `direct:load_history:${sc.id}:ai:warning`, tone: "primary" },
            { label: "🎛️ 载入 AI 预存进调度复盘", act: `direct:load_history:${sc.id}:ai:dispatch` },
            { label: "🚀 按预定计划全流程复盘", act: "ask:按预定计划模拟" },
            { label: "返回流域实时态势", act: "ask:返回流域实时态势", tone: "ghost" },
          ],
        });
      }
    } else {
      actions.push(`sim:scenario:${sc.id}`);
      const isNormalPrecomputed = sc.id === "FC-NORMAL-24H" && (preMech || preAi);
      const wantCalc = /模拟|推演|计算|实算|预警|风险/.test(t);

      if (isNormalPrecomputed && wantCalc) {
        const eng: RealEngineChoice = explicitEngine ?? (preMech ? "mech" : "ai");
        actions.push(
          `model:exec:${JSON.stringify({
            kind: "baseline",
            scenarioId: sc.id,
            targetStep: "warning",
            engine: eng,
            summary: `「${sc.name}」预存洪水预警`,
          })}`,
        );
        say(`**「${sc.name}」** 已命中后台 A 类预存成果，正在为您秒级展开 **洪水预警** 体检单…`);
      } else if (wantCalc && !explicitEngine) {
        setStep("meteo");
        say(
          `已在左侧 **气象预报 (` + "`meteo`" + `)** 页装载 **「${sc.name}」**（上方同源 **5508 网格降雨云图** 已同步刷新）。\n\n该强降雨预报属 B 类现场计算情景，请选择模型引擎启动跨页洪水预警计算：`,
        );
        pushPendingCard(
          createEnginePickBlock({
            title: "未来气象预报 → 洪水预警计算",
            targetLabel: `${sc.name}（历时 ${sc.hours}h）`,
            detail: "启动后将切入「洪水预警」页求解全流域断面峰值与 32 万三角网二维淹没范围。",
            precomputedEngines: { ai: preAi, mech: preMech },
            task: {
              kind: "baseline",
              scenarioId: sc.id,
              targetStep: "warning",
              summary: `「${sc.name}」洪水预警基线计算`,
            },
          }),
        );
      } else if (wantCalc && explicitEngine) {
        setStep("warning");
        actions.push(
          `model:exec:${JSON.stringify({
            kind: "baseline",
            scenarioId: sc.id,
            targetStep: "warning",
            engine: explicitEngine,
            summary: `「${sc.name}」洪水预警基线计算`,
          })}`,
        );
        say(`已装载 **「${sc.name}」**，正在调用远端 **${explicitEngine === "ai" ? "AI 大模型" : "机理耦合模型"}** 实时计算洪水预警…`);
      } else {
        setStep("meteo");
        say(
          `已切换至未来气象预报源 **「${sc.name}」**（历时 ${sc.hours}h，上方同源 **5508 网格降雨云图** 与四分区面雨量已同步更新）。`,
        );
        if (sc.id !== "FC-NORMAL-24H") {
          pushPendingCard(
            createEnginePickBlock({
              title: "启动该预报情景洪水预警计算",
              targetLabel: `${sc.name}（${sc.hours}h）`,
              detail: "可直接点击下方引擎进入「洪水预警」页计算，或继续在左侧修改自定义暴雨。",
              precomputedEngines: { ai: preAi, mech: preMech },
              task: {
                kind: "baseline",
                scenarioId: sc.id,
                targetStep: "warning",
                summary: `「${sc.name}」洪水预警基线计算`,
              },
            }),
          );
        } else {
          blocks.push({
            t: "actions",
            items: [
              { label: "查看洪水预警结果（已预存秒开）", act: "ask:查询洪水预警情况", tone: "primary" },
              { label: "切换未来72h强降雨预报", act: "ask:切换未来72h强降雨预报" },
            ],
          });
        }
      }
    }
    return {
      blocks,
      actions,
      thinking: [`装载情景：${sc.name}`, "同步更新左侧业务画布与 5508 网格云图"],
      agent: "meteo",
      trace: [{ agent: "meteo", step: `装载「${sc.name}」并同步左侧画布` }],
    };
  }

  // 8) Explicit Stage Navigation via Natural Language (气象预报 / 洪水预警 / 调度推演 / 调令发布)
  if (/^(?:回到|返回|进入|打开|查看|看看|切到|去)?\s*气象预报/.test(t) || /看.*未来.*(?:气象|降雨|预报)/.test(t)) {
    gotoWorkspace();
    if (ctx.scenarioObj.kind === "history") actions.push("sim:reset_realtime");
    setStep("meteo");
    say(
      "已切至 **气象预报 (`meteo`)** 视图。上方展示与水文模型同源的 `5508` 网格降雨云图，下方可选择未来 24/48/72h 预报包或构建自定义暴雨，并选定 AI 或机理模型进入洪水预警。",
    );
    blocks.push({
      t: "actions",
      items: [
        { label: "切换未来72h强降雨预报", act: "ask:切换未来72h强降雨预报", tone: "primary" },
        { label: "模拟临安24h暴雨180mm", act: "ask:模拟临安山区24小时暴雨180mm" },
        { label: "查看当前情景洪水预警", act: "ask:查询洪水预警情况" },
      ],
    });
    return { blocks, actions, thinking: ["切换左侧画布至气象预报页"], agent: "meteo" };
  }

  if (/^(?:回到|返回|进入|打开|查看|切到|去)\s*调度推演/.test(t)) {
    gotoWorkspace();
    setStep("dispatch");
    const poolSummary = DISPATCH_SCHEME_POOL.map((p) => `**${p.title.split("（")[0]}**`).join("、");
    say(
      `已切至 **调度推演 (\`dispatch\`)** 视图（当前情景：**${ctx.scenarioName}**）。\n\n左栏手风琴方案池提供 7 套方案（${poolSummary}），右栏展示 32 万三角网二维淹没演进并支持点击测站原位弹出「方案 vs 基线」水位/流量对比曲线。`,
    );
    blocks.push({
      t: "actions",
      items: [
        { label: "试算综合最优联调(C)", act: "ask:采用综合最优联调方案", tone: "primary" },
        { label: "批量对比全部预设方案", act: "ask:对比全部预设调度方案" },
        { label: "M2+M3 三库优化寻优", act: "ask:运行M2+M3三库优化寻优方案" },
        { label: "📍 查看瓶窑站过程线", act: "direct:popup_station:PY:level" },
      ],
    });
    return { blocks, actions, thinking: ["切换左侧画布至调度推演页"], agent: "dispatch" };
  }

  if (/^(?:回到|返回|进入|打开|查看|预览|切到|去)\s*调令/.test(t) && !/下载|导出|word|Word/.test(t)) {
    gotoWorkspace();
    setStep("order");
    say(
      `已切至 **调令发布 (\`order\`)** 预览页（当前采纳工况：**${ctx.schemeKey === "RULE" || ctx.schemeKey === "BASE" ? "调令调度" : getSchemeProfile(ctx.schemeKey).title}**），核对签发审核信息后可一键导出正式 \`.docx\` 防洪调度令。`,
    );
    blocks.push({
      t: "actions",
      items: [
        { label: "生成并下载正式 Word 调令", act: "ask:生成并下载正式 Word 调令", tone: "primary" },
        { label: "返回调度推演更换方案", act: "ask:返回调度推演" },
      ],
    });
    return { blocks, actions, thinking: ["切换左侧画布至调令发布页"], agent: "doc" };
  }

  // 9) Multi-Scheme Batch Comparison ("对比四套/五套/全部预设方案" / "哪个方案最好")
  if (/比选|对比.*方案|四套方案|五套方案|全部.*方案|多方案|哪个方案|推荐.*方案/.test(t)) {
    gotoWorkspace();
    setStep("dispatch");

    if (!explicitEngine) {
      say(
        `已切至 **调度推演** 页，准备对 **「${ctx.scenarioName}」** 批量实算比选 **调令调度与优化调度方案**。\n\n请选择计算引擎：`,
      );
      pushPendingCard(
        createEnginePickBlock({
          title: "多方案推演比选",
          targetLabel: `${ctx.scenarioName}（调令调度 vs 优化调度）`,
          detail: "包含调令调度与优化调度两套核心方案，算完后可与自定义方案加入对比。",
          hasGateHint: false,
          task: {
            kind: "dispatch_batch",
            scenarioId: ctx.scenarioId,
            schemeKeys: ["RULE", "OPT"],
            summary: `「${ctx.scenarioName}」多方案推演比选`,
          },
        }),
      );
      return {
        blocks,
        actions,
        thinking: ["切至调度推演页", "展示多方案批量推演引擎选择卡"],
        agent: "dispatch",
        trace: [{ agent: "dispatch", step: "准备发起多方案推演，等待确认计算引擎" }],
      };
    }

    actions.push(
      `model:exec:${JSON.stringify({
        kind: "dispatch_batch",
        scenarioId: ctx.scenarioId,
        schemeKeys: ["RULE", "OPT"],
        engine: explicitEngine,
        summary: `「${ctx.scenarioName}」多方案推演比选`,
      })}`,
    );
    say(
      `正在向远端 **${explicitEngine === "ai" ? "AI 大模型" : "机理耦合模型"}** 发起多套候选方案现场批量计算，请留意左侧顶部浮动进度条…`,
    );
    return {
      blocks,
      actions,
      thinking: [`使用 ${explicitEngine} 批量实算候选调度方案`],
      agent: "dispatch",
      trace: [{ agent: "dispatch", step: `发起 ${explicitEngine === "ai" ? "AI" : "机理"} 多方案批量实算` }],
    };
  }

  // 10) General parameter adjustment -> Staged into CUSTOM draft cleanly
  if (/预泄|开度|分洪|触发|腾库/.test(t) && (/\d/.test(t) || /加大|试算/.test(t))) {
    const patch: Partial<SimParams> = {};
    const desc: string[] = [];
    const parsedNum = num(t);
    if (/预泄/.test(t)) {
      const v = parsedNum ?? Math.min(200, ctx.customDraftParams.preRelease + 40);
      patch.preRelease = v;
      desc.push(`全局预泄 ${v} m³/s`);
    }
    if (/北湖/.test(t) && /触发|提前|启用/.test(t)) {
      const v = parsedNum ?? 6.3;
      patch.bhTrigger = v;
      desc.push(`北湖触发水位 ${v} m`);
    }
    if (/南湖/.test(t) && /触发|提前|启用/.test(t)) {
      const v = parsedNum ?? 6.7;
      patch.nhTrigger = v;
      desc.push(`南湖触发水位 ${v} m`);
    }
    if (/德清|开度|闸/.test(t)) {
      const raw = parsedNum ?? 85;
      patch.dqGate = raw > 1 ? raw / 100 : raw;
      desc.push(`德清开度 ${(patch.dqGate * 100).toFixed(0)}%`);
    }
    if (desc.length) {
      actions.push(`sim:draft_params:${JSON.stringify(patch)}|${desc.join("，")}`);
      gotoWorkspace();
      setStep("dispatch");
      actions.push("wf:focus_scheme:CUSTOM");
      const hasGate = patch.bhTrigger != null || patch.nhTrigger != null || patch.dqGate != null;
      if (!explicitEngine) {
        say(`已将参数设定（**${desc.join("；")}**）写入左侧 **自定义工程调度方案**。请选择远端模型启动实算校核：`);
        pushPendingCard(
          createEnginePickBlock({
            title: "自定义调参方案实算",
            targetLabel: `${ctx.scenarioName} · ${desc.join(" / ")}`,
            hasGateHint: hasGate,
            task: {
              kind: "dispatch_scheme",
              scenarioId: ctx.scenarioId,
              schemeKey: "CUSTOM",
              force: true,
              summary: `自定义参数调整（${desc.join("，")}）`,
            },
          }),
        );
      } else {
        actions.push(
          `model:exec:${JSON.stringify({
            kind: "dispatch_scheme",
            scenarioId: ctx.scenarioId,
            schemeKey: "CUSTOM",
            force: true,
            engine: explicitEngine,
            summary: `自定义参数调整（${desc.join("，")}）`,
          })}`,
        );
        say(`已应用自定义参数（**${desc.join("；")}**），正在调用 **${explicitEngine === "ai" ? "AI 大模型" : "机理耦合模型"}** 现场实算…`);
      }
      return { blocks, actions, thinking: [`配置自定义方案参数：${desc.join("，")}`], agent: "dispatch" };
    }
  }

  if (/恢复基准|恢复常规|重置方案/.test(t)) {
    actions.push(`sim:activate_scheme:RULE:${ctx.selectedEngine}`);
    if (ws) {
      setStep("dispatch");
      actions.push("wf:focus_scheme:RULE");
    }
    say("已切换回 **调令调度**。");
    return { blocks, actions, thinking: ["恢复调令调度"], agent: "dispatch" };
  }

  if (/暂停|停一下/.test(t)) {
    actions.push("sim:pause");
    say("时间轴演进已暂停。");
    return { blocks, actions, thinking: ["暂停时间轴播放"], agent: "coordinator" };
  }
  if (/继续|播放|开始推演/.test(t) && !/模型|计算|方案/.test(t)) {
    actions.push("sim:play");
    say("时间轴演进已开始播放。");
    return { blocks, actions, thinking: ["启动时间轴播放"], agent: "coordinator" };
  }
  if (/快进|加速|速度/.test(t)) {
    actions.push("sim:speed:6");
    say("时间轴演进倍速已调至 `6 h/s`。");
    return { blocks, actions, thinking: ["切换 6 h/s 倍速"], agent: "coordinator" };
  }

  // 11) Direct Live Model Run Request OR User Directly Said "使用AI大模型快算" / "使用机理耦合模型精算"
  const isSwitchDefaultOnly = /(?:默认引擎|默认模型)/.test(t) && /(?:切|换|设为)/.test(t);
  if (
    !isSwitchDefaultOnly &&
    (/启动.*(?:实算|计算|模型)|现场.*(?:实算|计算)|实算当前|跑一下模型|开始计算/.test(t) ||
      (explicitEngine && (/快算|精算|实算|计算|跑|运行|校核|推演|模拟|复盘/.test(t) || t.length <= 16)))
  ) {
    gotoWorkspace();
    const onDispatch = ctx.currentStep === "dispatch";
    const targetScheme = onDispatch
      ? ctx.focusedSchemeKey || (ctx.customDraftRules.length > 0 ? "CUSTOM" : ctx.schemeKey === "RULE" || ctx.schemeKey === "BASE" ? "OPT" : ctx.schemeKey)
      : "RULE";
    const targetScId = ctx.currentStep === "history" ? ctx.selectedHistoryId : ctx.scenarioId;
    const targetSc = ctx.allScenarios.find((s) => s.id === targetScId) ?? ctx.scenarioObj;

    const task: PendingAgentModelTask = onDispatch
      ? {
          kind: "dispatch_scheme",
          scenarioId: ctx.scenarioId,
          schemeKey: targetScheme,
          useM3Optimal: targetScheme === "OPT",
          summary: `调度方案「${getSchemeProfile(targetScheme).title}」`,
        }
      : {
          kind: "baseline",
          scenarioId: targetSc.id,
          isHistory: targetSc.kind === "history",
          targetStep: "warning",
          summary: `「${targetSc.name}」洪水预警基线计算`,
        };

    if (!explicitEngine) {
      say(`准备对 **${task.summary}** 启动模型计算，请在下方卡片确认选择引擎：`);
      pushPendingCard(
        createEnginePickBlock({
          title: onDispatch ? "调度方案现场计算" : "洪水预警基线计算",
          targetLabel: task.summary,
          precomputedEngines: !onDispatch
            ? { ai: ctx.isPrecomputedReady(targetSc.id, "ai"), mech: ctx.isPrecomputedReady(targetSc.id, "mech") }
            : undefined,
          task,
        }),
      );
      return { blocks, actions, thinking: ["展示计算引擎确认卡片"], agent: onDispatch ? "dispatch" : "hydro" };
    }

    actions.push(`model:exec:${JSON.stringify({ ...task, engine: explicitEngine })}`);
    say(
      `正在调用 **${explicitEngine === "ai" ? "AI 洪涝大模型 (River-GFNO)" : "机理耦合模型 (SWMM-ANUGA)"}** 执行 **${task.summary}**，请留意左侧实时进度…`,
    );
    return {
      blocks,
      actions,
      thinking: [`使用 ${explicitEngine} 执行 ${task.summary}`],
      agent: onDispatch ? "dispatch" : "hydro",
      trace: [{ agent: "hydro", step: `启动 ${explicitEngine === "ai" ? "AI 大模型" : "机理耦合模型"} 计算` }],
    };
  }

  if (isSwitchDefaultOnly && explicitEngine) {
    actions.push(`sim:model:${explicitEngine === "ai" ? "ai" : "physical"}`);
    say(`已将默认计算引擎切换为 **${explicitEngine === "ai" ? "AI 洪涝大模型 (River-GFNO)" : "机理耦合模型 (SWMM-ANUGA)"}**。`);
    return { blocks, actions, thinking: ["切换默认计算模型"], agent: "hydro" };
  }

  if (/评判|评价|回顾|历史调度/.test(t)) {
    gotoWorkspace();
    actions.push("wf:open_history");
    blocks.push({ t: "table", title: "东苕溪 5 场典型大洪水历史调度评判", head: HISTORY_HEAD, rows: HISTORY_ROWS });
    blocks.push({ t: "timeline", title: "流域防洪调度体系演进脉络", items: HISTORY_TIMELINE });
    say(HISTORY_SUMMARY);
    blocks.push(
      buildStageNextActions({
        step: "history",
        isHistorical: true,
        scenarioId: ctx.scenarioId,
        selectedHistoryId: ctx.selectedHistoryId,
        schemeKey: ctx.schemeKey,
        safetyOverall: ctx.audit.overall,
      }),
    );
    return { blocks, actions, thinking: ["汇总历史调度评判并展开复盘页"], agent: "doc" };
  }

  if (/调令|word|Word|拟稿|签发|导出/.test(t)) {
    gotoWorkspace();
    setStep("order");
    if (/下载|导出|word|Word|生成|签发/.test(t)) {
      actions.push("order:generate");
      say("已切至 **调令发布 (`order`)** 页并生成导出正式 Word (`.docx`) 防洪调度令（含基线与当前方案量化削峰对比及分工程指令表）。");
    } else {
      say("已切至 **调令发布 (`order`)** 页预览正式防洪调度令。");
      blocks.push({
        t: "actions",
        items: [{ label: "生成并下载正式 Word 调令", act: "ask:生成并下载正式 Word 调令", tone: "primary" }],
      });
    }
    return { blocks, actions, thinking: ["切至调令发布页"], agent: "doc" };
  }

  // 12) Flood Warning / Engineering Operation Status / Station Query
  if (
    /预警|风险|安不安全|安全|体检|工况|闸门|开度|下泄|蓄洪|对比曲线|过程线|瓶窑|余杭|德清|洛舍|长乐|潘板|汪家埠|庄村|何家陡门|杭长桥|青山|水涛庄|四岭|对河口|南湖|北湖|水位|水情|流量|断面/.test(
      t,
    ) ||
    ctx.spatialAnchor
  ) {
    const alias =
      NODE_ALIAS.find(([re]) => re.test(t)) ??
      (ctx.spatialAnchor ? NODE_ALIAS.find(([re]) => re.test(ctx.spatialAnchor!.name)) : undefined);
    const fz = alias ? null : fuzzyStation(t, ctx);
    if (fz?.corrected) say(`已按近似测站 **${fz.name}** 查询。`);

    if (alias && !/洪水预警情况|全流域/.test(t)) {
      const nodeKey = alias[1];
      const nodeLabel = alias[2];
      const c = ctx.cur(nodeKey);
      const ser = ctx.result?.series[nodeKey];
      const baseSer = ctx.result?.baseSeries[nodeKey];
      const pkLv = Math.max(...(ser?.level ?? [c.level]));
      const basePkLv = Math.max(...(baseSer?.level ?? [pkLv]));
      const pkQ = Math.max(...(ser?.flow ?? [c.flow]));
      const sec = KEY_SECTIONS.find((s) => s.key === nodeKey);
      const fl = RSV_FL[nodeKey];

      const settings = buildSchemeEngineeringSettings({
        schemeKey: ctx.schemeKey,
        scenario: ctx.scenarioObj,
        customParams: ctx.params,
        customRules: ctx.dispatchRules,
        computedResult: ctx.result,
      });
      const engItem = settings.items.find(
        (it) =>
          it.assetKey === nodeKey ||
          (it.assetKey === "SL_STZ" && (nodeKey === "SL" || nodeKey === "STZ" || nodeKey === "DHK")) ||
          (it.assetKey === "BH" && (nodeKey === "BH" || nodeKey === "ZC")),
      );

      const rows: [string, string][] = [
        ["当前时刻水位 / 流量", `${fmt(c.level)} m / ${fmt(c.flow, 1)} m³/s`],
        [
          "本轮峰值水位",
          ctx.schemeKey !== "BASE" && Math.abs(pkLv - basePkLv) >= 0.01
            ? `${fmt(basePkLv)} m → ${fmt(pkLv)} m（${pkLv < basePkLv ? `▼${(basePkLv - pkLv).toFixed(2)}` : `▲${(pkLv - basePkLv).toFixed(2)}`} m）`
            : `${fmt(pkLv)} m`,
        ],
        ["最大流量（下泄/过流）", `${fmt(pkQ, 1)} m³/s`],
      ];
      if (sec) {
        rows.push(["警戒 / 保证水位", `${sec.warn.toFixed(2)} / ${sec.guar.toFixed(2)} m`]);
      } else if (fl != null) {
        rows.push(["水库汛限水位", `${fl.toFixed(2)} m（${pkLv > fl ? `超汛限 +${(pkLv - fl).toFixed(2)}m` : "汛限以下安全"}）`]);
      } else if (nodeKey === "BH" || nodeKey === "NH") {
        const cap = nodeKey === "BH" ? 2050 : 2413;
        const maxVol = Math.max(...(ser?.vol ?? [0]));
        rows.push(["滞洪区累计蓄洪 / 容积", `${maxVol.toFixed(0)} / ${cap} 万m³`]);
      }
      if (engItem) {
        rows.push(["当前工程控制设定", engItem.settingText]);
      }

      const tone = sec
        ? pkLv > sec.guar
          ? "red"
          : pkLv > sec.warn
            ? "amber"
            : "green"
        : fl != null
          ? pkLv > fl + 0.05
            ? "amber"
            : "green"
          : "cyan";

      blocks.push({
        t: "card",
        title: `${nodeLabel} · 水情与运行工况（${ctx.scenarioName}）`,
        tone,
        rows,
      });

      const wantPopupOnDispatch = ctx.currentStep === "dispatch" || /对比曲线|弹窗|流量曲线/.test(t);
      if (wantPopupOnDispatch) {
        gotoWorkspace();
        setStep("dispatch");
        const metric = /流量|下泄|过流/.test(t) && !/水位/.test(t) ? "flow" : "level";
        actions.push(`wf:popup_station:${nodeKey}:${metric}`);
        say(`已在 **调度推演** 底图定位 **${nodeLabel}** 并原位弹出 **方案 vs 基线${metric === "flow" ? "流量" : "水位"}对比过程线**。`);
      } else {
        actions.push(`sim:section:${nodeKey}`);
        if (ws && /预警|风险|峰值|超保|超警/.test(t)) setStep("warning");
        say(`已定位 **${nodeLabel}**：当前水位 **${fmt(c.level)} m**，峰值水位 **${fmt(pkLv)} m**，最大流量 **${fmt(pkQ, 1)} m³/s**。`);
        blocks.push({
          t: "actions",
          items: [
            { label: `📍 在调度底图弹出${nodeLabel}水位对比曲线`, act: `direct:popup_station:${nodeKey}:level`, tone: "primary" },
            { label: `🌊 查看${nodeLabel}流量过程线`, act: `direct:popup_station:${nodeKey}:flow` },
          ],
        });
      }
    } else {
      const au = ctx.baseAudit;
      gotoWorkspace();
      setStep("warning");
      // 若当前情景命中 A 类预存但尚未加载真实结果，顺手加载预存结果
      const preMech = ctx.isPrecomputedReady(ctx.scenarioId, "mech");
      const preAi = ctx.isPrecomputedReady(ctx.scenarioId, "ai");
      if (!ctx.result?.realMeta || ctx.result.realMeta.source === "local-derived") {
        if (preMech || preAi) {
          const eng: RealEngineChoice = preMech ? "mech" : "ai";
          actions.push(
            `model:exec:${JSON.stringify({
              kind: "baseline",
              scenarioId: ctx.scenarioId,
              targetStep: "warning",
              engine: eng,
              summary: `「${ctx.scenarioName}」洪水预警基线`,
            })}`,
          );
        }
      }

      blocks.push({
        t: "card",
        title: `全流域洪水预警体检单 · ${ctx.scenarioName}`,
        tone: au.overall === "danger" ? "red" : au.overall === "warn" ? "amber" : "green",
        rows: [
          ["总体判断", au.headline],
          ["超保证 / 超警戒断面", `${au.guarCount} 处 / ${au.warnCount} 处`],
          ["超汛限水库", `${au.rsvOverCount} 座`],
          ["瓶窑基线峰值", `${fmt(ctx.result?.baseMetrics.pyPeak ?? ctx.result?.metrics.pyPeak ?? 0)} m（警戒 5.66m / 保证 6.66m）`],
          ["基线预估淹没面积", `${fmt(ctx.result?.baseMetrics.inundKm2 ?? 0, 1)} km²（已扣除常年河槽水面）`],
        ],
      });
      say(`已在左侧展开 **洪水预警 (` + "`warning`" + `)** 视图：**${au.headline}**。`);

      const isLocalUncomputed = (!ctx.result?.realMeta || ctx.result.realMeta.source === "local-derived") && !preMech && !preAi;
      if (isLocalUncomputed) {
        pushPendingCard(
          createEnginePickBlock({
            title: "启动真实模型洪水预警实算",
            targetLabel: `${ctx.scenarioName}（${ctx.scenarioObj.hours}h）`,
            detail: "当前右侧体检单为本地快速概化初值，点击下方任一引擎即可调用远端集群获取 32 万网格精确淹没与断面洪峰。",
            task: {
              kind: "baseline",
              scenarioId: ctx.scenarioId,
              targetStep: "warning",
              summary: `「${ctx.scenarioName}」洪水预警基线计算`,
            },
          }),
        );
      } else {
        blocks.push(
          buildStageNextActions({
            step: "warning",
            isHistorical: ctx.scenarioObj.kind === "history",
            scenarioId: ctx.scenarioId,
            selectedHistoryId: ctx.selectedHistoryId,
            schemeKey: ctx.schemeKey,
            safetyOverall: au.overall,
          }),
        );
      }
    }
    return { blocks, actions, thinking: ["切换左侧画布并输出风险体检/工程工况"], agent: "hydro" };
  }

  if (/驾驶舱/.test(t)) {
    actions.push("nav:/");
    say("已切换至 **态势感知驾驶舱 (`/`)**（展示流域实时水工情、未来 24h 实时外延趋势与 5508 格点气象云图）。");
    return { blocks, actions, thinking: ["切换至态势感知驾驶舱"], agent: "coordinator" };
  }

  blocks.push(...buildWorkflowGuideBlocks(ctx));
  return { blocks, actions, thinking: ["展示 Web-V4 业务流程指引"], agent: "coordinator" };
}
