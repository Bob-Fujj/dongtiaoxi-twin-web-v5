<template>
  <div class="chat" :class="{ compact }">
    <div class="msgs" ref="box">
      <MsgView
        v-for="m in chan.msgs"
        :key="m.id"
        :msg="m"
        :surface="surface"
        @revealed="scrollToBottom"
      />
      <div v-if="chan.busy" class="thinking-live">
        <span class="dot run"></span>
        <span>
          {{
            sim.isJobRunning
              ? `${sim.job.stage} (${Math.round(sim.job.progress)}% · ${sim.job.elapsedSec}s)`
              : wf.choreoRunning && wf.choreoText
                ? wf.choreoText
                : "智能体正在解析流程与调用工具…"
          }}
        </span>
        <button
          v-if="sim.isJobRunning"
          type="button"
          class="btn ghost xs live-cancel"
          @click="agent.cancelActiveModelRun(surface)"
        >
          取消计算
        </button>
      </div>
    </div>

    <div v-if="surface === 'workspace' && wf.spatialAnchor" class="anchor-bar">
      <div class="ab-top">
        <span class="ab-tag">📍 已定位：{{ wf.spatialAnchor.name }}</span>
        <span class="lab">{{ TYPE_NAMES[wf.spatialAnchor.type] ?? wf.spatialAnchor.type }}</span>
        <button type="button" class="ab-clr" title="解除定位" @click="wf.setSpatialAnchor(null)">✕</button>
      </div>
      <div class="ab-chips">
        <button
          v-for="q in anchorPrompts"
          :key="q"
          type="button"
          class="ab-chip"
          :disabled="chan.busy"
          @click="sendAnchored(q)"
        >{{ q }}</button>
      </div>
    </div>

    <div class="chips">
      <button
        v-for="c in chips"
        :key="c.act + c.label"
        type="button"
        class="chip"
        :class="c.tone"
        :disabled="chan.busy"
        @click="agent.clickAction(c, surface)"
      >{{ c.label }}</button>
    </div>
    <div class="inputrow">
      <input
        v-model="text"
        type="text"
        :placeholder="placeholder"
        :disabled="chan.busy && !sim.isJobRunning"
        @keyup.enter="submit"
      />
      <button type="button" class="btn primary sm" :disabled="chan.busy || !text.trim()" @click="submit">发送</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useAgent } from "../stores/agent";
import { useSim } from "../stores/sim";
import { useWorkflow } from "../stores/workflow";
import type { ActionItem } from "../lib/types";
import type { Surface } from "../lib/agentEngine";
import MsgView from "./MsgView.vue";

const props = withDefaults(defineProps<{ compact?: boolean; surface?: Surface }>(), { surface: "workspace" });
const agent = useAgent();
const sim = useSim();
const wf = useWorkflow();
const text = ref("");
const box = ref<HTMLElement>();
const chan = computed(() => agent.chans[props.surface]);

const TYPE_NAMES: Record<string, string> = {
  reservoir: "控制水库",
  hydro: "水文断面",
  gate: "防洪闸门",
  rain: "雨量站点",
};

const chips = computed<ActionItem[]>(() => {
  if (agent.pendingModelTask) {
    return [
      { label: "⚡ AI 大模型快算", act: "model:confirm:ai", tone: "primary" },
      { label: "🔬 机理耦合模型精算", act: "model:confirm:mech", tone: "green" },
      { label: "✕ 取消本次待算", act: "model:cancel", tone: "ghost" },
    ];
  }
  if (wf.step === "live") {
    return [
      { label: "查看平台全部流程", act: "ask:介绍一下平台各个业务流程" },
      { label: "历史典型事件复盘", act: "ask:进行历史典型事件复盘" },
      { label: "模拟未来72h强降雨", act: "ask:按预定计划模拟未来72h强降雨" },
      { label: "查询当前洪水预警", act: "ask:查询洪水预警情况" },
    ];
  }
  if (wf.step === "history") {
    return [
      { label: "复盘 2021 烟花台风", act: "ask:复盘 2021 烟花台风" },
      { label: "复盘 2026 白海豚洪水", act: "ask:复盘 2026 白海豚洪水", tone: "primary" },
      { label: "试算优化调度方案", act: "ask:运行优化调度方案" },
      { label: "返回实时态势", act: "ask:返回流域实时态势" },
    ];
  }
  if (wf.step === "meteo") {
    return [
      { label: "切换未来72h强降雨预报", act: "ask:切换未来72h强降雨预报" },
      { label: "模拟临安24h暴雨180mm", act: "ask:模拟临安山区24小时暴雨180mm" },
      { label: "按预定计划全流程推演", act: "ask:按预定计划模拟" },
      { label: "进入洪水预警页", act: "ask:查询洪水预警情况" },
    ];
  }
  if (wf.step === "warning") {
    return [
      { label: "进入调度推演选方案", act: "ask:进入调度推演" },
      { label: "试算优化调度方案", act: "ask:运行优化调度方案" },
      { label: "对比优化与调令调度", act: "ask:对比优化调度与调令调度" },
      { label: "回到气象预报", act: "ask:回到气象预报" },
    ];
  }
  if (wf.step === "dispatch") {
    return [
      { label: "试算优化调度方案", act: "ask:运行优化调度方案" },
      { label: "对比优化与调令调度", act: "ask:对比优化调度与调令调度" },
      { label: "青山未来6h按80流量下泄", act: "ask:青山水库未来6小时按80个流量下泄" },
      { label: "进入调令发布", act: "ask:进入调令发布" },
    ];
  }
  return [
    { label: "生成并下载 Word 调令", act: "ask:生成并下载正式 Word 调令", tone: "primary" },
    { label: "返回调度推演", act: "ask:返回调度推演" },
    { label: "返回实时态势", act: "ask:返回流域实时态势" },
  ];
});

