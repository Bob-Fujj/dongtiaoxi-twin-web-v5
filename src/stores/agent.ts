import { defineStore } from "pinia";
import type {
  ActionItem,
  AgentMsg,
  AgentRole,
  AgentTraceStep,
  Block,
  DispatchRule,
  DispatchSubTab,
  EnginePickProposal,
  HitlProposal,
  NodeKey,
  PendingAgentModelTask,
  RealEngineChoice,
  Scenario,
  SimParams,
  WorkflowStage,
} from "../lib/types";
import {
  buildStageNextActions,
  createEnginePickBlock,
  detectExplicitEngine,
  interpret,
  isCancelModelIntent,
  type EngineCtx,
  type Surface,
} from "../lib/agentEngine";
import { getSchemeProfile } from "../lib/dispatchSchemes";
import { llmRun } from "../lib/llm";
import { useSim } from "./sim";
import { useApp } from "./app";
import { useMet } from "./met";
import { useWorkflow } from "./workflow";
import { useDataV4 } from "./dataV4";
import { D } from "../lib/data";
import { KEY_SECTIONS, NODE_NAME, RSV_FL } from "../lib/sim";
import { SCHEME_PRESETS } from "../lib/scenarios";
import { generateOrderDocx } from "../lib/docxOrder";
import { router } from "../router";
import { fmt } from "../lib/geo";

