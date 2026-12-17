<template>
  <div class="msg" :class="msg.role">
    <div class="who lab">
      <template v-if="msg.role === 'user'">
        <span>值班调度员</span>
        <span v-if="msg.anchor" class="anc-pill">📍 {{ msg.anchor }}</span>
      </template>
      <template v-else>
        <span class="ag-pill" style="color:var(--cyan);border-color:var(--aqua)">预报调度助手</span>
      </template>
      <span>· {{ msg.ts }}</span>
    </div>

    <div v-if="msg.role === 'agent' && msg.trace?.length" class="trace-box">
      <div class="trace-h" @click="traceOpen = !traceOpen">
        <span class="lab">{{ traceOpen ? "▾" : "▸" }} 模型与工具执行过程（{{ msg.trace.length }} 步）</span>
        <span class="lab">{{ traceOpen ? "收起" : "展开" }}</span>
      </div>
      <div v-if="traceOpen" class="trace-list">
        <div v-for="(tr, i) in msg.trace" :key="i" class="tr-row">
          <span class="tr-ag" style="color:var(--cyan)">•</span>
          <span class="tr-tx">{{ tr.step }}</span>
        </div>
      </div>
    </div>

    <div v-if="msg.role === 'agent' && thinkShown < (msg.thinking?.length ?? 0) && !msg.trace?.length" class="think">
      <div v-for="(t, i) in (msg.thinking ?? []).slice(0, thinkShown + 1)" :key="i" class="think-line">▸ {{ t }}</div>
    </div>

    <template v-for="(b, i) in msg.blocks" :key="i">
      <div v-show="i < revealed" class="blk">
        <div v-if="b.t === 'text'" class="md" v-html="md(b.md)"></div>

        <div v-else-if="b.t === 'card'" class="card" :class="b.tone">
          <div class="card-t">{{ b.title }}</div>
          <div v-for="(r, j) in b.rows" :key="j" class="card-r"><span>{{ r[0] }}</span><b>{{ r[1] }}</b></div>
        </div>

        <div v-else-if="b.t === 'engine_pick'" class="ep-card" :class="b.proposal.status">
          <div class="ep-head">
            <span class="ag-pill ep-badge">模型引擎确认</span>
            <b class="ep-title">{{ b.proposal.title }}</b>
            <span v-if="b.proposal.status === 'pending'" class="tag amber">待选择</span>
            <span v-else-if="b.proposal.status === 'running'" class="tag cyan">计算中</span>
            <span v-else-if="b.proposal.status === 'done'" class="tag green">已完成</span>
            <span v-else-if="b.proposal.status === 'error'" class="tag red">可重试</span>
            <span v-else class="tag mut">{{ b.proposal.status === "cancelled" ? "已取消" : "已跳过" }}</span>
          </div>

          <div class="ep-target">
            <span class="lab">推演目标：</span>
            <b>{{ b.proposal.targetLabel }}</b>
          </div>
          <div v-if="b.proposal.detail" class="ep-detail">{{ b.proposal.detail }}</div>
          <div v-if="b.proposal.hasGateHint && (b.proposal.status === 'pending' || b.proposal.status === 'error')" class="ep-hint">
            提示：含水闸开度/分洪控制时，AI 模型采用本地水力耦合快算（~20s），机理模型执行五闸一二维水动力精算。
          </div>
          <div v-if="b.proposal.status === 'error' && b.proposal.errorText" class="ep-err">
            上次调用异常：{{ b.proposal.errorText }}（可重新选择引擎重试）
          </div>

          <div v-if="b.proposal.status === 'pending' || b.proposal.status === 'error'" class="ep-grid">
            <button
              type="button"
              class="ep-opt ai"
              :disabled="chanBusy || sim.isJobRunning"
              @click.stop="agent.pickEngineForProposal(b.proposal, 'ai', surface)"
            >
              <div class="epo-top">
                <span class="epo-ic">⚡</span>
                <b>AI 大模型快算</b>
                <span class="tag cyan">{{ b.proposal.precomputedEngines?.ai ? "预存秒开" : "~20s" }}</span>
              </div>
              <span class="epo-sub">
                {{
                  b.proposal.precomputedEngines?.ai
                    ? "命中后台 A 类预存成果，点击秒级展开"
                    : "River-GFNO · 快速输出 5 站流量与 32 万网格水深"
                }}
              </span>
            </button>

            <button
              type="button"
              class="ep-opt mech"
              :disabled="chanBusy || sim.isJobRunning"
              @click.stop="agent.pickEngineForProposal(b.proposal, 'mech', surface)"
            >
              <div class="epo-top">
                <span class="epo-ic">🔬</span>
                <b>机理耦合模型精算</b>
                <span class="tag green">{{ b.proposal.precomputedEngines?.mech ? "预存秒开" : "五闸精算" }}</span>
              </div>
              <span class="epo-sub">
                {{
                  b.proposal.precomputedEngines?.mech
                    ? "命中后台 A 类预存成果，点击秒级展开"
                    : "SWMM-ANUGA · 三库五闸一二维水动力联合求解"
                }}
              </span>
            </button>
          </div>

          <div v-if="b.proposal.status === 'pending' || b.proposal.status === 'error'" class="ep-foot">
            <span class="lab">点击上方卡片立即启动，也可直接输入“AI快算”或“机理精算”</span>
            <button
              type="button"
              class="btn ghost xs"
              :disabled="chanBusy"
              @click.stop="agent.cancelEngineProposal(b.proposal, surface)"
            >
              取消
            </button>
          </div>

          <div v-else-if="b.proposal.status === 'running'" class="ep-run">
            <div class="epr-row">
              <span class="ep-spin"></span>
              <span>
                正在运行{{ b.proposal.chosenEngine === "ai" ? " AI 大模型" : "机理耦合模型" }}：{{
                  sim.job.stage || "提交计算任务…"
                }}
              </span>
              <b class="num epr-pct">{{ Math.round(sim.job.progress) }}% · {{ sim.job.elapsedSec }}s</b>
            </div>
            <div class="epr-track">
              <div class="epr-fill" :style="{ width: `${Math.max(5, sim.job.progress)}%` }"></div>
            </div>
            <div class="ep-foot">
              <span class="lab">左侧业务画布正在同步接收实时进度</span>
              <button
                type="button"
                class="btn ghost xs"
                @click.stop="agent.cancelEngineProposal(b.proposal, surface)"
              >
                取消计算
              </button>
            </div>
          </div>

          <div v-else-if="b.proposal.status === 'done'" class="ep-done">
            <span>
              ✓ 已采用
              <b>{{ b.proposal.chosenEngine === "ai" ? "AI 洪涝大模型 (River-GFNO)" : "机理耦合模型 (SWMM-ANUGA)" }}</b>
              完成计算
            </span>
            <button
              type="button"
              class="btn ghost xs"
              :disabled="chanBusy || sim.isJobRunning"
              @click.stop="agent.pickEngineForProposal(b.proposal, b.proposal.chosenEngine === 'ai' ? 'mech' : 'ai', surface)"
            >
              换{{ b.proposal.chosenEngine === "ai" ? "机理模型" : "AI 模型" }}对比算
            </button>
          </div>

          <div v-else class="ep-done mut">
            <span>该待算任务{{ b.proposal.status === "cancelled" ? "已取消" : "已随后续操作跳过" }}</span>
            <button
              type="button"
              class="btn ghost xs"
              :disabled="chanBusy || sim.isJobRunning"
              @click.stop="b.proposal.status = 'pending'"
            >
              重新选择引擎
            </button>
          </div>
        </div>

        <div v-else-if="b.t === 'hitl'" class="hitl-card" :class="b.proposal.status ?? 'pending'">
          <div class="hl-h">
            <span class="ag-pill" :style="{ color: AGENT_DEFS[b.proposal.agent].accent, borderColor: AGENT_DEFS[b.proposal.agent].accent }">
              {{ AGENT_DEFS[b.proposal.agent].short }}
            </span>
            <b class="hl-t">{{ b.proposal.title }}</b>
            <span v-if="b.proposal.status === 'applied'" class="tag green">已采纳生效</span>
            <span v-else-if="b.proposal.status === 'dismissed'" class="tag mut">已忽略</span>
            <span v-else class="tag amber">待指挥确认</span>
          </div>
          <div class="hl-sum">{{ b.proposal.summary }}</div>
          <table class="tb hl-tb">
            <thead><tr><th>关键指标</th><th>调整前</th><th>建议后</th></tr></thead>
            <tbody>
              <tr v-for="(m, idx) in b.proposal.metrics" :key="idx">
                <td>{{ m[0] }}</td>
                <td class="n">{{ m[1] }}</td>
                <td class="n hl-after">{{ m[2] }}</td>
              </tr>
            </tbody>
          </table>
          <div class="hl-acts">
            <div v-if="!b.proposal.status || b.proposal.status === 'pending'" class="hl-btns">
              <button type="button" class="btn primary sm" :disabled="chanBusy" @click="agent.resolveHitl(b.proposal, 'apply')">✓ 确认采纳并选模型实算</button>
              <button type="button" class="btn ghost sm" :disabled="chanBusy" @click="agent.resolveHitl(b.proposal, 'dismiss')">✕ 暂不采纳</button>
            </div>
            <div v-else-if="b.proposal.status === 'applied' && b.proposal.revertAction" class="hl-btns">
              <button type="button" class="btn ghost sm" :disabled="chanBusy" @click="agent.resolveHitl(b.proposal, 'revert')">↺ 恢复基准方案</button>
            </div>
          </div>
        </div>

        <div v-else-if="b.t === 'table'" class="tbl">
          <div class="card-t">{{ b.title }}</div>
          <table class="tb"><thead><tr><th v-for="h in b.head" :key="h">{{ h }}</th></tr></thead>
            <tbody><tr v-for="(r, j) in b.rows" :key="j"><td v-for="(c, k) in r" :key="k" :class="{ n: k > 0 && /^[\d.▼▲+-]/.test(c) }">{{ c }}</td></tr></tbody></table>
        </div>

        <div v-else-if="b.t === 'chart'" class="cht">
          <div class="card-t">{{ b.title }}</div>
          <HydroChart :option="chartOpt(b)" :height="compact ? 150 : 190" />
        </div>

        <div v-else-if="b.t === 'timeline'" class="tl">
          <div class="card-t">{{ b.title }}</div>
          <div v-for="(it, j) in b.items" :key="j" class="tl-i" :class="it.tone">
            <span class="tl-tm num">{{ it.tm }}</span><span>{{ it.text }}</span>
          </div>
        </div>

        <div v-else-if="b.t === 'actions'" class="acts">
          <button
            v-for="a in b.items"
            :key="a.act + '|' + a.label"
            type="button"
            class="chip"
            :class="a.tone"
            :disabled="chanBusy"
            @click.stop="agent.clickAction(a, surface)"
          >{{ a.label }}</button>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { AgentMsg, Block } from "../lib/types";
