import type {
  AgentRole,
  AgentTraceStep,
  Block,
  DispatchAssetKey,
  DispatchRule,
  DispatchRuleAction,
  HitlProposal,
  NodeKey,
  PendingAgentModelTask,
  RealEngineChoice,
  SimParams,
  WorkflowStage,
} from "./types";
import {
  ASSET_LABEL_MAP,
  buildStageNextActions,
  buildWorkflowGuideBlocks,
  chooseBestScheme,
  createEnginePickBlock,
  detectExplicitEngine,
  type EngineCtx,
  type Surface,
} from "./agentEngine";
import {
  DISPATCH_SCHEME_POOL,
  buildSchemeEngineeringSettings,
  getSchemeProfile,
} from "./dispatchSchemes";
import { SCHEME_PRESETS, DEFAULT_PARAMS, createCustomScenario } from "./scenarios";
import { useSim } from "../stores/sim";
import { useWorkflow } from "../stores/workflow";
import { KEY_SECTIONS, NODE_NAME, RSV_FL, runSim } from "./sim";
import { fmt } from "./geo";

/**
 * LLM 主链路：OpenAI 兼容 chat/completions + tool-calling。
 * 全面掌握 Web-V4 双顶层视图与 6 大工作台阶段（实时态势 live / 气象预报 meteo / 洪水预警 warning / 调度推演 dispatch / 调令发布 order / 历史复盘 history）、
 * A/B 双模分级模型任务流（AI 洪涝大模型 vs 机理耦合模型）以及 7 槽位调度方案池。
 */
export interface LlmCfg {
  baseUrl: string;
  key: string;
  model: string;
}
export interface LlmOut {
  blocks: Block[];
  thinking: string[];
  agent?: AgentRole;
  trace?: AgentTraceStep[];
}

const NODE_KEYS: NodeKey[] = [
  "PY", "YH", "DQ", "CL", "PB", "WJB", "ZC", "HJ", "DQJ", "OUT",
  "QS", "STZ", "SL", "DHK", "BH", "NH",
];
const DISPATCH_ASSETS: DispatchAssetKey[] = ["QS", "STZ", "SL", "DHK", "NH", "BH", "ZC", "DQ", "LS"];
const SCHEME_KEYS = ["RULE", "OPT", "CUSTOM", "BASE", "M3_OPT"] as const;
const ENGINE_PARAM_SCHEMA = {
  type: "string",
  enum: ["ai", "mech"],
  description:
    "计算模型引擎（ai=AI洪涝大模型River-GFNO约20s快算，mech=机理耦合模型SWMM-ANUGA五闸一二维水动力精算）。仅当用户原话明确指定了使用 AI 还是机理模型时传入；未指明时留空，系统会自动渲染模型选择交互卡供用户一键点击确认。",
};
const WORKFLOW_STAGES: WorkflowStage[] = ["live", "meteo", "history", "warning", "dispatch", "order"];

let llmHitlSeq = 0;

