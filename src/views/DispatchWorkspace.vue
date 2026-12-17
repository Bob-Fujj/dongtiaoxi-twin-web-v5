<template>
  <div class="dw">
    <div class="ws-main panel">
      <div class="canvas-hdr" :class="{ hist: sim.isHistorical }">
        <div class="ch-left">
          <span class="bar"></span>
          <select
            class="ws-stage-sel"
            :value="wf.step"
            title="切换业务页面"
            @change="onStageChange"
          >
            <option v-for="opt in STAGE_OPTIONS" :key="opt.id" :value="opt.id">
              {{ opt.label }}
            </option>
          </select>

          <span v-if="wf.step !== 'live'" class="tag" :class="sim.isHistorical ? 'magenta' : 'cyan'">
            {{ sim.isHistorical ? `历史复盘 · ${sim.scenario.name}` : sim.scenario.name }}
          </span>
          <span
            v-if="wf.step === 'dispatch' || wf.step === 'order' || wf.step === 'history'"
            class="tag green"
          >
            {{ sim.schemeName }}
          </span>
        </div>

        <div class="ch-right">
          <button
            v-if="sim.isHistorical"
            class="btn ghost sm"
            @click="exitHistoryToLive"
          >
            退出历史复盘 · 回实时态势
          </button>
        </div>
      </div>

      <transition name="fade">
        <div v-if="sim.isJobRunning && wf.step !== 'dispatch'" class="choreo-bar job-bar">
          <span class="ch-spin"></span>
          <span class="tag" :class="sim.job.engine === 'mech' ? 'green' : 'cyan'">
            {{ sim.job.engine === "mech" ? "机理耦合模型" : "AI 洪涝模型" }}
          </span>
          <b class="jb-stage">{{ sim.job.stage }}</b>
          <div class="jb-track">
            <div class="jb-fill" :style="{ width: `${Math.max(4, sim.job.progress)}%` }"></div>
          </div>
          <span class="num jb-pct">{{ Math.round(sim.job.progress) }}% · {{ sim.job.elapsedSec }}s</span>
          <button class="btn ghost sm jb-cancel" @click="onCancelJob">取消</button>
        </div>
        <div v-else-if="wf.choreoRunning" class="choreo-bar">
          <span class="ch-spin"></span>
          <span class="tag cyan num">步骤 {{ wf.choreoIndex }}/{{ wf.choreoTotal }}</span>
          <b>{{ wf.choreoText }}</b>
        </div>
        <div v-else-if="sim.job.status === 'error' && wf.step !== 'dispatch'" class="choreo-bar err-bar">
          <span class="tag amber">降级提示</span>
          <span class="eb-txt">{{ sim.job.stage }}</span>
          <button class="btn ghost sm" style="margin-left:auto" @click="sim.cancelModelJob()">关闭</button>
        </div>
      </transition>

      <div class="wf-stage">
        <KeepAlive :max="6">
          <component :is="activeComp" :key="wf.step" />
        </KeepAlive>
      </div>
    </div>

    <div class="console-col panel">
      <div class="panel-h">
        <span class="bar"></span>
        <h3>智能体协同对话</h3>
        <select v-model="agent.provider" @change="agent.saveCfg()" class="pv-sel">
          <option v-for="p in PROVIDERS" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button class="btn ghost sm" title="大模型配置" @click="cfgOpen = true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0 4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        </button>
      </div>

      <div class="chat-wrap"><AgentChat surface="workspace" /></div>
    </div>

    <AgentConfig v-if="cfgOpen" @close="cfgOpen = false" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, type Component } from "vue";
import AgentChat from "../components/AgentChat.vue";
import AgentConfig from "../components/AgentConfig.vue";
import StepLive from "../workspace/StepLive.vue";
import StepMeteo from "../workspace/StepMeteo.vue";
import StepHistory from "../workspace/StepHistory.vue";
import StepWarning from "../workspace/StepWarning.vue";
import StepDispatch from "../workspace/StepDispatch.vue";
import StepOrder from "../workspace/StepOrder.vue";
import { useWorkflow } from "../stores/workflow";
import { useSim } from "../stores/sim";
import { useDataV4 } from "../stores/dataV4";
import { useAgent, PROVIDERS } from "../stores/agent";
import { useApp } from "../stores/app";
import type { WorkflowStage } from "../lib/types";

const STAGE_OPTIONS: { id: WorkflowStage; label: string }[] = [
  { id: "live", label: "实时态势" },
  { id: "history", label: "历史复盘" },
  { id: "meteo", label: "气象预报" },
  { id: "warning", label: "洪水预警" },
  { id: "dispatch", label: "调度推演" },
  { id: "order", label: "调令发布" },
];

const STEP_COMPONENTS: Record<WorkflowStage, Component> = {
  live: StepLive,
  meteo: StepMeteo,
  history: StepHistory,
  warning: StepWarning,
  dispatch: StepDispatch,
  order: StepOrder,
};

const wf = useWorkflow();
const sim = useSim();
const dataV4 = useDataV4();
const agent = useAgent();
const app = useApp();
const cfgOpen = ref(false);
const activeComp = computed(() => STEP_COMPONENTS[wf.step] ?? StepLive);