import type { Surface } from "../lib/agentEngine";
import { useAgent } from "../stores/agent";
import { useSim } from "../stores/sim";
import { AGENT_DEFS } from "../stores/studio";
import { hydroOption, rainOption, HUES } from "../lib/chartTheme";
import { hyeto } from "../lib/scenarios";
import HydroChart from "./HydroChart.vue";

const props = withDefaults(defineProps<{ msg: AgentMsg; compact?: boolean; surface?: Surface }>(), { surface: "workspace" });
const emit = defineEmits<{ (e: "revealed"): void }>();

const agent = useAgent();
const sim = useSim();
const chanBusy = computed(() => agent.chans[props.surface].busy);
const revealed = ref(props.msg.role === "user" ? 999 : 0);
const thinkShown = ref(props.msg.role === "user" ? 999 : -1);
const traceOpen = ref(false);
let timer: ReturnType<typeof setInterval>;

onMounted(() => {
  if (props.msg.role === "user") {
    emit("revealed");
    return;
  }
  const th = props.msg.trace?.length ? 0 : (props.msg.thinking?.length ?? 0);
  const totalBlocks = props.msg.blocks.length;
  if (th + totalBlocks === 0) {
    revealed.value = 999;
    emit("revealed");
    return;
  }
  let step = 0;
  timer = setInterval(() => {
    step++;
    if (step <= th) {
      thinkShown.value = step - 1;
    } else {
      revealed.value = step - th;
    }
    emit("revealed");
    if (step >= th + totalBlocks) {
      revealed.value = 999;
      clearInterval(timer);
      emit("revealed");
    }
  }, 85);
});
onUnmounted(() => clearInterval(timer));