const anchorPrompts = computed(() => {
  const s = wf.spatialAnchor;
  if (!s) return [];
  if (s.type === "reservoir") return [`${s.name} 当前水位与下泄工况`, `${s.name} 未来6小时按80个流量下泄`];
  if (s.type === "gate") return [`${s.name} 当前闸门开度与过流工况`, `${s.name} 开度调至85%试算`];
  if (s.type === "rain") return [`${s.name} 近期雨情分析`, `该片区强降雨对瓶窑洪峰影响`];
  return [`${s.name} 水位过程线与超警风险`, `在地图弹窗查看 ${s.name} 方案对比曲线`];
});

const placeholder = computed(() => {
  if (agent.pendingModelTask) {
    return "请点击上方卡片选择引擎，或输入：AI快算 / 机理精算 / 取消…";
  }
  if (wf.spatialAnchor) {
    return `针对「${wf.spatialAnchor.name}」发指令，如：查看工况 / 未来6小时按80流量下泄…`;
  }
  return sim.playing
    ? "推演播放中 · 可随时用自然语言切流程、查工程工况或下达调度指令…"
    : "输入自然语言，如：介绍各业务流程 / 复盘2021烟花 / 模拟72h强降雨 / 运行优化调度…";
});

function scrollToBottom() {
  const el = box.value;
  if (!el) return;
  el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
}

function sendAnchored(q: string) {
  const name = wf.spatialAnchor?.name;
  agent.send(q, props.surface, name);
}
function submit() {
  const t = text.value.trim();
  if (!t || chan.value.busy) return;
  text.value = "";
  const name = props.surface === "workspace" ? wf.spatialAnchor?.name : undefined;
  agent.send(t, props.surface, name);
}
watch(() => [chan.value.msgs.length, chan.value.busy], async () => {
  await nextTick();
  scrollToBottom();
});
</script>

<style scoped>
.chat { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.msgs { flex: 1; min-height: 0; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 12px; }
.thinking-live { display: flex; gap: 8px; align-items: center; color: var(--cyan); font-size: 12px; padding: 4px 0; }
.live-cancel { margin-left: auto; padding: 2px 7px; font-size: 11px; color: var(--amber); border-color: rgba(255, 180, 84, 0.45); }
.anchor-bar {
  padding: 6px 12px; border-top: 1px solid rgba(255, 180, 84, 0.35);
  background: linear-gradient(90deg, rgba(255, 180, 84, 0.12), rgba(6, 32, 46, 0.65));
  display: flex; flex-direction: column; gap: 5px;
}
.ab-top { display: flex; align-items: center; gap: 8px; }
.ab-tag { font-size: 11.5px; font-weight: 700; color: var(--amber); }
.ab-clr { margin-left: auto; font-size: 11px; color: var(--mut2); padding: 0 5px; }
.ab-clr:hover { color: #fff; }
.ab-chips { display: flex; flex-wrap: wrap; gap: 5px; }
.ab-chip {
  font-size: 11px; padding: 2px 8px; border-radius: 10px;
  color: #ffe3b0; border: 1px solid rgba(255, 180, 84, 0.45);
  background: rgba(40, 28, 12, 0.55); cursor: pointer;
}
.ab-chip:hover:not(:disabled) { border-color: var(--amber); color: #fff; }
.ab-chip:disabled { opacity: 0.5; cursor: not-allowed; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 6px 12px; border-top: 1px solid rgba(18, 69, 90, 0.6); }
.chip {
  font-size: 11.5px; padding: 3px 9px; border-radius: 12px; color: var(--mut);
  border: 1px solid var(--line); background: rgba(6, 32, 46, 0.5); transition: all 0.18s; cursor: pointer;
}
.chip:hover:not(:disabled) { color: var(--cyan); border-color: var(--aqua); }
.chip:disabled { opacity: 0.5; cursor: not-allowed; }
.chip.primary { color: var(--cyan); border-color: var(--cyan); background: rgba(23, 195, 207, 0.18); font-weight: 600; }
.chip.green { color: var(--green); border-color: rgba(70, 224, 140, 0.5); background: rgba(70, 224, 140, 0.12); }
.chip.ghost { color: var(--mut2); }
.inputrow { display: flex; gap: 8px; padding: 8px 12px; border-top: 1px solid var(--line); }
.inputrow input { flex: 1; }
</style>