export const PROVIDERS = [
  { id: "local", name: "本地推演引擎", base: "", model: "rule+twin" },
  { id: "hunyuan", name: "腾讯混元", base: "https://api.hunyuan.cloud.tencent.com/v1", model: "hunyuan-turbos-latest" },
  { id: "qwen", name: "阿里百炼 Qwen", base: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { id: "gpt", name: "OpenAI GPT", base: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "ds", name: "DeepSeek", base: "https://api.deepseek.com/v1", model: "deepseek-chat" },
];

export type { PendingAgentModelTask };

let mid = 0;
const nowStr = () => new Date().toTimeString().slice(0, 8);
const waitMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Chan {
  msgs: AgentMsg[];
  busy: boolean;
}

export const useAgent = defineStore("agent", {
  state: () => ({
    chans: {
      cockpit: { msgs: [], busy: false } as Chan,
      workspace: { msgs: [], busy: false } as Chan,
    },
    provider: "local",
    cfg: { baseUrl: "", key: "", model: "" },
    depth: 0,
    pendingModelTask: null as PendingAgentModelTask | null,
  }),
  actions: {
    async loadCfg() {
      try {
        const raw = localStorage.getItem("dtx-agent-cfg");
        if (raw) this.cfg = { ...this.cfg, ...JSON.parse(raw) };
        const pv = localStorage.getItem("dtx-agent-provider");
        if (pv) this.provider = pv;
      } catch {
        /* 首次运行无配置 */
      }
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}llm-config.json`, { cache: "no-store" });
        if (res.ok) {
          const f = await res.json();
          if (f.key) {
            if (f.provider) this.provider = f.provider;
            this.cfg = { baseUrl: f.baseUrl ?? "", key: f.key, model: f.model ?? "" };
          }
        }
      } catch {
        /* 无配置文件则用界面/本地配置 */
      }
    },
    saveCfg() {
      localStorage.setItem("dtx-agent-cfg", JSON.stringify(this.cfg));
      localStorage.setItem("dtx-agent-provider", this.provider);
    },
    findLatestPendingProposal(surface: Surface): EnginePickProposal | null {
      const msgs = this.chans[surface].msgs;
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        if (m.role !== "agent") continue;
        for (let j = m.blocks.length - 1; j >= 0; j--) {
          const b = m.blocks[j];
          if (b.t === "engine_pick" && b.proposal.status === "pending") {
            return b.proposal;
          }
        }
      }
      return null;
    },
    supersedePendingProposals(surface: Surface, exceptId?: string) {
      const msgs = this.chans[surface].msgs;
      for (const m of msgs) {
        if (m.role !== "agent") continue;
        for (const b of m.blocks) {
          if (b.t === "engine_pick" && b.proposal.status === "pending" && b.proposal.id !== exceptId) {
            b.proposal.status = "superseded";
          }
        }
      }
    },
    buildFallbackTaskForCurrentStage(): PendingAgentModelTask {
      const sim = useSim();
      const wf = useWorkflow();
      if (wf.step === "dispatch") {
        const targetScheme =
          wf.focusedSchemeKey ||
          (sim.customDraftRules.length > 0 ? "CUSTOM" : sim.isBaselineOnly ? "OPT" : sim.schemeKey);
        return {
          kind: "dispatch_scheme",
          scenarioId: sim.scenarioId,
          schemeKey: targetScheme,
          useM3Optimal: targetScheme === "OPT" || targetScheme === "M3_OPT",
          summary: `调度方案「${getSchemeProfile(targetScheme, sim.savedCustomSchemes).title}」`,
        };
      }
      const scId = wf.step === "history" ? wf.selectedHistoryId : sim.scenarioId;
      const sc = sim.allScenarios.find((s) => s.id === scId) ?? sim.scenario;
      return {
        kind: "baseline",
        scenarioId: sc.id,
        isHistory: sc.kind === "history",
        targetStep: "warning",
        summary: `「${sc.name}」洪水预警基线计算`,
      };
    },
    async ctx(): Promise<EngineCtx> {
      const sim = useSim();
      const wf = useWorkflow();
      const [st, rn, meta] = await Promise.all([D.stations(), D.rainNow(), D.meta()]);
      const names = st.features.map((f) => f.properties);
      const rainTop = Object.entries(rn)
        .map(([code, mm]) => ({ name: names.find((s) => s.code === code)?.name ?? code, mm }))
        .sort((a, b) => b.mm - a.mm)
        .slice(0, 5);
      const sch = sim.schemes();
      return {
        stationNames: names.map((s) => ({
          code: s.code,
          name: s.name,
          type: s.type,
          warn: s.warn,
          guar: s.guar,
          lon: s.lon,
          lat: s.lat,
        })),
        cur: (k) => sim.cur(k),
        scenarioId: sim.scenarioId,
        scenarioName: sim.scenario.name,
        scenarioObj: sim.scenario,
        allScenarios: sim.allScenarios,
        currentStep: wf.step,
        selectedHistoryId: wf.selectedHistoryId,
        focusedSchemeKey: wf.focusedSchemeKey,
        selectedEngine: sim.selectedEngine,
        model: sim.model,
        schemeKey: sim.schemeKey,
        params: { ...sim.params },
        dispatchRules: [...sim.dispatchRules],
        customDraftParams: { ...sim.customDraftParams },
        customDraftRules: [...sim.customDraftRules],
        isPrecomputedReady: (scId, eng) => sim.isPrecomputedReady(scId, eng),
        hasRealSchemeForEngine: (schemeKey, eng) => sim.hasRealSchemeForEngine(schemeKey, eng),
        result: sim.result,
        audit: sim.safetyAudit,
        baseAudit: sim.baseSafetyAudit,
        hour: sim.hour,
        playing: sim.playing,
        rainTop,
        schemes: Object.keys(sch).map((k) => ({
          key: k,
          name: getSchemeProfile(k, sim.savedCustomSchemes).title,
          pyPeak: sch[k].metrics.pyPeak,
          cut: sch[k].metrics.peakCutPct,
          inund: sch[k].metrics.inundKm2,
          realAi: sim.hasRealSchemeForEngine(k, "ai"),
          realMech: sim.hasRealSchemeForEngine(k, "mech"),
        })),
        meta,
        spatialAnchor: wf.spatialAnchor,
      };
    },
    async runChoreography(opts: {
      scenarioId: string;
      isHistory: boolean;
      schemeKey: string;
      toOrder: boolean;
      engine?: RealEngineChoice;
    }) {
      const sim = useSim();
      const wf = useWorkflow();
      const dataV4 = useDataV4();
      const app = useApp();
      const total = opts.toOrder ? 4 : 3;
      const eng: RealEngineChoice = opts.engine ?? sim.selectedEngine;

      try {
        // Step 1: 气象预报 / 历史场次装载
        wf.setChoreo(
          true,
          opts.isHistory
            ? "正在装载历史典型洪水降雨场与归档初态…"
            : "正在装载未来 5508 降雨网格输入与省厅实时起调水位…",
          1,
          total,
        );
        if (opts.isHistory) {
          await dataV4.openHistoricalReview(opts.scenarioId);
          wf.selectHistory(opts.scenarioId);
          wf.setStep("history");
        } else {
          wf.setStep("meteo");
        }
        if (sim.scenarioId !== opts.scenarioId) {
          sim.setScenario(opts.scenarioId);
        }
        await waitMs(550);

        // Step 2: 洪水预警基线计算（命中 A 类预存秒出，否则调用远端模型并联动进度条）
        wf.setChoreo(
          true,
          `正在通过${eng === "ai" ? " AI 大模型" : "机理耦合模型"}获取洪水预警现状基线…`,
          2,
          total,
        );
        wf.setStep("warning");
        const baseOut = await sim.executeBaselineForWarning({ engine: eng });
        if (baseOut.mode === "aborted") return;
        await waitMs(550);

        // Step 3: 调度推演与预定预案无损计算（与待办 #6 手风琴方案池同步）
        const baseNeedsDispatch =
          sim.baseSafetyAudit.overall !== "safe" && Boolean(opts.schemeKey) && opts.schemeKey !== "BASE";
        const targetScheme = baseNeedsDispatch ? opts.schemeKey : "BASE";
        const prof = getSchemeProfile(targetScheme);

        wf.setChoreo(
          true,
          !baseNeedsDispatch
            ? "全流域基线安全可控，确认维持现状常规基线运行…"
            : `正在调用${eng === "ai" ? " AI 大模型" : "机理耦合模型"}推演推荐方案「${prof.title}」…`,
          3,
          total,
        );
        wf.setStep("dispatch");
        wf.focusScheme(targetScheme);
        if (baseNeedsDispatch) {
          if (sim.hasRealSchemeForEngine(targetScheme, eng)) {
            await sim.activateSchemeView(targetScheme, eng);
          } else {
            const schRes = await sim.runSchemeCandidateJob({
              schemeKey: targetScheme,
              schemeTitle: prof.title,
              engine: eng,
            });
            if (!schRes && sim.job.status === "idle") return;
          }
        }
        await waitMs(450);

        // Step 4 (Optional): 调令发布
        if (opts.toOrder) {
          wf.setChoreo(true, "正在汇编分工程调度指令与正式调令预览…", 4, total);
          wf.setStep("order");
          await waitMs(400);
        }

        app.toast(`已完成「${sim.scenario.name}」预定计划全流程推演`, "ok");
      } finally {
        wf.setChoreo(false);
      }
    },
    buildModelReportMessage(task: PendingAgentModelTask, engine: RealEngineChoice): AgentMsg {
      const sim = useSim();
      const wf = useWorkflow();
      const r = sim.result;
      const engName = engine === "ai" ? "AI 洪涝大模型 (River-GFNO)" : "机理耦合模型 (SWMM-ANUGA)";
      const badge = sim.resultSourceBadge;

      if (!r || sim.job.status === "error") {
        return {
          id: ++mid,
          role: "agent",
          agent: "hydro",
          ts: nowStr(),
          thinking: [`调用 ${engName}`, "远端返回异常，已保留原视图成果"],
          blocks: [
            {
              t: "text",
              md: `远端 **${engName}** 任务未能完成（${sim.job.error || "连接异常或已取消"}），左侧画布已保留原有结果以确保研判不中断。您可直接在上方确认卡点击重试或切换另一引擎。`,
            },
          ],
        };
      }

      // 批量多方案比选专属汇报：输出 5 套方案完整对比表 + 自动激活最优削峰方案说明
      if (task.kind === "dispatch_batch") {
        const keys = task.schemeKeys ?? ["BASE", "C", "A", "B", "D"];
        const sch = sim.schemes();
        const rows: string[][] = keys.map((k) => {
          const sr = sim.getRealSchemeResult(k, engine) ?? sch[k];
          const pf = getSchemeProfile(k);
          const pk = sr ? sr.metrics.pyPeak.toFixed(2) : "—";
          const drop =
            k === "BASE" || !sr
              ? "对照基准"
              : sr.metrics.levelDropM >= 0.01
                ? `▼${sr.metrics.levelDropM.toFixed(2)}m (${sr.metrics.peakCutPct.toFixed(1)}%)`
                : "持平";
          const area = sr ? `${sr.metrics.inundKm2.toFixed(1)} km²` : "—";
          const st = !sr
            ? "—"
            : sr.audit.overall === "safe"
              ? "达标安全"
              : sr.audit.overall === "warn"
                ? "超警可控"
                : "仍超保证";
          return [`${k} · ${pf.title.split("（")[0]}`, `${pk} m`, drop, area, st];
        });

        return {
          id: ++mid,
          role: "agent",
          agent: "dispatch",
          ts: nowStr(),
          trace: [
            { agent: "dispatch", step: `完成 ${keys.length} 套调度方案 ${engName} 批量实算` },
            { agent: "dispatch", step: `右侧自动激活展示：${sim.schemeName}` },
          ],
          blocks: [
            {
              t: "text",
              md: `已完成 **「${sim.scenario.name}」** 下 **${keys.length} 套调度方案** 的 **${engName}** 实算对比，右侧底图已自动切换展示当前推荐方案 **「${sim.schemeName}」**（${sim.safetyAudit.headline}）：`,
            },
            {
              t: "table",
              title: `多方案实算对比表（${badge.label}）`,
              head: ["调度方案", "瓶窑峰值", "相对削峰", "预估淹没", "安全结论"],
              rows,
            },
            {
              t: "actions",
              items: [
                { label: "📍 弹出瓶窑站水位对比曲线", act: "direct:popup_station:PY:level", tone: "primary" },
                { label: "前往调令发布预览", act: "ask:进入调令发布" },
                { label: "生成并下载 Word 调令", act: "ask:生成并下载正式 Word 调令", tone: "green" },
                { label: "运行 M2+M3 三库优化寻优", act: "ask:运行M2+M3三库优化寻优方案" },
              ],
            },
          ],
        };
      }

      const rm = r.realMeta;
      const isBaseline = task.kind === "baseline" || sim.isBaselineOnly;
      const rows: [string, string][] = [
        ["计算引擎来源", badge.label],
        ["情景与历时", `${sim.scenario.name}（${r.hours}h）`],
        [
          "瓶窑峰值水位",
          isBaseline
            ? `${fmt(r.metrics.pyPeak)} m（T+${r.metrics.pyPeakH}h · 警戒 5.66m / 保证 6.66m）`
            : `${fmt(r.metrics.basePyPeak)} m → ${fmt(r.metrics.pyPeak)} m（降低 ${fmt(r.metrics.levelDropM)}m / 削峰 ${fmt(r.metrics.peakCutPct, 1)}%）`,
        ],
        [
          "二维最大淹没面积",
          isBaseline
            ? `${fmt(r.metrics.inundKm2, 1)} km²（已扣除常年河槽）`
            : `${fmt(r.metrics.baseInundKm2, 1)} → ${fmt(r.metrics.inundKm2, 1)} km²`,
        ],
        ["全流域安全结论", sim.safetyAudit.headline],
      ];
      if (!isBaseline && (r.metrics.bhVolWm3 > 0 || r.metrics.nhVolWm3 > 0)) {
        rows.push(["南北湖累计分洪量", `北湖 ${r.metrics.bhVolWm3.toFixed(0)} 万m³ / 南湖 ${r.metrics.nhVolWm3.toFixed(0)} 万m³`]);
      }
      if (rm?.taskId) {
        rows.push(["模型任务编号", rm.taskId.slice(0, 16)]);
      }

      let nextActions: Block;
      if (wf.step === "order") {
        nextActions = {
          t: "actions",
          items: [
            { label: "生成并下载正式 Word 调令", act: "ask:生成并下载正式 Word 调令", tone: "primary" },
            { label: "返回调度推演查看地图", act: "ask:返回调度推演" },
          ],
        };
      } else if (isBaseline) {
        nextActions =
          sim.baseSafetyAudit.overall === "safe"
            ? {
                t: "actions",
                items: [
                  { label: "进入调度推演查看方案池", act: "ask:进入调度推演", tone: "primary" },
                  { label: "切换未来72h强降雨预演", act: "ask:切换未来72h强降雨预报" },
                  { label: "返回流域实时态势", act: "ask:返回流域实时态势", tone: "ghost" },
                ],
              }
            : {
                t: "actions",
                items: [
                  { label: "试算综合最优联调方案(C)", act: "ask:采用综合最优联调方案", tone: "primary" },
                  { label: "批量对比全部预设方案", act: "ask:对比全部预设调度方案" },
                  { label: "运行 M2+M3 三库优化寻优", act: "ask:运行M2+M3三库优化寻优方案" },
                ],
              };
      } else {
        nextActions = {
          t: "actions",
          items: [
            { label: "📍 弹出瓶窑站水位对比曲线", act: "direct:popup_station:PY:level", tone: "primary" },
            { label: "前往调令发布预览", act: "ask:进入调令发布" },
            { label: "生成并下载正式 Word 调令", act: "ask:生成并下载正式 Word 调令", tone: "green" },
          ],
        };
      }

      return {
        id: ++mid,
        role: "agent",
        agent: isBaseline ? "hydro" : "dispatch",
        ts: nowStr(),
        trace: [
          { agent: "hydro", step: `${engName} 求解完成 (${rm?.taskId?.slice(0, 10) || "precomputed"})` },
          { agent: "dispatch", step: `同步更新左侧业务画布与安全校核：${sim.safetyAudit.headline}` },
        ],
        blocks: [
          {
            t: "text",
            md: `已完成 **${task.summary}** 的 **${engName}** 计算，左侧画布与三维/二维水情数据已同步刷新：`,
          },
          {
            t: "card",
            title: `模型计算成果 · ${isBaseline ? "洪水预警基线" : sim.schemeName}`,
            tone:
              sim.safetyAudit.overall === "safe"
                ? "green"
                : sim.safetyAudit.overall === "warn"
                  ? "amber"
                  : "red",
            rows,
          },
          nextActions,
        ],
      };
    },
    async executeModelTask(
      task: PendingAgentModelTask,
      engine: RealEngineChoice,
      surface: Surface,
      emitReport = true,
    ): Promise<"ok" | "aborted" | "error"> {
      const sim = useSim();
      const wf = useWorkflow();
      const dataV4 = useDataV4();
      const chan = this.chans[surface];

      if (surface !== "workspace") {
        await router.push("/workspace");
      }

      if (task.kind === "choreo") {
        await this.runChoreography({
          scenarioId: task.scenarioId,
          isHistory: Boolean(task.isHistory),
          schemeKey: task.schemeKey || "OPT",
          toOrder: Boolean(task.toOrder),
          engine,
        });
        if (sim.job.status === "idle" && !sim.isRealResult) {
          return "aborted";
        }
      } else if (task.kind === "baseline") {
        if (task.isHistory || task.scenarioId.startsWith("HIS-")) {
          await dataV4.openHistoricalReview(task.scenarioId);
          wf.selectHistory(task.scenarioId);
        }
        if (sim.scenarioId !== task.scenarioId) {
          sim.setScenario(task.scenarioId);
        }
        wf.setStep(task.targetStep ?? "warning");
        const outcome = await sim.executeBaselineForWarning({
          engine,
          forceRemote: task.force,
        });
        if (outcome.mode === "aborted") return "aborted";
      } else if (task.kind === "dispatch_batch") {
        if (task.scenarioId && sim.scenarioId !== task.scenarioId) {
          sim.setScenario(task.scenarioId);
        }
        wf.setStep("dispatch");
        const doneCount = await sim.runDispatchSchemeComparisonBatch({
          engine,
          schemeKeys: task.schemeKeys ?? ["RULE", "OPT"],
          force: task.force,
        });
        wf.focusScheme(sim.schemeKey);
        if (doneCount === 0 && sim.job.status === "idle") return "aborted";
      } else {
        if (task.scenarioId && sim.scenarioId !== task.scenarioId) {
          sim.setScenario(task.scenarioId);
        }
        const schemeKey = task.useM3Optimal
          ? "OPT"
          : task.schemeKey || (sim.customDraftRules.length > 0 ? "CUSTOM" : sim.schemeKey || "OPT");
        const prof = getSchemeProfile(schemeKey, sim.savedCustomSchemes);
        wf.setStep("dispatch");
        wf.focusScheme(schemeKey);

        if (!task.force && schemeKey !== "CUSTOM" && sim.hasRealSchemeForEngine(schemeKey, engine)) {
          await sim.activateSchemeView(schemeKey, engine);
        } else {
          const res = await sim.runSchemeCandidateJob({
            schemeKey,
            schemeTitle: prof.title,
            engine,
            force: task.force,
          });
          if (!res && sim.job.status === "idle") return "aborted";
        }
      }

      if (sim.job.status === "error") {
        if (emitReport) {
          chan.msgs.push(this.buildModelReportMessage(task, engine));
        }
        return "error";
      }

      if (emitReport) {
        chan.msgs.push(this.buildModelReportMessage(task, engine));
      }
      return "ok";
    },
    async pickEngineForProposal(
      proposal: EnginePickProposal,
      engine: RealEngineChoice,
      surface: Surface = "workspace",
      emitUserEcho = true,
    ) {
      const chan = this.chans[surface];
      const sim = useSim();
      const app = useApp();
      if (chan.busy || sim.isJobRunning) return;

      this.supersedePendingProposals(surface, proposal.id);
      this.pendingModelTask = null;
      proposal.status = "running";
      proposal.chosenEngine = engine;
      proposal.errorText = undefined;

      if (emitUserEcho) {
        chan.msgs.push({
          id: ++mid,
          role: "user",
          blocks: [
            {
              t: "text",
              md: engine === "ai" ? "⚡ 使用 AI 大模型快算" : "🔬 使用机理耦合模型精算",
            },
          ],
          ts: nowStr(),
        });
      }

      chan.busy = true;
      try {
        const status = await this.executeModelTask(proposal.task, engine, surface, true);
        if (status === "ok") {
          proposal.status = "done";
        } else if (status === "aborted") {
          proposal.status = "cancelled";
        } else {
          proposal.status = "error";
          proposal.errorText = sim.job.error || "远端模型响应超时或异常";
        }
      } catch (e: any) {
        proposal.status = "error";
        proposal.errorText = e?.message || String(e);
        app.toast(`模型调用异常：${proposal.errorText}`, "err");
      } finally {
        chan.busy = false;
      }
    },
    cancelEngineProposal(proposal: EnginePickProposal, surface: Surface = "workspace") {
      const sim = useSim();
      const app = useApp();
      const chan = this.chans[surface];
      if (proposal.status === "running" || sim.isJobRunning) {
        sim.cancelModelJob();
        chan.busy = false;
      }
      proposal.status = "cancelled";
      this.pendingModelTask = null;
      app.toast("已取消该模型待算任务", "warn");
    },
    cancelActiveModelRun(surface: Surface = "workspace") {
      const sim = useSim();
      const app = useApp();
      const chan = this.chans[surface];
      sim.cancelModelJob();
      for (const m of chan.msgs) {
        if (m.role !== "agent") continue;
        for (const b of m.blocks) {
          if (b.t === "engine_pick" && (b.proposal.status === "running" || b.proposal.status === "pending")) {
            b.proposal.status = "cancelled";
          }
        }
      }
      this.pendingModelTask = null;
      chan.busy = false;
      app.toast("已取消当前远端模型计算任务", "warn");
    },
    async confirmPendingEngine(engine: RealEngineChoice, surface: Surface = "workspace", fromButtonClick = false) {
      const activeProp = this.findLatestPendingProposal(surface);
      if (activeProp) {
        await this.pickEngineForProposal(activeProp, engine, surface, fromButtonClick);
        return;
      }

      const task = this.pendingModelTask ?? this.buildFallbackTaskForCurrentStage();
      const chan = this.chans[surface];
      if (chan.busy) return;
      this.pendingModelTask = null;

      if (fromButtonClick) {
        chan.msgs.push({
          id: ++mid,
          role: "user",
          blocks: [{ t: "text", md: engine === "ai" ? "⚡ 使用 AI 大模型快算" : "🔬 使用机理耦合模型精算" }],
          ts: nowStr(),
        });
      }

      chan.busy = true;
      try {
        await this.executeModelTask(task, engine, surface, true);
      } finally {
        chan.busy = false;
      }
    },
    /**
     * 统一分发聊天消息与底部快捷胶囊中的所有按钮动作（彻底杜绝将动作指令码误当普通文本发送）
     */
    async clickAction(item: ActionItem, surface: Surface = "workspace") {
      const chan = this.chans[surface];
      const sim = useSim();
      const wf = useWorkflow();
      const app = useApp();
      if (chan.busy) return;

      const act = item.act.trim();

      if (act === "model:confirm:ai" || act === "model:confirm:mech") {
        await this.confirmPendingEngine(act.endsWith("ai") ? "ai" : "mech", surface, true);
        return;
      }

      if (act === "model:cancel") {
        const activeProp = this.findLatestPendingProposal(surface);
        if (activeProp) {
          this.cancelEngineProposal(activeProp, surface);
        } else {
          this.pendingModelTask = null;
          if (sim.isJobRunning) sim.cancelModelJob();
          app.toast("已取消待算任务", "warn");
        }
        chan.msgs.push({
          id: ++mid,
          role: "agent",
          agent: "coordinator",
          ts: nowStr(),
          blocks: [
            { t: "text", md: "已取消本次待算任务，左侧画布状态保持不变。" },
            buildStageNextActions({
              step: wf.step,
              isHistorical: sim.isHistorical,
              scenarioId: sim.scenarioId,
              selectedHistoryId: wf.selectedHistoryId,
              schemeKey: sim.schemeKey,
              safetyOverall: sim.safetyAudit.overall,
            }),
          ],
        });
        return;
      }

      if (act.startsWith("direct:")) {
        const parts = act.split(":");
        const subOp = parts[1];

        if (subOp === "load_history") {
          const eventId = parts[2] || wf.selectedHistoryId || "HIS-2021";
          const engine: RealEngineChoice = parts[3] === "mech" ? "mech" : "ai";
          const targetStep: WorkflowStage = parts[4] === "dispatch" ? "dispatch" : "warning";
          const sc = sim.allScenarios.find((s) => s.id === eventId);
          this.supersedePendingProposals(surface);
          this.pendingModelTask = null;

          chan.msgs.push({
            id: ++mid,
            role: "user",
            blocks: [{ t: "text", md: item.label }],
            ts: nowStr(),
          });
          chan.busy = true;
          try {
            await this.executeModelTask(
              {
                kind: "baseline",
                scenarioId: eventId,
                isHistory: true,
                targetStep,
                summary: `历史典型洪水「${sc?.name ?? eventId}」复盘基线`,
              },
              engine,
              surface,
              true,
            );
          } finally {
            chan.busy = false;
          }
          return;
        }

        if (subOp === "popup_station") {
          const nodeKey = (parts[2] || "PY") as NodeKey;
          const metric: "level" | "flow" = parts[3] === "flow" ? "flow" : "level";
          const label = NODE_NAME[nodeKey] ?? nodeKey;
          this.supersedePendingProposals(surface);
          this.pendingModelTask = null;

          chan.msgs.push({
            id: ++mid,
            role: "user",
            blocks: [{ t: "text", md: item.label }],
            ts: nowStr(),
          });

          if (surface !== "workspace") await router.push("/workspace");
          wf.setStep("dispatch");
          wf.requestStationPopup(nodeKey, metric);

          const c = sim.cur(nodeKey);
          const curArr = sim.result?.series[nodeKey]?.[metric] ?? [metric === "level" ? c.level : c.flow];
          const baseArr = sim.result?.baseSeries[nodeKey]?.[metric] ?? curArr;
          const curPk = Math.max(...curArr);
          const basePk = Math.max(...baseArr);
          const unit = metric === "level" ? "m" : "m³/s";
          const dig = metric === "level" ? 2 : 1;
          const sec = KEY_SECTIONS.find((s) => s.key === nodeKey);
          const fl = RSV_FL[nodeKey];

          const rows: [string, string][] = [
            ["当前生效工况", sim.isBaselineOnly ? "现状常规基线" : sim.schemeName],
            [
              `峰值${metric === "level" ? "水位" : "流量"}对比`,
              sim.isBaselineOnly
                ? `${curPk.toFixed(dig)} ${unit}`
                : `${basePk.toFixed(dig)} → ${curPk.toFixed(dig)} ${unit}`,
            ],
          ];
          if (sec) rows.push(["警戒 / 保证水位", `${sec.warn.toFixed(2)} / ${sec.guar.toFixed(2)} m`]);
          else if (fl != null) rows.push(["水库汛限水位", `${fl.toFixed(2)} m`]);

          chan.msgs.push({
            id: ++mid,
            role: "agent",
            agent: "hydro",
            ts: nowStr(),
            trace: [{ agent: "hydro", step: `在调度推演底图定位 ${label} 并弹出对比过程线` }],
            blocks: [
              {
                t: "text",
                md: `已在左侧 **调度推演** 底图平滑聚焦 **${label}** 并原位弹出 **「当前方案 vs 常规基线」${metric === "level" ? "水位" : "流量"}对比过程线**。`,
              },
              {
                t: "card",
                title: `${label} · ${metric === "level" ? "水位" : "流量"}峰值对照`,
                tone: "cyan",
                rows,
              },
              {
                t: "actions",
                items: [
                  {
                    label: metric === "level" ? `切换查看${label}流量曲线` : `切换查看${label}水位曲线`,
                    act: `direct:popup_station:${nodeKey}:${metric === "level" ? "flow" : "level"}`,
                  },
                  { label: "前往调令发布预览", act: "ask:进入调令发布", tone: "primary" },
                  { label: "生成并下载 Word 调令", act: "ask:生成并下载正式 Word 调令", tone: "green" },
                ],
              },
            ],
          });
          return;
        }
      }

      if (act.startsWith("ask:")) {
        await this.send(act.slice(4), surface);
        return;
      }

      if (/^(?:wf|sim|order|nav|met|model):/.test(act)) {
        chan.msgs.push({
          id: ++mid,
          role: "user",
          blocks: [{ t: "text", md: item.label }],
          ts: nowStr(),
        });
        chan.busy = true;
        try {
          await this.exec(act, surface);
        } finally {
          chan.busy = false;
        }
        return;
      }

      await this.send(act, surface);
    },
    async exec(action: string, surface: Surface) {
      const sim = useSim();
      const app = useApp();
      const met = useMet();
      const wf = useWorkflow();
      const dataV4 = useDataV4();
      const [kind, ...rest] = action.split(":");
      const arg = rest.join(":");

      if (kind === "model") {
        if (arg.startsWith("pending:")) {
          this.pendingModelTask = JSON.parse(arg.slice("pending:".length)) as PendingAgentModelTask;
          return;
        }
        if (arg === "confirm:ai" || arg === "confirm:mech") {
          const eng: RealEngineChoice = arg.endsWith("ai") ? "ai" : "mech";
          await this.confirmPendingEngine(eng, surface, true);
          return;
        }
        if (arg.startsWith("exec:")) {
          const cfg = JSON.parse(arg.slice("exec:".length)) as PendingAgentModelTask & { engine: RealEngineChoice };
          this.pendingModelTask = null;
          await this.executeModelTask(cfg, cfg.engine, surface, this.provider === "local");
          return;
        }
      }

      if (kind === "sim") {
        const body = arg.split("|")[0];
        const ci = body.indexOf(":");
        const op = ci === -1 ? body : body.slice(0, ci);
        const val = ci === -1 ? "" : body.slice(ci + 1);

        if (op === "scenario") {
          if (val.startsWith("HIS-")) {
            await dataV4.openHistoricalReview(val);
            wf.selectHistory(val);
          }
          sim.setScenario(val);
          app.toast(`情景已切换：${sim.scenario.name}`, "ok");
        }
        if (op === "reset_realtime") {
          this.pendingModelTask = null;
          sim.resetToRealtime();
          app.toast("已恢复省厅实时水雨情基线", "ok");
        }
        if (op === "custom_rain") {
          const sc = JSON.parse(val) as Scenario;
          sim.addCustomScenario(sc);
          app.toast(`已构建自定义降雨输入：${sc.name}`, "ok");
        }
        if (op === "draft_rule") {
          const rule = JSON.parse(val) as Omit<DispatchRule, "id">;
          sim.addCustomDraftRule(rule);
          app.toast(`已装入自定义方案指令：${rule.note}`, "ok");
        }
        if (op === "draft_params") {
          const text = arg.split("|")[1] ?? "自定义参数调整";
          sim.patchCustomDraftParams(JSON.parse(val) as Partial<SimParams>);
          app.toast(`已写入自定义方案参数：${text}`, "ok");
        }
        if (op === "activate_scheme") {
          const [schemeKey, engStr] = val.split(":");
          const eng: RealEngineChoice = engStr === "ai" ? "ai" : engStr === "mech" ? "mech" : sim.selectedEngine;
          const ok = await sim.activateSchemeView(schemeKey, eng);
          if (ok) {
            wf.focusScheme(schemeKey);
            app.toast(`右侧已切换展示：${sim.schemeName}`, "ok");
          }
        }
        if (op === "rule") {
          const rule = JSON.parse(val) as Omit<DispatchRule, "id">;
          sim.addCustomDraftRule(rule);
          app.toast(`已录入指令：${rule.note}`, "ok");
        }
        if (op === "model") {
          sim.setModel(val as "physical" | "ai");
          app.toast(`默认引擎已切换：${val === "ai" ? "AI 洪涝大模型" : "机理耦合模型"}`, "ok");
        }
        if (op === "play") sim.play();
        if (op === "pause") sim.pause();
        if (op === "speed") sim.speed = Number(val) >= 6 ? 6 : 1;
        if (op === "scheme") {
          sim.applyScheme(val);
          wf.focusScheme(val);
          app.toast(`方案已切换：${SCHEME_PRESETS[val]?.name}`, "ok");
        }
        if (op === "section") {
          sim.selectedSection = val as NodeKey;
          const sec = KEY_SECTIONS.find((s) => s.key === val);
          if (sec) sim.focusMap(sec.lon, sec.lat, 10.6);
        }
        if (op === "focus") {
          const [lon, lat] = val.split(":").map(Number);
          if (!Number.isNaN(lon) && !Number.isNaN(lat)) sim.focusMap(lon, lat, 11);
        }
        if (op === "interject") {
          const text = arg.split("|")[1] ?? "参数调整";
          sim.patchCustomDraftParams(JSON.parse(val));
          wf.focusScheme("CUSTOM");
          app.toast(`参数调整已装载：${text}`, "ok");
        }
      }

      if (kind === "met") {
        const [op, val] = arg.split(":");
        if (op === "typhoon") {
          met.typhoon = val;
          met.layers.typhoon = true;
          met.playing = true;
        }
      }

      if (kind === "wf") {
        if (arg === "open_history") {
          await dataV4.openHistoricalReview(wf.selectedHistoryId);
          wf.setStep("history");
        } else if (arg.startsWith("select_history:")) {
          const hid = arg.slice("select_history:".length);
          await dataV4.openHistoricalReview(hid);
          wf.selectHistory(hid);
        } else if (arg.startsWith("focus_scheme:")) {
          wf.focusScheme(arg.slice("focus_scheme:".length));
        } else if (arg.startsWith("popup_station:")) {
          const [nodeStr, metricStr] = arg.slice("popup_station:".length).split(":");
          wf.requestStationPopup(nodeStr as NodeKey, metricStr === "flow" ? "flow" : "level");
        } else if (arg.startsWith("choreo:")) {
          const cfg = JSON.parse(arg.slice("choreo:".length));
          await this.runChoreography(cfg);
          if (this.provider === "local") {
            this.chans[surface].msgs.push(
              this.buildModelReportMessage(
                {
                  kind: "choreo",
                  scenarioId: sim.scenarioId,
                  schemeKey: sim.schemeKey,
                  summary: `「${sim.scenario.name}」预定计划全流程模拟`,
                },
                cfg.engine ?? sim.selectedEngine,
              ),
            );
          }
        } else if (arg.startsWith("step:")) {
          const [stepStr, subStr] = arg.slice(5).split("|");
          if (stepStr === "history") {
            await dataV4.openHistoricalReview(wf.selectedHistoryId);
          }
          wf.setStep(stepStr as WorkflowStage);
          if (subStr) wf.setDispatchSubTab(subStr as DispatchSubTab);
        }
      }

      if (kind === "nav") await router.push(arg);

      if (kind === "order") {
        const sch = sim.schemes();
        const chosen = SCHEME_PRESETS[sim.schemeKey] ? sim.schemeKey : "CUSTOM";
        const no = `东苕溪调〔2026〕${String(app.orderCount).padStart(3, "0")}号`;
        const fname = await generateOrderDocx({
          scenarioName: sim.scenario.name,
          scenarioDesc: sim.scenario.desc,
          schemes: sch,
          chosen,
          orderNo: app.orderCount++,
          model: sim.model,
          activeResult: sim.result ?? undefined,
          params: sim.params,
          dispatchRules: sim.dispatchRules,
          schemeName: sim.schemeName,
        });
        app.orders.unshift({ no, name: fname, tm: new Date().toTimeString().slice(0, 5) });
        app.toast(`调令已生成下载：${fname}`, "ok");
      }

      if (kind === "ask" && this.depth < 3) {
        this.depth++;
        await this.send(arg, surface);
        this.depth--;
      }
    },
    async resolveHitl(proposal: HitlProposal, decision: "apply" | "dismiss" | "revert") {
      const app = useApp();
      const sim = useSim();
      const wf = useWorkflow();
      const chan = this.chans.workspace;

      if (decision === "apply") {
        await this.exec(proposal.applyAction, "workspace");
        proposal.status = "applied";
        wf.setStep("dispatch");
        const targetScheme = proposal.applyAction.startsWith("wf:focus_scheme:")
          ? proposal.applyAction.slice("wf:focus_scheme:".length)
          : "CUSTOM";
        wf.focusScheme(targetScheme);
        const task: PendingAgentModelTask = {
          kind: "dispatch_scheme",
          scenarioId: sim.scenarioId,
          schemeKey: targetScheme,
          force: targetScheme === "CUSTOM",
          summary: `采纳建议「${proposal.title}」`,
        };
        this.pendingModelTask = task;
        const card = createEnginePickBlock({
          title: "采纳方案远端模型校核",
          targetLabel: `${sim.scenario.name} · ${proposal.title}`,
          hasGateHint: true,
          task,
        });
        chan.msgs.push({
          id: ++mid,
          role: "agent",
          agent: "dispatch",
          ts: nowStr(),
          blocks: [
            { t: "text", md: `已采纳 **「${proposal.title}」**，请选择模型引擎启动现场实算：` },
            card,
          ],
        });
        app.toast("已采纳调度建议，请选择模型引擎启动实算", "ok");
      } else if (decision === "dismiss") {
        proposal.status = "dismissed";
        app.toast("已暂缓该推荐方案，保持当前工况", "warn");
      } else if (decision === "revert" && proposal.revertAction) {
        await this.exec(proposal.revertAction, "workspace");
        proposal.status = "pending";
      }
    },
    async send(text: string, surface: Surface = "workspace", anchorName?: string) {
      const chan = this.chans[surface];
      const trimmed = text.trim();
      if (!trimmed || chan.busy) return;
      const app = useApp();
      const wf = useWorkflow();
      const sim = useSim();
      const usedAnchor = anchorName ?? (surface === "workspace" ? wf.spatialAnchor?.name : undefined);

      // 1) 若当前存在待确认的模型引擎选择卡，且用户输入了“AI快算 / 机理精算 / 第一个”或“取消”：
      const activeProp = this.findLatestPendingProposal(surface);
      if (this.pendingModelTask || activeProp) {
        if (isCancelModelIntent(trimmed)) {
          chan.msgs.push({
            id: ++mid,
            role: "user",
            blocks: [{ t: "text", md: trimmed }],
            anchor: usedAnchor,
            ts: nowStr(),
          });
          if (activeProp) activeProp.status = "cancelled";
          this.pendingModelTask = null;
          chan.msgs.push({
            id: ++mid,
            role: "agent",
            agent: "coordinator",
            ts: nowStr(),
            blocks: [
              { t: "text", md: "已取消本次待算任务，当前画布状态保持不变。" },
              buildStageNextActions({
                step: wf.step,
                isHistorical: sim.isHistorical,
                scenarioId: sim.scenarioId,
                selectedHistoryId: wf.selectedHistoryId,
                schemeKey: sim.schemeKey,
                safetyOverall: sim.safetyAudit.overall,
              }),
            ],
          });
          return;
        }

        const picked = detectExplicitEngine(trimmed, true);
        // 仅当用户这句话是在回复模型选择（而非同时发起全新暴雨/全新场次命令）时直接确认挂起任务
        const isBrandNewTopic = /复盘.*(?:1999|2013|2019|2021|2026|烟花|利奇马|菲特|白海豚|梅雨)|(?:\d+)\s*(?:mm|毫米)|切换.*预报/.test(
          trimmed,
        );
        if (picked && !isBrandNewTopic) {
          chan.msgs.push({
            id: ++mid,
            role: "user",
            blocks: [{ t: "text", md: trimmed }],
            anchor: usedAnchor,
            ts: nowStr(),
          });
          if (activeProp) {
            await this.pickEngineForProposal(activeProp, picked, surface, false);
          } else if (this.pendingModelTask) {
            const task = this.pendingModelTask;
            this.pendingModelTask = null;
            chan.busy = true;
            try {
              await this.executeModelTask(task, picked, surface, true);
            } catch (e: any) {
              app.toast(`模型调用异常：${e?.message ?? e}`, "err");
            } finally {
              chan.busy = false;
            }
          }
          return;
        }

        // 用户发起了其他新话题：将旧挂起确认卡标为 superseded，避免底部快捷胶囊永久卡在选模型态
        this.supersedePendingProposals(surface);
        this.pendingModelTask = null;
      }

      chan.msgs.push({
        id: ++mid,
        role: "user",
        blocks: [{ t: "text", md: trimmed }],
        anchor: usedAnchor,
        ts: nowStr(),
      });

      chan.busy = true;

      const ctx = await this.ctx();
      const queryText = usedAnchor && !trimmed.includes(usedAnchor) ? `[针对${usedAnchor}] ${trimmed}` : trimmed;
      const local = interpret(queryText, ctx, surface);
      let blocks: Block[] = local.blocks;
      let thinking = local.thinking;
      let actions = local.actions;
      let activeAgent: AgentRole = local.agent ?? "coordinator";
      let trace: AgentTraceStep[] | undefined = local.trace;
      const pv = PROVIDERS.find((p) => p.id === this.provider)!;

      if (this.provider !== "local" && this.cfg.key) {
        const history = chan.msgs.slice(0, -1).map((m) => ({
          role: (m.role === "user" ? "user" : "assistant") as "user" | "assistant",
          content:
            m.blocks
              .filter((b) => b.t === "text")
              .map((b) => (b as Block & { t: "text" }).md.replace(/\*/g, ""))
              .join("\n") || "（流程工具操作）",
        }));
        try {
          const out = await llmRun({
            text: queryText,
            surface,
            ctx,
            providerName: pv.name,
            history,
            cfg: { baseUrl: this.cfg.baseUrl || pv.base, key: this.cfg.key, model: this.cfg.model || pv.model },
            exec: (a) => this.exec(a, surface),
          });
          blocks = out.blocks;
          thinking = ["大模型调度推理", ...out.thinking];
          activeAgent = out.agent ?? activeAgent;
          trace = out.trace ?? trace;
          actions = [];
        } catch (e: any) {
          thinking = [...local.thinking, "LLM API 不可达 → 回退本地确定性流程引擎"];
          app.toast(`LLM 服务不可达（${e?.message ?? "network"}），已平滑切换本地推演引擎`, "warn");
          blocks = [...local.blocks];
        }
      }

      // 先推送助手的回复/确认卡消息，再执行可能耗时的异步模型动作（让进度在卡片与画布同步实时跳动）
      chan.msgs.push({
        id: ++mid,
        role: "agent",
        blocks,
        thinking,
        agent: activeAgent,
        trace,
        ts: nowStr(),
      });

      try {
        for (const a of actions) await this.exec(a, surface);
      } catch (e) {
        app.toast(`工具执行异常：${(e as Error)?.message ?? e}`, "err");
      } finally {
        chan.busy = false;
      }
    },
    greet(surface: Surface) {
      const chan = this.chans[surface];
      if (chan.msgs.length) return;
      const dataV4 = useDataV4();
      const pyVal = dataV4.realtime?.sections.PY?.waterLevelM ?? 1.46;
      const pyLv = pyVal.toFixed(2);
      const pyMargin = 5.66 - pyVal;
      const pyStatus =
        pyMargin >= 0 ? `距警戒 ${pyMargin.toFixed(2)} m` : `超警戒 ${Math.abs(pyMargin).toFixed(2)} m`;
      const qsLv = (dataV4.realtime?.reservoirs.QS?.waterLevelM ?? 23.88).toFixed(2);
      chan.msgs.push({
        id: ++mid,
        role: "agent",
        ts: nowStr(),
        agent: "coordinator",
        blocks: [
          {
            t: "text",
            md: `欢迎进入**东苕溪预报调度智能体**。当前实时态势：青山水库 **${qsLv} m**（汛限 25.00m）、瓶窑站 **${pyLv} m**（${pyStatus}），全流域运行平稳。\n\n已贯通 **实时态势 → 气象预报 → 洪水预警 → 调度推演（优化调度 / 调令调度 / 自定义调度）→ 调令发布** 及 **历史复盘** 全业务流程：`,
          },
          {
            t: "actions",
            items: [
              { label: "查看平台全部业务流程", act: "ask:介绍一下平台各个业务流程" },
              { label: "按预定计划模拟未来72h强降雨", act: "ask:按预定计划模拟未来72h强降雨", tone: "primary" },
              { label: "历史典型事件复盘", act: "ask:进行历史典型事件复盘" },
              { label: "查询当前洪水预警", act: "ask:查询洪水预警情况" },
              { label: "模拟临安山区24h暴雨180mm", act: "ask:模拟临安山区24小时暴雨180mm" },
            ],
          },
        ],
      });
    },
  },
});