function inlineMd(line: string): string {
  return line
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*(.+?)\*/g, "<i>$1</i>");
}

function md(s: string): string {
  const esc = s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const lines = esc.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i].trim();
    if (
      cur.startsWith("|") &&
      i + 1 < lines.length &&
      /^\|\s*[-:]+/.test(lines[i + 1].trim())
    ) {
      const parseCells = (row: string) =>
        row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => inlineMd(c.trim()));
      const head = parseCells(lines[i]);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        bodyRows.push(parseCells(lines[i]));
        i++;
      }
      const thHtml = head.map((h) => `<th>${h}</th>`).join("");
      const trHtml = bodyRows
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<div class="md-tbl-wrap"><table class="tb md-tb"><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`);
      continue;
    }
    if (/^#{1,4}\s+/.test(cur)) {
      out.push(`<div class="md-h">${inlineMd(cur.replace(/^#{1,4}\s+/, ""))}</div>`);
    } else if (cur.startsWith("&gt;") || cur.startsWith(">")) {
      out.push(`<div class="md-q">${inlineMd(cur.replace(/^(&gt;|>)\s*/, ""))}</div>`);
    } else {
      out.push(inlineMd(lines[i]));
    }
    i++;
  }
  return out.join("<br>").replace(/(<\/div>)<br>/g, "$1");
}
function chartOpt(b: Block & { t: "chart" }) {
  if (b.kind === "rain") {
    const sc = sim.scenario;
    const bars = hyeto(sc, "PL");
    let acc = 0;
    const cum = bars.map((v) => +(acc += v).toFixed(1));
    return rainOption(bars.map((_, i) => `T+${i + 1}`), bars.map((v) => +v.toFixed(1)), cum);
  }
  const node = (b.node ?? "PY") as keyof NonNullable<typeof sim.result>["series"];
  const r = sim.result;
  if (!r) return {};
  const s = r.series[node];
  const st = node === "PY" ? { warn: 5.66, guar: 6.66 } : node === "DQ" ? { warn: 3.6, guar: 4.5 } : node === "YH" ? { warn: 5.8, guar: 6.9 } : null;
  const lines = sim.isBaselineOnly || !r.baseSeries?.[node]
    ? [{ name: s.name, data: s.level, color: HUES[0] }]
    : [
        { name: `${s.name}（当前方案）`, data: s.level, color: HUES[0] },
        { name: "常规基线", data: r.baseSeries[node].level, color: "#ffb454", dash: true },
      ];
  return hydroOption(
    lines,
    s.level.map((_, i) => `T+${i}`),
    Math.floor(sim.hour),
    st ? [{ name: "警戒", value: st.warn, color: "#ffb454" }, { name: "保证", value: st.guar, color: "#ff4d5e" }] : [],
  );
}
</script>