function buildTools(surface: Surface) {
  const sim = useSim();
  const forecastList = sim.forecastScenarios.map((s) => `${s.id}=${s.name}(${s.hours}h)`).join("；");
  const historyList = sim.historicalScenarios.map((s) => `${s.id}=${s.name}(${s.hours}h)`).join("；");
  const schemeList = DISPATCH_SCHEME_POOL.map((p) => `${p.key}=${p.title}`).join("；");

  const tools: any[] = [
    {
      type: "function",
      function: {
        name: "explain_workflows",
        description: "当用户询问平台有哪些业务流程、你能做什么、如何操作防洪预报调度或请求功能介绍/帮助时调用，输出 Web-V4 全业务流程总览卡与快捷跳转按钮。",
        parameters: { type: "object", properties: {} },
      },
    },
    {
      type: "function",
      function: {
        name: "open_history_review",
        description: "当用户要求进行历史典型事件复盘、查看 5 场历史大洪水列表或复盘某场特定历史台风/梅雨洪水（99梅雨/菲特/利奇马/烟花/白海豚）时调用。",
        parameters: {
          type: "object",
          properties: {
            eventId: {
              type: "string",
              description: `可选：具体历史场次 ID（${historyList}）；若未指定具体哪一场则留空`,
            },
            enterSimulation: {
              type: "boolean",
              description: "若用户同时要求立即查看该历史场次的洪水预警体检或进入调度推演复盘则传 true；仅打开历史复盘档案页传 false",
            },
            targetStep: {
              type: "string",
              enum: ["history", "warning", "dispatch"],
              description: "目标视图：history=历史复盘档案页，warning=洪水预警体检，dispatch=调度推演复盘",
            },
            engine: ENGINE_PARAM_SCHEMA,
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "run_planned_simulation",
        description: "当用户说“按预定计划模拟”、“全流程推演”、“按预案自动模拟”时调用：驱动左侧画布依次跨阶段演进（装载降雨/历史场次 → 洪水预警基线实算 → 若超警自动投入最优预案联合削峰 → 可选直达调令预览）。",
        parameters: {
          type: "object",
          properties: {
            scenarioId: {
              type: "string",
              description: `可选目标情景 ID（未来预报：${forecastList}；历史场次：${historyList}）。留空则对当前激活情景执行`,
            },
            toOrder: {
              type: "boolean",
              description: "是否一路流转到调令发布(order)预览页，默认 false（停在调度推演页展示方案对比）",
            },
            engine: ENGINE_PARAM_SCHEMA,
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "set_scenario",
        description: "切换未来气象预报情景（基于省厅实时起调水位，联动刷新 5508 网格降雨云图），并可按需启动洪水预警基线计算。",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string", description: `预报情景 ID：${forecastList}` },
            step: { type: "string", enum: ["meteo", "warning"], description: "meteo=停在气象预报查看云图并准备计算，warning=进入洪水预警计算/查看" },
            engine: ENGINE_PARAM_SCHEMA,
          },
          required: ["id"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "create_custom_rain",
        description: "当用户提出不在预设列表中的新暴雨条件（如某片区多少小时降多少毫米暴雨、单峰/双峰）时，基于省厅实时起调水位合成 5508 网格自定义暴雨情景并启动预警计算。",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "简短中文情景名称，如：临安山区24h暴雨180mm" },
            hours: { type: "number", description: "降雨总历时(小时)，24/48/72，默认24" },
            totalQS: { type: "number", description: "南苕溪/临安青山分区累计面雨量 mm" },
            totalSTZ: { type: "number", description: "中苕溪/水涛庄分区累计面雨量 mm" },
            totalSL: { type: "number", description: "北苕溪/四岭分区累计面雨量 mm" },
            totalPL: { type: "number", description: "下游平原累计面雨量 mm" },
            peakAt: { type: "number", description: "峰现位置 0.25~0.85，默认0.55" },
            doublePeak: { type: "boolean", description: "是否双峰暴雨，默认false" },
            engine: ENGINE_PARAM_SCHEMA,
          },
          required: ["name", "hours", "totalQS", "totalSTZ", "totalSL", "totalPL"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "diagnose_risk",
        description: "查询洪水预警情况、开展全流域四道防线风险体检（超保证/超警戒断面、超汛限水库、32万三角网二维淹没面积），并切至洪水预警(warning)页。",
        parameters: {
          type: "object",
          properties: {
            runRemoteIfUncomputed: {
              type: "boolean",
              description: "若当前情景尚未经过真实模型计算，是否弹出引擎选择卡/启动计算，默认 true",
            },
            engine: ENGINE_PARAM_SCHEMA,
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "add_dispatch_rule",
        description: "下达具体水库或水闸的分时段工程调度指令（装入调度推演页「自定义工程调度方案」并启动模型实算，如：青山水库未来6小时按80 m³/s下泄、德清大闸开度调至85%、北湖分洪触发水位调至6.4m）。",
        parameters: {
          type: "object",
          properties: {
            asset: {
              type: "string",
              enum: DISPATCH_ASSETS,
              description: "QS=青山水库, STZ=水涛庄水库, SL=四岭水库, DHK=对河口水库, DQ=德清大闸, LS=洛舍大闸, BH=北湖分洪闸, NH=南湖分洪闸, ZC=庄村分洪闸",
            },
            action: {
              type: "string",
              enum: ["release_flow", "pre_drop", "gate_open", "divert_trigger"],
              description: "release_flow=水库控泄流量(m³/s), pre_drop=水库起调预降(m), gate_open=闸门开度(0~1或0~100), divert_trigger=滞洪区触发水位(m)",
            },
            value: { type: "number", description: "设定数值（流量m³/s、水位m或开度百分比）" },
            startHour: { type: "number", description: "开始小时（如未来6小时则为0）" },
            endHour: { type: "number", description: "结束小时（如未来6小时则为6）" },
            note: { type: "string", description: "简明中文指令说明" },
            engine: ENGINE_PARAM_SCHEMA,
          },
          required: ["asset", "action", "value", "startHour", "endHour", "note"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "apply_scheme",
        description: `选择并计算/切换调度推演页 7 槽位方案池中的某套方案（${schemeList}），或微调全局自定义参数。若该方案已实算过则直接零延迟切换右侧展示；未实算则启动实算或弹出模型选择卡。`,
        parameters: {
          type: "object",
          properties: {
            preset: {
              type: "string",
              enum: [...SCHEME_KEYS],
              description: `目标方案编码：${schemeList}`,
            },
            preRelease: { type: "number", description: "可选：自定义全局预泄流量 m³/s" },
            initDrop: { type: "number", description: "可选：自定义起调预降水位 m" },
            bhTrigger: { type: "number", description: "可选：自定义北湖分洪触发水位 m" },
            nhTrigger: { type: "number", description: "可选：自定义南湖分洪触发水位 m" },
            dqGate: { type: "number", description: "可选：自定义德清大闸开度(0~1或0~100)" },
            forceRecalc: { type: "boolean", description: "当用户明确要求重新计算时传 true" },
            note: { type: "string" },
            engine: ENGINE_PARAM_SCHEMA,
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "compare_schemes",
        description: "对当前降雨情景开展优化调度与调令调度等多方案推演比选。",
        parameters: {
          type: "object",
          properties: {
            useM3Optimal: { type: "boolean", description: "若仅单独运行 M2+M3 三库优化调度寻优方案则传 true；批量对比预设方案集传 false" },
            engine: ENGINE_PARAM_SCHEMA,
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "query_water",
        description: "查询指定控制断面、骨干水库或蓄滞洪区/水闸的水位、流量、防洪阈值、工程控制设定，并支持在调度推演底图原位弹出「方案 vs 基线」水位/流量对比过程线。",
        parameters: {
          type: "object",
          properties: {
            node: {
              type: "string",
              enum: NODE_KEYS,
              description: NODE_KEYS.map((k) => `${k}=${NODE_NAME[k]}`).join("；"),
            },
            openPopupOnDispatch: {
              type: "boolean",
              description: "若用户处于调度推演或希望在地图上弹出该测站方案对比曲线则传 true",
            },
            metric: {
              type: "string",
              enum: ["level", "flow"],
              description: "弹窗默认展示指标：level=水位(m)，flow=流量(m³/s)",
            },
          },
          required: ["node"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "generate_order",
        description: "切至调令发布(order)页并一键生成下载正式防洪调度令 Word (.docx) 文档。",
        parameters: { type: "object", properties: {} },
      },
    },
    {
      type: "function",
      function: {
        name: "navigate",
        description: "切换顶层视图：cockpit=态势感知驾驶舱(/)，workspace=预报调度智能体(/workspace)。",
        parameters: {
          type: "object",
          properties: { page: { type: "string", enum: ["cockpit", "workspace"] } },
          required: ["page"],
        },
      },
    },
  ];

  if (surface === "workspace") {
    tools.push(
      {
        type: "function",
        function: {
          name: "set_workflow_step",
          description: "切换工作台左侧 6 大动态业务画布：live(实时态势) / meteo(气象预报) / history(历史复盘) / warning(洪水预警) / dispatch(调度推演) / order(调令发布)。",
          parameters: {
            type: "object",
            properties: {
              step: { type: "string", enum: WORKFLOW_STAGES },
              focusSchemeKey: {
                type: "string",
                enum: [...SCHEME_KEYS],
                description: "当切至 dispatch 时可选：左栏手风琴默认展开的方案卡片",
              },
              node: { type: "string", enum: NODE_KEYS },
              resetRealtime: { type: "boolean", description: "回到 live 时若需退出历史复盘恢复实时起调则传 true" },
            },
            required: ["step"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "propose_scheme",
          description: "快速试算一个调度建议并在对话中输出【待指挥确认采纳】对比卡，待值班员点击采纳后转入模型校核。",
          parameters: {
            type: "object",
            properties: {
              preset: { type: "string", enum: Object.keys(SCHEME_PRESETS) },
              preRelease: { type: "number" },
              bhTrigger: { type: "number" },
              nhTrigger: { type: "number" },
              dqGate: { type: "number" },
              title: { type: "string" },
              summary: { type: "string" },
            },
            required: ["title", "summary"],
          },
        },
      },
    );
  }
  return tools;
}

function systemPrompt(ctx: EngineCtx, surface: Surface): string {
  const sim = useSim();
  const wf = useWorkflow();
  const audit = sim.safetyAudit;
  const activeRules = sim.schemeKey === "CUSTOM" ? sim.dispatchRules : sim.customDraftRules;
  const rulesText = activeRules.length
    ? activeRules.map((r) => `${r.assetName}(T+${r.startHour}~${r.endHour}h:${r.note})`).join("；")
    : "无自定义分时段指令";

  const computedSchemes = DISPATCH_SCHEME_POOL.map((p) => {
    const aiOk = sim.hasRealSchemeForEngine(p.key, "ai");
    const mechOk = sim.hasRealSchemeForEngine(p.key, "mech");
    const tag = aiOk && mechOk ? "AI+机理已算" : aiOk ? "AI已算" : mechOk ? "机理已算" : "待计算";
    return `${p.key}(${p.title.split("（")[0]}:${tag})`;
  }).join("、");

  const anchorLine = ctx.spatialAnchor
    ? `\n- 当前地图锚定测站：${ctx.spatialAnchor.name}（类型：${ctx.spatialAnchor.type}）`
    : "";

  return `你是东苕溪流域大模型（V5）的预报调度智能体。你必须清楚掌握平台全部业务流程并精准联动左侧画布。

【一、平台全流程架构（必须熟知）】
1. 顶层双视图：
   - 态势感知驾驶舱（/）：实时水雨工情态势 + 未来 24h 实时趋势 + 流域降雨云图。
   - 预报调度智能体（/workspace）：左侧 6 阶段统一「左控右图/右览」业务画布 + 右侧常驻智能体协同对话。
2. 6 大业务阶段：
   - ① 实时态势（live）：流域实时水雨工情与空间底图。
   - ② 气象预报（meteo）：降雨情景选择/自定义暴雨 + 分区面雨量 + 全高气象降雨云图。
   - ③ 洪水预警（warning）：全流域风险体检单 + 断面过程线/河道纵剖面双模图表 + 二维淹没演进底图。
   - ④ 调度推演（dispatch）：左栏三类核心调度方案池——优化调度(OPT)、调令调度(RULE)、自定义调度(支持弹窗编排可拖拽多规则并命名保存入池)，支持多方案加入对比并在左栏原位切换为对比面板；右栏全幅二维淹没底图与单列可滑动重点站点。
   - ⑤ 调令发布（order）：左栏签发审核与导出，右栏 A4 红头 Word 公文实时预览与 .docx 导出。
   - ⑥ 历史复盘（history）：5 场历史典型洪水（1999 梅雨、2013 菲特、2019 利奇马、2021 烟花、2026 白海豚）折叠手风琴切换，原位联动洪水演进、调度推演与复盘精度评估。

【二、当前状态】
- 当前所在视图：${surface === "cockpit" ? "态势感知驾驶舱(/)" : `${wf.stepDef.title}(${wf.step})`}
- 当前激活情景：${ctx.scenarioName}（ID=${ctx.scenarioId}，${sim.isHistorical ? "历史复盘模式" : "预报主线"}，历时 ${sim.scenario.hours}h）
- 当前生效调度方案：${sim.schemeName}（当前规则：${rulesText}）
- 方案计算状态：${computedSchemes}
- 全流域安全结论：${audit.headline}（调令基线瓶窑峰值 ${sim.result?.baseMetrics.pyPeak.toFixed(2) ?? "-"}m，当前方案瓶窑峰值 ${sim.result?.metrics.pyPeak.toFixed(2) ?? "-"}m）${anchorLine}

【三、行为铁律】
1. 凡是可以通过工具切换视图、查询水情、装载情景、选择调度方案或下达指令的请求，必须先调用对应工具驱动左侧画布同步响应，切勿只口头回答不调工具！
2. 涉及需要现场计算的操作若用户未明确说出用“AI”还是“机理”，不传 engine 参数让用户通过确认卡选择即可。
3. 严禁编造未经计算的水位、流量或削峰数据，表述专业、精炼。`;
}

export async function postChatCompletions(
  cfg: LlmCfg,
  payload: Record<string, any>,
  timeoutMs = 45000,
): Promise<any> {
  const base = cfg.baseUrl.replace(/\/$/, "");
  const proxyUrl = `${import.meta.env.BASE_URL}api/llm/chat/completions`;
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeoutMs);
  const body = JSON.stringify(payload);
  try {
    let res = await fetch(proxyUrl, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.key}`,
        "x-llm-base-url": base,
      },
      body,
    });
    if (res.status === 404 || res.status === 405) {
      res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.key}`,
        },
        body,
      });
    }
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      let detail = "";
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          detail =
            parsed?.error?.message ||
            parsed?.message ||
            (typeof parsed?.error === "string" ? parsed.error : "");
        } catch {
          detail = raw.slice(0, 160);
        }
      }
      throw new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ""}`);
    }
    return await res.json();
  } finally {
    clearTimeout(to);
  }
}

async function chat(cfg: LlmCfg, messages: any[], tools: any[]): Promise<any> {
  return postChatCompletions(cfg, { model: cfg.model, messages, tools, temperature: 0.2 }, 45000);
}

export async function llmRun(opts: {
  text: string;
  surface: Surface;
  ctx: EngineCtx;
  cfg: LlmCfg;
  providerName: string;
  history: { role: "user" | "assistant"; content: string }[];
  exec: (action: string) => Promise<void>;
}): Promise<LlmOut> {
  const { text, surface, ctx, cfg, exec } = opts;
  const sim = useSim();
  const wf = useWorkflow();
  const thinking: string[] = [`接入大模型调度助手（${cfg.model}）`];
  const trace: AgentTraceStep[] = [];
  const extraBlocks: Block[] = [];
  let activeAgent: AgentRole = "coordinator";
  const tools = buildTools(surface);
  const messages: any[] = [
    { role: "system", content: systemPrompt(ctx, surface) },
    ...opts.history.slice(-8),
    { role: "user", content: text },
  ];
  let finalText = "";
  let toolCount = 0;

  const registerPendingCard = async (card: Block & { t: "engine_pick" }) => {
    await exec(`model:pending:${JSON.stringify(card.proposal.task)}`);
    // 防止单轮多工具重复推入多张确认卡：保留最新一张
    for (let idx = extraBlocks.length - 1; idx >= 0; idx--) {
      if (extraBlocks[idx].t === "engine_pick") extraBlocks.splice(idx, 1);
    }
    extraBlocks.push(card);
  };

  for (let round = 0; round < 4; round++) {
    const j = await chat(cfg, messages, tools);
    const msg = j.choices?.[0]?.message;
    if (!msg) throw new Error("空响应");
    const calls = msg.tool_calls ?? [];
    if (!calls.length) {
      finalText = msg.content ?? "";
      break;
    }
    messages.push(msg);

    for (const c of calls) {
      const name = c.function?.name ?? "";
      let args: any = {};
      try {
        args = JSON.parse(c.function?.arguments ?? "{}");
      } catch {
        /* ignore */
      }
      toolCount++;
      let result: any = { ok: true };

      // 严格检验用户本轮原话是否明确指定了 AI 或机理引擎（防止大模型替用户擅自填 engine）
      const resolvedEngine: RealEngineChoice | null = detectExplicitEngine(text, true);

      if (name === "explain_workflows") {
        const guide = buildWorkflowGuideBlocks(ctx);
        // 仅注入结构化总览卡与动作按钮，正文交给 LLM 或保留简洁导览
        for (const b of guide) {
          if (b.t === "card" || b.t === "actions") extraBlocks.push(b);
        }
        activeAgent = "coordinator";
        trace.push({ agent: "coordinator", step: "梳理 Web-V4 双视图与 6 大业务阶段全流程" });
        result = {
          顶层双视图: ["态势感知驾驶舱(/)", "预报调度智能体(/workspace)"],
          智能体6大阶段: ["live(实时态势)", "meteo(气象预报)", "warning(洪水预警)", "dispatch(调度推演)", "order(调令发布)", "history(历史复盘)"],
          调度方案分类: ["OPT:优化调度", "RULE:调令调度", "CUSTOM:自定义调度"],
          双模型引擎: ["AI洪涝大模型(River-GFNO, ~20s快算)", "机理耦合模型(SWMM-ANUGA, 五闸一二维水动力精算)"],
          提示: "下方已自动附上流程总览卡与各阶段一键跳转按钮，请用简练中文概括主线流程即可。",
        };
      } else if (name === "open_history_review") {
        if (surface !== "workspace") await exec("nav:/workspace");
        await exec("wf:open_history");
        const validEventId =
          args.eventId && sim.historicalScenarios.some((s) => s.id === args.eventId) ? String(args.eventId) : "";

        if (validEventId) {
          await exec(`wf:select_history:${validEventId}`);
          await exec(`sim:scenario:${validEventId}`);
          const wantEnter = Boolean(args.enterSimulation) || args.targetStep === "warning" || args.targetStep === "dispatch";
          const targetStep: WorkflowStage = args.targetStep === "dispatch" ? "dispatch" : "warning";
          if (wantEnter) {
            const preAi = sim.isPrecomputedReady(validEventId, "ai");
            const preMech = sim.isPrecomputedReady(validEventId, "mech");
            const autoEng: RealEngineChoice | null = resolvedEngine ?? (preAi ? "ai" : preMech ? "mech" : null);
            if (autoEng) {
              await exec(
                `model:exec:${JSON.stringify({
                  kind: "baseline",
                  scenarioId: validEventId,
                  isHistory: true,
                  targetStep,
                  engine: autoEng,
                  summary: `历史典型洪水「${sim.scenario.name}」复盘基线`,
                })}`,
              );
            } else {
              await registerPendingCard(
                createEnginePickBlock({
                  title: "历史典型洪水复盘计算",
                  targetLabel: `${sim.scenario.name}（${sim.scenario.hours}h）`,
                  precomputedEngines: { ai: preAi, mech: preMech },
                  task: {
                    kind: "baseline",
                    scenarioId: validEventId,
                    isHistory: true,
                    targetStep,
                    summary: `历史典型洪水「${sim.scenario.name}」复盘基线`,
                  },
                }),
              );
            }
          }
        }
        activeAgent = "coordinator";
        trace.push({
          agent: "coordinator",
          step: validEventId ? `定位历史典型洪水 ${validEventId}（当前画布：${wf.step}）` : "展开历史典型事件复盘专页",
        });
        result = {
          当前画布: wf.step,
          可选5场历史典型洪水: sim.historicalScenarios.map((s) => ({
            id: s.id,
            name: s.name,
            hours: s.hours,
            targetPyPeakM: s.target,
            aiPrecomputedReady: sim.isPrecomputedReady(s.id, "ai"),
          })),
          当前选中场次: wf.selectedHistoryId,
          基线瓶窑峰值m: sim.result ? +sim.result.baseMetrics.pyPeak.toFixed(2) : null,
          结果来源: sim.resultSourceBadge.label,
        };
      } else if (name === "run_planned_simulation") {
        if (surface !== "workspace") await exec("nav:/workspace");
        const targetId =
          args.scenarioId && sim.allScenarios.some((s) => s.id === args.scenarioId)
            ? String(args.scenarioId)
            : wf.step === "history"
              ? wf.selectedHistoryId
              : sim.scenarioId;
        const targetSc = sim.allScenarios.find((s) => s.id === targetId) ?? sim.scenario;
        const { bestKey, bestName, base } = chooseBestScheme(targetSc, sim.model);
        const preAi = sim.isPrecomputedReady(targetSc.id, "ai");
        const preMech = sim.isPrecomputedReady(targetSc.id, "mech");
        activeAgent = "dispatch";

        if (!resolvedEngine) {
          if (targetSc.kind === "history") {
            await exec(`wf:select_history:${targetSc.id}`);
          }
          await exec(`sim:scenario:${targetSc.id}`);
          await exec(targetSc.kind === "history" ? "wf:step:history" : "wf:step:meteo");
          await registerPendingCard(
            createEnginePickBlock({
              title: "按预定计划全流程模拟",
              targetLabel: `${targetSc.name}（${targetSc.hours}h）`,
              detail:
                base.audit.overall === "safe"
                  ? "预计基线水情安全可控，将执行预警校核并确认常规运行。"
                  : `预计基线超警，将在预警校核后自动投入推荐方案「${bestName}」削峰。`,
              hasGateHint: bestKey !== "BASE" && bestKey !== "A",
              precomputedEngines: { ai: preAi, mech: preMech },
              task: {
                kind: "choreo",
                scenarioId: targetSc.id,
                isHistory: targetSc.kind === "history",
                schemeKey: bestKey,
                toOrder: Boolean(args.toOrder),
                summary: `「${targetSc.name}」预定计划全流程模拟`,
              },
            }),
          );
          trace.push({ agent: "meteo", step: `装载「${targetSc.name}」并生成模型引擎选择确认卡` });
          result = {
            状态: "已锁定推演目标并在气泡下方生成【AI 大模型快算 / 机理耦合模型精算】交互确认卡",
            目标情景: targetSc.name,
            预定衔接方案: bestName,
            提示: "请简短告知用户目标情景已装载，点击下方确认卡中的 AI 大模型快算或机理耦合模型精算即可立即启动。",
          };
        } else {
          await exec(
            `wf:choreo:${JSON.stringify({
              scenarioId: targetSc.id,
              isHistory: targetSc.kind === "history",
              schemeKey: bestKey,
              toOrder: Boolean(args.toOrder),
              engine: resolvedEngine,
            })}`,
          );
          trace.push(
            { agent: "meteo", step: `装载「${targetSc.name}」` },
            { agent: "hydro", step: `采用 ${resolvedEngine === "ai" ? "AI 大模型" : "机理耦合模型"} 校核洪水预警基线` },
            { agent: "dispatch", step: `联动调度方案：${sim.schemeName}` },
          );
          result = {
            计算引擎: sim.resultSourceBadge.label,
            情景: sim.scenario.name,
            基线瓶窑峰值m: +sim.result!.baseMetrics.pyPeak.toFixed(2),
            采纳方案: sim.schemeName,
            调度后瓶窑峰值m: +sim.result!.metrics.pyPeak.toFixed(2),
            削峰率pct: +sim.result!.metrics.peakCutPct.toFixed(1),
            淹没面积km2: +sim.result!.metrics.inundKm2.toFixed(1),
            安全评估: sim.safetyAudit.headline,
          };
        }
      } else if (name === "set_scenario") {
        if (surface !== "workspace") await exec("nav:/workspace");
        const targetId = sim.allScenarios.some((s) => s.id === args.id) ? String(args.id) : "FC-NORMAL-24H";
        await exec(`sim:scenario:${targetId}`);
        const sc = sim.scenario;
        const preAi = sim.isPrecomputedReady(sc.id, "ai");
        const preMech = sim.isPrecomputedReady(sc.id, "mech");
        activeAgent = "meteo";

        if (sc.kind === "history") {
          await exec(`wf:select_history:${sc.id}`);
          await exec("wf:step:history");
          trace.push({ agent: "meteo", step: `切换至历史场次「${sc.name}」` });
          result = { 情景: sc.name, 当前画布: "history", ai预存就绪: preAi };
        } else if (preMech || preAi) {
          // A 类后台预存情景（如 FC-NORMAL-24H）：直接加载预存真实结果
          const eng: RealEngineChoice = resolvedEngine ?? (preMech ? "mech" : "ai");
          const targetStep: WorkflowStage = args.step === "warning" ? "warning" : "meteo";
          if (targetStep === "warning") {
            await exec(
              `model:exec:${JSON.stringify({
                kind: "baseline",
                scenarioId: sc.id,
                targetStep: "warning",
                engine: eng,
                summary: `「${sc.name}」预存洪水预警`,
              })}`,
            );
          } else {
            await exec("wf:step:meteo");
          }
          trace.push({ agent: "meteo", step: `装载 A 类预存预报情景「${sc.name}」` });
          result = {
            情景: sc.name,
            结果来源: sim.resultSourceBadge.label,
            安全结论: sim.safetyAudit.headline,
            瓶窑峰值m: +sim.result!.metrics.pyPeak.toFixed(2),
          };
        } else if (resolvedEngine) {
          await exec(
            `model:exec:${JSON.stringify({
              kind: "baseline",
              scenarioId: sc.id,
              targetStep: "warning",
              engine: resolvedEngine,
              summary: `「${sc.name}」洪水预警基线计算`,
            })}`,
          );
          trace.push({ agent: "hydro", step: `调用 ${resolvedEngine} 实算「${sc.name}」洪水预警` });
          result = {
            情景: sc.name,
            计算引擎: sim.resultSourceBadge.label,
            安全结论: sim.safetyAudit.headline,
            瓶窑基线洪峰m: +sim.result!.metrics.pyPeak.toFixed(2),
            基线淹没km2: +sim.result!.metrics.inundKm2.toFixed(1),
          };
        } else {
          await exec("wf:step:meteo");
          await registerPendingCard(
            createEnginePickBlock({
              title: "未来气象预报 → 洪水预警计算",
              targetLabel: `${sc.name}（${sc.hours}h）`,
              detail: "左侧气象预报页已同步刷新 5508 网格降雨云图，点击下方引擎即可进入洪水预警页计算。",
              task: {
                kind: "baseline",
                scenarioId: sc.id,
                targetStep: "warning",
                summary: `「${sc.name}」洪水预警基线计算`,
              },
            }),
          );
          trace.push({ agent: "meteo", step: `装载「${sc.name}」5508 雨格云图并等待选择计算模型` });
          result = {
            状态: "已在气象预报页装载 5508 网格降雨云图，并在下方生成模型引擎确认卡，待用户选择 AI 或机理引擎后计算真实洪水预警",
            情景: sc.name,
            历时h: sc.hours,
          };
        }
      } else if (name === "create_custom_rain") {
        if (surface !== "workspace") await exec("nav:/workspace");
        const sc = createCustomScenario({
          name: String(args.name || "自定义暴雨情景"),
          hours: Number(args.hours || 24),
          totals: {
            QS: Number(args.totalQS ?? 120),
            STZ: Number(args.totalSTZ ?? 110),
            SL: Number(args.totalSL ?? 110),
            PL: Number(args.totalPL ?? 90),
          },
          peakAt: args.peakAt != null ? Number(args.peakAt) : 0.55,
          double: Boolean(args.doublePeak),
        });
        await exec(`sim:custom_rain:${JSON.stringify(sc)}`);
        activeAgent = "meteo";
        if (!resolvedEngine) {
          await exec("wf:step:meteo");
          await registerPendingCard(
            createEnginePickBlock({
              title: "自定义暴雨洪水预警计算",
              targetLabel: `${sc.name}（历时 ${sc.hours}h）`,
              detail: "同源 5508 网格降雨场已生成，选定引擎后自动切入「洪水预警」求解断面洪峰与二维淹没。",
              task: {
                kind: "baseline",
                scenarioId: sc.id,
                targetStep: "warning",
                summary: `自定义暴雨「${sc.name}」洪水预警计算`,
              },
            }),
          );
          trace.push({ agent: "meteo", step: `合成「${sc.name}」5508 雨格并生成引擎选择确认卡` });
          result = {
            状态: "自定义 5508 降雨网格已在气象预报页生成，下方已渲染引擎确认卡等待用户点击选择 AI 或机理模型",
            情景名称: sc.name,
            历时h: sc.hours,
          };
        } else {
          await exec(
            `model:exec:${JSON.stringify({
              kind: "baseline",
              scenarioId: sc.id,
              targetStep: "warning",
              engine: resolvedEngine,
              summary: `自定义暴雨「${sc.name}」洪水预警计算`,
            })}`,
          );
          trace.push({ agent: "meteo", step: `构建「${sc.name}」并完成 ${resolvedEngine} 远端实算` });
          result = {
            计算引擎: sim.resultSourceBadge.label,
            情景名称: sc.name,
            历时h: sc.hours,
            安全结论: sim.safetyAudit.headline,
            瓶窑基线洪峰m: +sim.result!.metrics.pyPeak.toFixed(2),
            基线淹没km2: +sim.result!.metrics.inundKm2.toFixed(1),
          };
        }
      } else if (name === "diagnose_risk") {
        if (surface !== "workspace") await exec("nav:/workspace");
        await exec("wf:step:warning");
        activeAgent = "hydro";
        const preMech = sim.isPrecomputedReady(sim.scenarioId, "mech");
        const preAi = sim.isPrecomputedReady(sim.scenarioId, "ai");

        if (!sim.isRealResult) {
          if (preMech || preAi) {
            const eng: RealEngineChoice = resolvedEngine ?? (preMech ? "mech" : "ai");
            await exec(
              `model:exec:${JSON.stringify({
                kind: "baseline",
                scenarioId: sim.scenarioId,
                targetStep: "warning",
                engine: eng,
                summary: `「${sim.scenario.name}」洪水预警基线`,
              })}`,
            );
          } else if (resolvedEngine) {
            await exec(
              `model:exec:${JSON.stringify({
                kind: "baseline",
                scenarioId: sim.scenarioId,
                targetStep: "warning",
                engine: resolvedEngine,
                summary: `「${sim.scenario.name}」洪水预警基线计算`,
              })}`,
            );
          } else if (args.runRemoteIfUncomputed !== false) {
            await registerPendingCard(
              createEnginePickBlock({
                title: "洪水预警真实模型实算",
                targetLabel: `${sim.scenario.name}（${sim.scenario.hours}h）`,
                detail: "当前情景尚未调用远端水文水动力模型，点击下方引擎获取实算风险体检单与 32 万三角网二维淹没。",
                task: {
                  kind: "baseline",
                  scenarioId: sim.scenarioId,
                  targetStep: "warning",
                  summary: `「${sim.scenario.name}」洪水预警基线计算`,
                },
              }),
            );
          }
        }

        const au = sim.baseSafetyAudit;
        trace.push({ agent: "hydro", step: `全流域四道防线风险体检：${au.headline}` });
        result = {
          结果来源: sim.resultSourceBadge.label,
          总体状态: au.overall,
          结论: au.headline,
          超保证断面数: au.guarCount,
          超警戒断面数: au.warnCount,
          超汛限水库数: au.rsvOverCount,
          基线预估淹没km2: +(sim.result?.baseMetrics.inundKm2 ?? 0).toFixed(1),
          四道防线: au.checks,
          重点站点峰值: au.items.slice(0, 8).map((i) => ({
            站点: i.name,
            峰值m: +i.peak.toFixed(2),
            阈值: `${i.thresholdLabel}${i.threshold}m`,
            状态: i.severity,
            建议: i.advice,
          })),
        };
      } else if (name === "add_dispatch_rule") {
        if (surface !== "workspace") await exec("nav:/workspace");
        const asset = DISPATCH_ASSETS.includes(args.asset) ? (args.asset as DispatchAssetKey) : "QS";
        const action = (["release_flow", "pre_drop", "gate_open", "divert_trigger"].includes(args.action)
          ? args.action
          : "release_flow") as DispatchRuleAction;
        let val = Number(args.value ?? 80);
        const unit = action === "release_flow" ? "m³/s" : action === "gate_open" ? "%" : "m";
        if (action === "gate_open" && val > 1) val = val / 100;
        const assetName = ASSET_LABEL_MAP[asset];
        const startH = Math.max(0, Number(args.startHour ?? 0));
        const endH = Math.max(startH + 1, Number(args.endHour ?? 6));
        const rule: Omit<DispatchRule, "id"> = {
          asset,
          assetName,
          action,
          value: val,
          unit,
          startHour: startH,
          endHour: endH,
          note: String(args.note || `${assetName} T+${startH}~${endH}h 分时段调度指令`),
          source: "agent",
        };
        await exec(`sim:draft_rule:${JSON.stringify(rule)}`);
        await exec("wf:step:dispatch");
        await exec("wf:focus_scheme:CUSTOM");
        activeAgent = "dispatch";
        const isGateRule = ["BH", "NH", "ZC", "DQ", "LS"].includes(asset);

        if (!resolvedEngine) {
          await registerPendingCard(
            createEnginePickBlock({
              title: "自定义工程调度方案实算",
              targetLabel: `${sim.scenario.name} · ${rule.note}`,
              detail: "指令已装入左栏「自定义工程调度方案」，点击下方引擎启动无损现场计算。",
              hasGateHint: isGateRule,
              task: {
                kind: "dispatch_scheme",
                scenarioId: sim.scenarioId,
                schemeKey: "CUSTOM",
                force: true,
                summary: `自定义调度指令「${rule.note}」`,
              },
            }),
          );
          trace.push({ agent: "dispatch", step: `装入自定义方案指令「${rule.note}」，等待确认计算引擎` });
          result = {
            状态: "指令已装入左栏手风琴【自定义工程调度方案】，下方已生成模型选择确认卡等待用户点击启动计算",
            指令: rule.note,
            当前自定义指令总数: sim.customDraftRules.length,
          };
        } else {
          await exec(
            `model:exec:${JSON.stringify({
              kind: "dispatch_scheme",
              scenarioId: sim.scenarioId,
              schemeKey: "CUSTOM",
              force: true,
              engine: resolvedEngine,
              summary: `自定义调度指令「${rule.note}」`,
            })}`,
          );
          trace.push({ agent: "dispatch", step: `使用 ${resolvedEngine} 实算自定义指令「${rule.note}」` });
          result = {
            计算引擎: sim.resultSourceBadge.label,
            指令: rule.note,
            基线瓶窑洪峰m: +sim.result!.metrics.basePyPeak.toFixed(2),
            调度后瓶窑洪峰m: +sim.result!.metrics.pyPeak.toFixed(2),
            削峰率pct: +sim.result!.metrics.peakCutPct.toFixed(1),
            最新安全评估: sim.safetyAudit.headline,
          };
        }
      } else if (name === "apply_scheme") {
        if (surface !== "workspace") await exec("nav:/workspace");
        activeAgent = "dispatch";
        const hasCustomPatch = ["preRelease", "initDrop", "bhTrigger", "nhTrigger", "dqGate"].some(
          (k) => args[k] != null,
        );
        const targetScheme: string = hasCustomPatch
          ? "CUSTOM"
          : SCHEME_KEYS.includes(args.preset)
            ? String(args.preset) === "M3_OPT"
              ? "OPT"
              : String(args.preset) === "BASE"
                ? "RULE"
                : String(args.preset)
            : "OPT";

        if (hasCustomPatch) {
          const patch: Partial<SimParams> =
            args.preset && SCHEME_PRESETS[args.preset] ? { ...SCHEME_PRESETS[args.preset].patch } : {};
          if (args.preRelease != null) patch.preRelease = Number(args.preRelease);
          if (args.initDrop != null) patch.initDrop = Number(args.initDrop);
          if (args.bhTrigger != null) patch.bhTrigger = Number(args.bhTrigger);
          if (args.nhTrigger != null) patch.nhTrigger = Number(args.nhTrigger);
          if (args.dqGate != null) {
            patch.dqGate = Number(args.dqGate) > 1 ? Number(args.dqGate) / 100 : Number(args.dqGate);
          }
          await exec(`sim:draft_params:${JSON.stringify(patch)}|${args.note || "自定义参数调整"}`);
        }

        await exec("wf:step:dispatch");
        await exec(`wf:focus_scheme:${targetScheme}`);
        const prof = getSchemeProfile(targetScheme);
        const forceRecalc = Boolean(args.forceRecalc) || hasCustomPatch;

        // 若该预设方案在所选（或任一）引擎下已实算完成且非强制重算，直接零延迟激活展示
        const readyPref = !forceRecalc && targetScheme !== "CUSTOM" && sim.hasRealSchemeForEngine(targetScheme, resolvedEngine ?? sim.selectedEngine);
        const readyAi = !forceRecalc && targetScheme !== "CUSTOM" && sim.hasRealSchemeForEngine(targetScheme, "ai");
        const readyMech = !forceRecalc && targetScheme !== "CUSTOM" && sim.hasRealSchemeForEngine(targetScheme, "mech");

        if (readyPref || (!resolvedEngine && (readyAi || readyMech))) {
          const hitEng: RealEngineChoice = resolvedEngine ?? (readyPref ? sim.selectedEngine : readyMech ? "mech" : "ai");
          await exec(`sim:activate_scheme:${targetScheme}:${hitEng}`);
          trace.push({ agent: "dispatch", step: `零延迟切换展示已实算方案「${prof.title}」` });
          result = {
            状态: "已命中已实算缓存并切换右侧地图展示",
            计算引擎: sim.resultSourceBadge.label,
            方案: prof.title,
            瓶窑洪峰m: +sim.result!.metrics.pyPeak.toFixed(2),
            基线洪峰m: +sim.result!.metrics.basePyPeak.toFixed(2),
            削峰率pct: +sim.result!.metrics.peakCutPct.toFixed(1),
            安全评估: sim.safetyAudit.headline,
          };
        } else if (!resolvedEngine) {
          await registerPendingCard(
            createEnginePickBlock({
              title: `调度方案实算 · ${prof.shortTag}`,
              targetLabel: `${sim.scenario.name} · ${prof.title}`,
              detail: prof.goalText,
              hasGateHint: targetScheme === "CUSTOM",
              task: {
                kind: "dispatch_scheme",
                scenarioId: sim.scenarioId,
                schemeKey: targetScheme,
                useM3Optimal: targetScheme === "OPT",
                force: forceRecalc,
                summary: `调度方案「${prof.title}」`,
              },
            }),
          );
          trace.push({ agent: "dispatch", step: `展开方案池「${prof.title}」并生成引擎选择确认卡` });
          result = {
            状态: "已在调度推演左栏展开该方案明细，并在下方生成引擎确认卡，等待用户点击选择 AI 大模型或机理耦合模型启动计算",
            方案: prof.title,
            策略摘要: prof.summary,
          };
        } else {
          await exec(
            `model:exec:${JSON.stringify({
              kind: "dispatch_scheme",
              scenarioId: sim.scenarioId,
              schemeKey: targetScheme,
              useM3Optimal: targetScheme === "OPT",
              force: forceRecalc,
              engine: resolvedEngine,
              summary: `调度方案「${prof.title}」`,
            })}`,
          );
          trace.push({ agent: "dispatch", step: `完成「${prof.title}」${resolvedEngine} 现场实算` });
          result = {
            计算引擎: sim.resultSourceBadge.label,
            当前方案: prof.title,
            基线瓶窑洪峰m: +sim.result!.metrics.basePyPeak.toFixed(2),
            方案瓶窑洪峰m: +sim.result!.metrics.pyPeak.toFixed(2),
            削峰率pct: +sim.result!.metrics.peakCutPct.toFixed(1),
            淹没面积km2: +sim.result!.metrics.inundKm2.toFixed(1),
            安全评估: sim.safetyAudit.headline,
          };
        }
      } else if (name === "propose_scheme") {
        if (surface !== "workspace") await exec("nav:/workspace");
        activeAgent = "dispatch";
        const presetKey = args.preset && SCHEME_PRESETS[args.preset] ? String(args.preset) : "";
        const patch: Partial<SimParams> = presetKey ? { ...SCHEME_PRESETS[presetKey].patch } : {};
        if (args.preRelease != null) patch.preRelease = Number(args.preRelease);
        if (args.bhTrigger != null) patch.bhTrigger = Number(args.bhTrigger);
        if (args.nhTrigger != null) patch.nhTrigger = Number(args.nhTrigger);
        if (args.dqGate != null) {
          const v = Number(args.dqGate);
          patch.dqGate = v > 1 ? v / 100 : v;
        }
        const beforeRes = runSim(sim.scenario, sim.model, DEFAULT_PARAMS, []);
        const afterParams = { ...DEFAULT_PARAMS, ...patch };
        const afterRes = runSim(sim.scenario, sim.model, afterParams, []);
        const hasOverride = ["preRelease", "bhTrigger", "nhTrigger", "dqGate"].some((k) => args[k] != null);
        const applyAction =
          presetKey && !hasOverride
            ? `wf:focus_scheme:${presetKey}`
            : `sim:draft_params:${JSON.stringify(patch)}|${args.title || "建议调度方案"}`;
        const proposal: HitlProposal = {
          id: `llm-hitl-${++llmHitlSeq}`,
          title: String(args.title || (presetKey ? `推荐采纳：${SCHEME_PRESETS[presetKey].name}` : "建议调整调度参数")),
          summary: String(args.summary || "已基于现状基线完成快速预估，点击确认后可选择模型引擎正式校核。"),
          agent: "dispatch",
          metrics: [
            ["瓶窑控制洪峰", `${fmt(beforeRes.metrics.pyPeak)} m`, `${fmt(afterRes.metrics.pyPeak)} m`],
            ["预计相对削峰率", "0.0%", `${fmt(afterRes.metrics.peakCutPct, 1)}%`],
            ["预估淹没面积", `${fmt(beforeRes.metrics.inundKm2, 1)} km²`, `${fmt(afterRes.metrics.inundKm2, 1)} km²`],
          ],
          applyAction,
          revertAction: `sim:activate_scheme:BASE:${sim.selectedEngine}`,
          status: "pending",
        };
        extraBlocks.push({ t: "hitl", proposal });
        await exec("wf:step:dispatch");
        trace.push({ agent: "dispatch", step: `生成建议方案「${proposal.title}」确认卡` });
        result = {
          方案标题: proposal.title,
          基线瓶窑洪峰m: +beforeRes.metrics.pyPeak.toFixed(2),
          预计建议后瓶窑洪峰m: +afterRes.metrics.pyPeak.toFixed(2),
          建议后安全结论: afterRes.audit.headline,
        };
      } else if (name === "compare_schemes") {
        if (surface !== "workspace") await exec("nav:/workspace");
        activeAgent = "dispatch";
        await exec("wf:step:dispatch");
        const wantM3 = Boolean(args.useM3Optimal);
        if (wantM3) await exec("wf:focus_scheme:OPT");

        if (!resolvedEngine) {
          const task: PendingAgentModelTask = wantM3
            ? {
                kind: "dispatch_scheme",
                scenarioId: sim.scenarioId,
                schemeKey: "OPT",
                useM3Optimal: true,
                summary: `「${sim.scenario.name}」优化调度方案`,
              }
            : {
                kind: "dispatch_batch",
                scenarioId: sim.scenarioId,
                schemeKeys: ["RULE", "OPT"],
                summary: `「${sim.scenario.name}」调令调度与优化调度对比`,
              };
          await registerPendingCard(
            createEnginePickBlock({
              title: wantM3 ? "优化调度计算" : "多方案对比计算",
              targetLabel: `${sim.scenario.name} · ${wantM3 ? "优化调度寻优" : "调令调度 vs 优化调度"}`,
              hasGateHint: false,
              task,
            }),
          );
          trace.push({ agent: "dispatch", step: `切至调度推演页并生成${wantM3 ? "优化调度" : "多方案对比"}引擎选择卡` });
          result = {
            状态: "已切至调度推演页并在下方生成模型引擎确认卡，等待选择计算引擎",
          };
        } else {
          if (wantM3) {
            await exec(
              `model:exec:${JSON.stringify({
                kind: "dispatch_scheme",
                scenarioId: sim.scenarioId,
                schemeKey: "OPT",
                useM3Optimal: true,
                engine: resolvedEngine,
                summary: `「${sim.scenario.name}」优化调度方案`,
              })}`,
            );
          } else {
            await exec(
              `model:exec:${JSON.stringify({
                kind: "dispatch_batch",
                scenarioId: sim.scenarioId,
                schemeKeys: ["RULE", "OPT"],
                engine: resolvedEngine,
                summary: `「${sim.scenario.name}」多方案推演比选`,
              })}`,
            );
          }
          const sch = sim.schemes();
          result = {
            计算引擎: resolvedEngine === "ai" ? "AI 模型" : "机理耦合模型",
            当前方案: sim.schemeName,
            各方案指标: Object.keys(sch).map((k) => ({
              方案: getSchemeProfile(k, sim.savedCustomSchemes).title,
              瓶窑洪峰m: +sch[k].metrics.pyPeak.toFixed(2),
              削峰率pct: +sch[k].metrics.peakCutPct.toFixed(1),
              淹没km2: +sch[k].metrics.inundKm2.toFixed(1),
            })),
          };
        }
      } else if (name === "query_water") {
        const k = (NODE_KEYS.includes(args.node) ? args.node : "PY") as NodeKey;
        const c = sim.cur(k);
        const ser = sim.result?.series[k];
        const baseSer = sim.result?.baseSeries[k];
        const pk = Math.max(...(ser?.level ?? [c.level]));
        const basePk = Math.max(...(baseSer?.level ?? [pk]));
        const maxFlow = Math.max(...(ser?.flow ?? [c.flow]));
        const sec = KEY_SECTIONS.find((s) => s.key === k);
        const fl = RSV_FL[k];
        const settings = buildSchemeEngineeringSettings({
          schemeKey: sim.schemeKey,
          scenario: sim.scenario,
          customParams: sim.params,
          customRules: sim.dispatchRules,
          computedResult: sim.result,
        });
        const engItem = settings.items.find(
          (it) =>
            it.assetKey === k ||
            (it.assetKey === "SL_STZ" && (k === "SL" || k === "STZ" || k === "DHK")) ||
            (it.assetKey === "BH" && (k === "BH" || k === "ZC")),
        );

        const metric = args.metric === "flow" ? "flow" : "level";
        if (args.openPopupOnDispatch || wf.step === "dispatch") {
          if (surface !== "workspace") await exec("nav:/workspace");
          if (wf.step !== "dispatch") await exec("wf:step:dispatch");
          await exec(`wf:popup_station:${k}:${metric}`);
        } else {
          await exec(`sim:section:${k}`);
        }
        activeAgent = "hydro";
        trace.push({ agent: "hydro", step: `查询 ${NODE_NAME[k] ?? k} 水情与工程运行工况` });
        result = {
          节点: NODE_NAME[k] ?? k,
          当前水位m: +c.level.toFixed(2),
          当前流量m3s: +c.flow.toFixed(1),
          基线峰值水位m: +basePk.toFixed(2),
          当前方案峰值水位m: +pk.toFixed(2),
          最大流量m3s: +maxFlow.toFixed(1),
          警戒水位m: sec?.warn ?? null,
          保证水位m: sec?.guar ?? null,
          水库汛限m: fl ?? null,
          滞洪区最大蓄洪万m3: k === "BH" || k === "NH" ? +Math.max(...(ser?.vol ?? [0])).toFixed(0) : null,
          当前工程设定: engItem?.settingText ?? "常规运行",
        };
      } else if (name === "set_workflow_step") {
        if (surface !== "workspace") await exec("nav:/workspace");
        const st = WORKFLOW_STAGES.includes(args.step) ? (args.step as WorkflowStage) : "live";
        if (args.resetRealtime || (st === "live" && sim.isHistorical)) {
          await exec("sim:reset_realtime");
        }
        await exec(`wf:step:${st}`);
        if (st === "dispatch" && args.focusSchemeKey && SCHEME_KEYS.includes(args.focusSchemeKey)) {
          await exec(`wf:focus_scheme:${args.focusSchemeKey}`);
        }
        if (args.node && NODE_KEYS.includes(args.node)) {
          if (st === "dispatch") {
            await exec(`wf:popup_station:${args.node}:level`);
          } else {
            await exec(`sim:section:${args.node}`);
          }
        }
        trace.push({ agent: "coordinator", step: `切换工作台画布至 ${wf.stepDef.title}(${st})` });
        result = { 当前画布: st, 标题: wf.stepDef.title };
      } else if (name === "generate_order") {
        if (surface !== "workspace") await exec("nav:/workspace");
        await exec("wf:step:order");
        await exec("order:generate");
        activeAgent = "doc";
        trace.push({ agent: "doc", step: "进入调令发布页并生成导出正式 Word 调令 (.docx)" });
        result = {
          状态: "正式防洪调度令 Word (.docx) 已生成并触发浏览器下载",
          当前情景: sim.scenario.name,
          采纳工况: sim.schemeName,
        };
      } else if (name === "navigate") {
        await exec(`nav:${args.page === "cockpit" ? "/" : "/workspace"}`);
        trace.push({ agent: "coordinator", step: `切换顶层视图至 ${args.page === "cockpit" ? "态势感知驾驶舱" : "预报调度智能体"}` });
        result = { page: args.page };
      } else {
        result = { error: `未知工具 ${name}` };
      }
      messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(result) });
    }
  }

  // 兜底保护：若大模型在回复正文中向用户追问选择 AI/机理引擎，但漏调了生成 engine_pick 的工具，自动补齐引擎选择确认卡！
  const hasEngineCard = extraBlocks.some((b) => b.t === "engine_pick");
  if (
    !hasEngineCard &&
    /(?:选择|采用|确认|使用哪套).*(?:AI|机理).*(?:模型|引擎)|AI\s*(?:洪涝)?大模型.*(?:还是|或).*机理/i.test(finalText)
  ) {
    const onDispatch = wf.step === "dispatch";
    const targetScheme = onDispatch
      ? wf.focusedSchemeKey || (sim.customDraftRules.length > 0 ? "CUSTOM" : sim.isBaselineOnly ? "OPT" : sim.schemeKey)
      : "RULE";
    const fallbackTask: PendingAgentModelTask = onDispatch
      ? {
          kind: "dispatch_scheme",
          scenarioId: sim.scenarioId,
          schemeKey: targetScheme,
          useM3Optimal: targetScheme === "OPT",
          summary: `调度方案「${getSchemeProfile(targetScheme, sim.savedCustomSchemes).title}」`,
        }
      : {
          kind: "baseline",
          scenarioId: wf.step === "history" ? wf.selectedHistoryId : sim.scenarioId,
          isHistory: wf.step === "history" || sim.isHistorical,
          targetStep: "warning",
          summary: `「${sim.scenario.name}」洪水预警基线计算`,
        };
    await registerPendingCard(
      createEnginePickBlock({
        title: onDispatch ? "调度方案计算引擎确认" : "洪水预警计算引擎确认",
        targetLabel: fallbackTask.summary,
        task: fallbackTask,
      }),
    );
  }

  thinking.push(`完成 ${toolCount} 次流程与工具调用`);
  const blocks: Block[] = [];
  if (finalText) blocks.push({ t: "text", md: finalText });
  else if (extraBlocks.length) blocks.push({ t: "text", md: "已完成操作，请在下方查看详情或继续下一步流程：" });
  blocks.push(...extraBlocks);

  // 若回复中尚无待确认引擎卡与快捷动作组，自动补齐贴合当前最新画布阶段的下一步流程按钮
  if (!blocks.some((b) => b.t === "engine_pick" || b.t === "actions")) {
    blocks.push(
      buildStageNextActions({
        step: wf.step,
        isHistorical: sim.isHistorical,
        scenarioId: sim.scenarioId,
        selectedHistoryId: wf.selectedHistoryId,
        schemeKey: sim.schemeKey,
        safetyOverall: sim.safetyAudit.overall,
      }),
    );
  }

  return { blocks, thinking, agent: activeAgent, trace };
}