async function onStageChange(e: Event) {
  const next = (e.target as HTMLSelectElement).value as WorkflowStage;
  if (next === "history") {
    await dataV4.openHistoricalReview(wf.selectedHistoryId);
    wf.setStep("history");
    return;
  }
  if ((next === "live" || next === "meteo") && sim.isHistorical) {
    sim.resetToRealtime();
  }
  wf.setStep(next);
}

function exitHistoryToLive() {
  sim.resetToRealtime();
  wf.setStep("live");
  app.toast("已退回流域当前实时态势", "ok");
}

function onCancelJob() {
  sim.cancelModelJob();
  app.toast("已取消当前远端模型计算任务", "warn");
}

onMounted(() => agent.greet("workspace"));
</script>

<style scoped>
.dw { display: grid; grid-template-columns: 1fr 410px; gap: 10px; padding: 10px; height: 100%; overflow: hidden; }
.ws-main { position: relative; min-width: 0; min-height: 0; display: flex; flex-direction: column; }

.canvas-hdr {
  height: 42px; flex: 0 0 42px; display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 0 12px; border-bottom: 1px solid rgba(23, 195, 207, 0.25);
  background: linear-gradient(90deg, rgba(8, 36, 52, 0.92), rgba(4, 20, 31, 0.82));
  border-left: 3px solid var(--cyan); overflow: hidden;
}
.canvas-hdr.hist { border-left-color: var(--magenta); }

.ch-left { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; flex-wrap: nowrap; overflow: hidden; }
.ch-left .bar { width: 3px; height: 15px; background: linear-gradient(180deg, var(--cyan), var(--aqua)); box-shadow: 0 0 8px var(--cyan); flex-shrink: 0; }
.ws-stage-sel {
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: 0.05em;
  padding: 4px 26px 4px 10px;
  color: #fff;
  background-color: rgba(6, 30, 44, 0.94);
  border: 1px solid rgba(58, 224, 255, 0.48);
  border-radius: 4px;
  cursor: pointer;
  box-shadow: 0 0 12px rgba(58, 224, 255, 0.14);
}
.ws-stage-sel:hover, .ws-stage-sel:focus {
  border-color: var(--cyan);
  outline: none;
}
.ch-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.src-pill { cursor: help; }

.choreo-bar {
  position: absolute; top: 42px; left: 0; right: 0; z-index: 25;
  display: flex; align-items: center; gap: 10px;
  padding: 6px 14px; border-bottom: 1px solid rgba(58, 224, 255, 0.45);
  background: linear-gradient(90deg, rgba(10, 46, 66, 0.96), rgba(6, 28, 42, 0.95));
  backdrop-filter: blur(6px);
  font-size: 12.5px; color: var(--cyan);
}
.choreo-bar b { color: #fff; font-weight: 600; }
.job-bar .jb-stage {
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.jb-track {
  flex: 1;
  min-width: 90px;
  max-width: 240px;
  height: 6px;
  border-radius: 3px;
  background: rgba(4, 18, 28, 0.85);
  border: 1px solid rgba(58, 224, 255, 0.3);
  overflow: hidden;
  margin-left: auto;
}
.jb-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--aqua), var(--cyan));
  box-shadow: 0 0 8px var(--cyan);
  transition: width 0.35s ease;
}
.jb-pct { font-size: 12px; color: #fff; white-space: nowrap; }
.jb-cancel { padding: 2px 8px; font-size: 11px; border-color: rgba(255, 180, 84, 0.5); color: var(--amber); }

.err-bar {
  background: linear-gradient(90deg, rgba(255, 180, 84, 0.16), rgba(32, 22, 12, 0.88));
  border-bottom-color: rgba(255, 180, 84, 0.45);
  color: var(--amber);
}
.eb-txt { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.ch-spin {
  width: 13px; height: 13px; border-radius: 50%;
  border: 2px solid rgba(58, 224, 255, 0.28); border-top-color: var(--cyan);
  animation: spin 0.75s linear infinite; flex-shrink: 0;
}
@keyframes spin { to { transform: rotate(360deg); } }

.wf-stage { flex: 1; min-height: 0; padding: 10px; overflow: hidden; }
.wf-stage > :deep(*) { height: 100%; }

.console-col { min-height: 0; display: flex; flex-direction: column; }
.pv-sel { margin-left: auto; font-size: 11px; padding: 2px 6px; max-width: 132px; }
.ctx-bar {
  display: flex; align-items: center; gap: 7px; padding: 5px 12px;
  border-bottom: 1px solid rgba(18, 69, 90, 0.65); background: rgba(4, 18, 28, 0.7);
  font-size: 11.5px; color: var(--mut); white-space: nowrap; overflow: hidden;
}
.ctx-step { color: var(--cyan); font-weight: 700; }
.ctx-sep { color: var(--mut2); }
.ctx-sc { overflow: hidden; text-overflow: ellipsis; }
.ctx-st.danger { color: var(--red); font-weight: 700; }
.ctx-st.warn { color: var(--amber); font-weight: 700; }
.ctx-st.safe { color: var(--green); font-weight: 700; }
.chat-wrap { flex: 1; min-height: 0; }
.chat-foot { padding: 5px 12px; border-top: 1px solid var(--line); font-size: 10px; }
</style>