<style scoped>
.msg { display: flex; flex-direction: column; gap: 6px; }
.msg.user { align-items: flex-end; }
.msg.user .md {
  background: linear-gradient(90deg, rgba(23, 195, 207, 0.25), rgba(58, 224, 255, 0.15));
  border: 1px solid rgba(58, 224, 255, 0.35); padding: 7px 12px; border-radius: 4px; max-width: 88%;
}
.who { font-size: 10px; display: flex; align-items: center; gap: 6px; }
.ag-pill, .anc-pill {
  font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 10px;
  border: 1px solid; background: rgba(4, 18, 28, 0.85);
}
.anc-pill { color: var(--amber); border-color: rgba(255, 180, 84, 0.6); }

.trace-box {
  border: 1px solid rgba(18, 69, 90, 0.85); border-radius: 4px;
  background: rgba(5, 24, 36, 0.68); padding: 5px 8px;
  display: flex; flex-direction: column; gap: 3px;
}
.trace-h { display: flex; justify-content: space-between; cursor: pointer; }
.tr-row { display: flex; align-items: baseline; gap: 7px; font-size: 11px; line-height: 1.45; }
.tr-ag { font-weight: 700; font-size: 10px; min-width: 30px; flex-shrink: 0; }
.tr-tx { color: var(--mut); }

.think { border-left: 2px solid var(--line-bright); padding-left: 8px; display: flex; flex-direction: column; gap: 2px; }
.think-line { font-size: 11px; color: var(--mut2); font-family: var(--font-num); letter-spacing: 0.04em; }
.blk { animation: blkin 0.22s ease; }
@keyframes blkin { from { opacity: 0; transform: translateY(4px); } }
.md { font-size: 13px; line-height: 1.6; color: var(--ink); }
.md :deep(b) { color: var(--cyan); }
.md :deep(code) { font-family: var(--font-num); color: var(--amber); background: rgba(5, 24, 36, 0.7); padding: 1px 4px; border-radius: 3px; }
.md :deep(.md-h) { font-size: 13px; font-weight: 700; color: var(--sand); margin: 6px 0 3px; }
.md :deep(.md-q) { border-left: 2px solid var(--cyan); padding: 3px 8px; margin: 4px 0; background: rgba(23, 195, 207, 0.08); color: var(--mut); font-size: 12px; }
.md :deep(.md-tbl-wrap) { overflow-x: auto; margin: 6px 0; border: 1px solid var(--line); border-radius: 4px; background: rgba(4, 18, 28, 0.65); }
.md :deep(.md-tb) { font-size: 11.5px; }
.card, .tbl, .cht, .tl, .hitl-card, .ep-card {
  border: 1px solid var(--line); background: rgba(6, 32, 46, 0.6); border-radius: 4px; padding: 8px 10px;
}

/* 模型引擎交互确认卡 */
.ep-card {
  border-color: rgba(58, 224, 255, 0.52);
  background: linear-gradient(180deg, rgba(8, 38, 54, 0.94), rgba(4, 20, 32, 0.92));
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35), inset 0 0 16px rgba(58, 224, 255, 0.08);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.ep-card.done { border-color: rgba(70, 224, 140, 0.48); }
.ep-card.cancelled, .ep-card.superseded { opacity: 0.78; border-color: var(--line); }
.ep-head { display: flex; align-items: center; gap: 6px; }
.ep-badge { color: var(--cyan); border-color: rgba(58, 224, 255, 0.55); flex-shrink: 0; }
.ep-title { font-size: 12.5px; color: #fff; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ep-target { font-size: 12px; color: var(--ink); display: flex; align-items: baseline; gap: 4px; flex-wrap: wrap; }
.ep-target b { color: var(--cyan); }
.ep-detail { font-size: 11.5px; color: var(--mut); line-height: 1.45; }
.ep-hint {
  font-size: 11px; color: #ffd99b; line-height: 1.45;
  padding: 5px 8px; border-radius: 3px;
  background: rgba(255, 180, 84, 0.1); border: 1px solid rgba(255, 180, 84, 0.32);
}
.ep-err {
  font-size: 11px; color: #ff9aa4; line-height: 1.45;
  padding: 5px 8px; border-radius: 3px;
  background: rgba(255, 77, 94, 0.12); border: 1px solid rgba(255, 77, 94, 0.38);
}
.ep-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
}
.ep-opt {
  text-align: left;
  padding: 8px 9px;
  border-radius: 4px;
  border: 1px solid rgba(58, 224, 255, 0.38);
  background: rgba(6, 28, 42, 0.85);
  display: flex;
  flex-direction: column;
  gap: 4px;
  cursor: pointer;
  transition: all 0.16s ease;
}
.ep-opt.ai:hover:not(:disabled) {
  border-color: var(--cyan);
  background: rgba(23, 195, 207, 0.22);
  box-shadow: 0 0 12px rgba(58, 224, 255, 0.22);
  transform: translateY(-1px);
}
.ep-opt.mech {
  border-color: rgba(70, 224, 140, 0.38);
}
.ep-opt.mech:hover:not(:disabled) {
  border-color: var(--green);
  background: rgba(70, 224, 140, 0.16);
  box-shadow: 0 0 12px rgba(70, 224, 140, 0.2);
  transform: translateY(-1px);
}
.ep-opt:disabled { opacity: 0.55; cursor: not-allowed; }
.epo-top { display: flex; align-items: center; gap: 5px; }
.epo-ic { font-size: 13px; }
.epo-top b { font-size: 12px; color: #fff; flex: 1; white-space: nowrap; }
.epo-sub { font-size: 10.5px; color: var(--mut); line-height: 1.38; }

.ep-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 2px;
}
.ep-run { display: flex; flex-direction: column; gap: 6px; }
.epr-row { display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: var(--cyan); }
.epr-pct { margin-left: auto; color: #fff; white-space: nowrap; }
.epr-track {
  height: 6px; border-radius: 3px; background: rgba(4, 18, 28, 0.9);
  border: 1px solid rgba(58, 224, 255, 0.32); overflow: hidden;
}
.epr-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--aqua), var(--cyan));
  box-shadow: 0 0 8px var(--cyan);
  transition: width 0.3s ease;
}
.ep-spin {
  width: 12px; height: 12px; border-radius: 50%;
  border: 2px solid rgba(58, 224, 255, 0.26); border-top-color: var(--cyan);
  animation: ep-rot 0.75s linear infinite; flex-shrink: 0;
}
@keyframes ep-rot { to { transform: rotate(360deg); } }

.ep-done {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  font-size: 11.5px; color: var(--green);
  padding-top: 3px; border-top: 1px dashed rgba(18, 69, 90, 0.65);
}
.ep-done b { color: #fff; }
.ep-done.mut { color: var(--mut); }

.btn.xs { padding: 2px 7px; font-size: 11px; flex-shrink: 0; }

.hitl-card {
  border-color: rgba(70, 224, 140, 0.55);
  background: linear-gradient(180deg, rgba(8, 40, 52, 0.88), rgba(4, 22, 32, 0.85));
  display: flex; flex-direction: column; gap: 7px;
}
.hitl-card.dismissed { opacity: 0.72; border-color: var(--line); }
.hl-h { display: flex; align-items: center; gap: 6px; }
.hl-t { font-size: 12.5px; color: #fff; flex: 1; }
.hl-sum { font-size: 11.5px; color: var(--mut); line-height: 1.5; }
.hl-tb .hl-after { color: var(--green); font-weight: 700; }
.hl-acts { display: flex; gap: 8px; flex-wrap: wrap; }
.hl-btns { display: flex; gap: 8px; flex-wrap: wrap; }

.card.red { border-color: rgba(255, 77, 94, 0.5); }
.card.amber { border-color: rgba(255, 180, 84, 0.5); }
.card.green { border-color: rgba(70, 224, 140, 0.5); }
.card.cyan { border-color: rgba(58, 224, 255, 0.4); }
.card.magenta { border-color: rgba(217, 123, 255, 0.45); }
.card-t { font-size: 12px; font-weight: 700; color: var(--sand); letter-spacing: 0.06em; margin-bottom: 6px; }
.card-r { display: flex; justify-content: space-between; gap: 12px; font-size: 12px; color: var(--mut); padding: 2.5px 0; border-bottom: 1px dashed rgba(18, 69, 90, 0.5); }
.card-r:last-child { border-bottom: none; }
.card-r b { color: var(--ink); font-family: var(--font-num); font-size: 13px; text-align: right; }
.tl-i { display: flex; gap: 10px; font-size: 12px; color: var(--mut); padding: 3px 0; align-items: baseline; }
.tl-tm { min-width: 44px; color: var(--cyan); font-size: 13px; }
.tl-i.red .tl-tm { color: var(--red); }
.tl-i.amber .tl-tm { color: var(--amber); }
.tl-i.green .tl-tm { color: var(--green); }
.tl-i.blue .tl-tm { color: var(--blue); }
.acts { display: flex; flex-wrap: wrap; gap: 6px; }
.chip {
  font-size: 11.5px; padding: 4px 10px; border-radius: 12px;
  color: var(--cyan); border: 1px solid rgba(58, 224, 255, 0.42);
  background: rgba(23, 195, 207, 0.11); cursor: pointer; transition: all 0.16s;
}
.chip:hover:not(:disabled) { background: rgba(23, 195, 207, 0.26); border-color: var(--cyan); color: #fff; }
.chip:disabled { opacity: 0.5; cursor: not-allowed; }
.chip.primary {
  color: #fff; font-weight: 600;
  border-color: var(--cyan);
  background: linear-gradient(90deg, rgba(23, 195, 207, 0.32), rgba(58, 224, 255, 0.2));
}
.chip.green { color: var(--green); border-color: rgba(70, 224, 140, 0.48); background: rgba(70, 224, 140, 0.1); }
.chip.green:hover:not(:disabled) { background: rgba(70, 224, 140, 0.24); color: #fff; }
.chip.amber { color: var(--amber); border-color: rgba(255, 180, 84, 0.48); background: rgba(255, 180, 84, 0.1); }
.chip.ghost { color: var(--mut); border-color: var(--line); background: rgba(5, 22, 34, 0.65); }
.tbl { overflow-x: auto; }
</style>
