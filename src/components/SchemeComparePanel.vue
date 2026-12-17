<template>
  <div class="scp">
    <!-- 模式一：调度推演多方案比选 -->
    <template v-if="mode === 'dispatch'">
      <div class="scp-head">
        <button type="button" class="btn ghost sm scp-back" @click="emit('back')">← 返回方案池</button>
        <b>多方案对比</b>
        <button type="button" class="btn ghost sm scp-clr" @click="emit('clear')">清空</button>
      </div>

      <!-- 已选方案色标切图条：点击任意方案即刻切换右侧底图展示该方案 -->
      <div class="scp-pills">
        <button
          v-for="e in entries"
          :key="e.id"
          type="button"
          class="scp-pill"
          :class="{ active: sim.schemeKey === e.id, winner: matrix.winnerId === e.id }"
          @click="emit('focus-scheme', e.id)"
        >
          <i class="dot-c" :style="{ background: e.color }"></i>
          <span class="pn">{{ e.name }}</span>
          <span v-if="matrix.winnerId === e.id" class="win-star" title="综合评分最优">★</span>
          <span
            v-if="entries.length > 2"
            class="px"
            title="移出对比"
            @click.stop="emit('remove', e.id)"
          >×</span>
        </button>
      </div>

      <div class="scp-scroll">
        <!-- 4 维综合雷达图 -->
        <div class="scp-radar">
          <HydroChart :option="radarOpt" :height="168" />
        </div>

        <!-- 分组核心指标逐项对比表 -->
        <div class="scp-tbl-wrap">
          <table class="scp-tb">
            <thead>
              <tr>
                <th>评估指标</th>
                <th v-for="e in entries" :key="e.id" class="val-col">
                  <span class="th-dot" :style="{ background: e.color }"></span>
                  <span class="th-nm">{{ shortName(e.name) }}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in matrix.rows" :key="row.key" :class="{ scoreRow: row.key === 'score' }">
                <td class="lbl-col">
                  <span>{{ row.label }}</span>
                  <small v-if="row.unit">{{ row.unit }}</small>
                </td>
                <td
                  v-for="v in row.values"
                  :key="v.id"
                  class="val-col num"
                  :class="{ best: v.isBest }"
                >
                  {{ v.text }}
                  <i v-if="v.isBest" class="b-mk">★</i>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- 推荐结论条 -->
        <div v-if="winnerEntry" class="scp-verdict">
          <span class="tag green">综合推荐</span>
          <div class="sv-tx">
            <b>{{ winnerEntry.name }}</b>
            <span class="num">
              评分 {{ matrix.evals[winnerEntry.id].overallScore }} · 瓶窑峰 {{ matrix.evals[winnerEntry.id].pyPeakM.toFixed(2) }}m · 出口峰 {{ matrix.evals[winnerEntry.id].outletPeakFlowM3s.toFixed(0) }} m³/s
            </span>
          </div>
        </div>
      </div>
    </template>

    <!-- 模式二：历史复盘精度检验与反演对比（复用同一评估框架） -->
    <template v-else>
      <div class="scp-scroll rev-mode">
        <!-- 1. 模拟精度总评 -->
        <div class="rev-card" v-if="accuracy">
          <div class="rc-h">
            <b>复盘模拟精度检验（{{ accuracy.stationName }}）</b>
            <span class="tag" :class="accuracy.gradeTone">{{ accuracy.grade }}</span>
          </div>

          <div class="acc-kpis">
            <div class="ak">
              <span class="lab">洪峰误差</span>
              <b class="num" :style="{ color: accuracy.absPeakErrorM <= 0.25 ? 'var(--green)' : 'var(--amber)' }">
                {{ accuracy.peakErrorM >= 0 ? `+${accuracy.peakErrorM.toFixed(2)}` : accuracy.peakErrorM.toFixed(2) }}<i>m</i>
              </b>
              <small>模拟 {{ accuracy.simPeakM.toFixed(2) }} / 实测 {{ accuracy.obsPeakM.toFixed(2) }}</small>
            </div>
            <div class="ak">
              <span class="lab">峰现时差</span>
              <b class="num" :style="{ color: Math.abs(accuracy.timingErrorH) <= 3 ? 'var(--cyan)' : 'var(--amber)' }">
                {{ accuracy.timingErrorH >= 0 ? `+${accuracy.timingErrorH}` : accuracy.timingErrorH }}<i>h</i>
              </b>
              <small>T+{{ accuracy.simPeakHour }}h vs T+{{ accuracy.obsPeakHour }}h</small>
            </div>
            <div class="ak">
              <span class="lab">确定性系数</span>
              <b class="num" :style="{ color: accuracy.nse >= 0.85 ? 'var(--green)' : 'var(--cyan)' }">
                {{ accuracy.nse.toFixed(2) }}
              </b>
              <small>NSE 拟合度</small>
            </div>
            <div class="ak">
              <span class="lab">均方根误差</span>
              <b class="num" style="color: var(--cyan)">{{ accuracy.rmseM.toFixed(2) }}<i>m</i></b>
              <small>RMSE</small>
            </div>
          </div>
        </div>

        <!-- 2. 复盘调度成效对比（复盘实况 vs 调度反演方案，完全复用对比表结构） -->
        <div class="rev-card" v-if="reviewEntries.length >= 2">
          <div class="rc-h">
            <b>复盘调度成效对照</b>
            <span class="lab">当年实况 vs 反演方案</span>
          </div>
          <div class="scp-radar">
            <HydroChart :option="reviewRadarOpt" :height="156" />
          </div>
          <table class="scp-tb">
            <thead>
              <tr>
                <th>评估指标</th>
                <th v-for="e in reviewEntries" :key="e.id" class="val-col">
                  <span class="th-dot" :style="{ background: e.color }"></span>
                  <span class="th-nm">{{ shortName(e.name) }}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in reviewMatrix.rows" :key="row.key" :class="{ scoreRow: row.key === 'score' }">
                <td class="lbl-col">
                  <span>{{ row.label }}</span>
                  <small v-if="row.unit">{{ row.unit }}</small>
                </td>
                <td
                  v-for="v in row.values"
                  :key="v.id"
                  class="val-col num"
                  :class="{ best: v.isBest }"
                >
                  {{ v.text }}
                  <i v-if="v.isBest" class="b-mk">★</i>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- 3. 历史调度要点精简卡 -->
        <div v-if="reviewSummary" class="rev-card">
          <div class="rc-h">
            <b>历史调度评价</b>
            <span v-if="reviewSummary.score" class="tag cyan num">{{ reviewSummary.score }} 分</span>
          </div>
          <div class="rs-rows">
            <div class="rs-r"><span>核心动作</span><b>{{ reviewSummary.keyActions }}</b></div>
            <div class="rs-r"><span>成效评判</span><b style="color:var(--cyan)">{{ reviewSummary.timingVerdict }}</b></div>
            <div class="rs-r"><span>优化启示</span><b style="color:var(--amber)">{{ reviewSummary.improvementAdvice }}</b></div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import HydroChart from "./HydroChart.vue";
import {
  buildCompareRadarOption,
  buildComparisonMatrix,
  evaluateHistoricalAccuracy,
} from "../lib/schemeMetrics";
import { useSim } from "../stores/sim";
import type { CompareSchemeEntry } from "../lib/types";

const props = withDefaults(
  defineProps<{
    mode?: "dispatch" | "review";
    entries?: CompareSchemeEntry[];
    /** 复盘精度模式入参 */
    obsPyPeakM?: number;
    peakAtRatio?: number;
    durationHours?: number;
    reviewSummary?: {
      keyActions: string;
      timingVerdict: string;
      score?: number;
      improvementAdvice: string;
    } | null;
  }>(),
  {
    mode: "dispatch",
    entries: () => [],
    obsPyPeakM: 7.12,
    peakAtRatio: 0.62,
    durationHours: 72,
    reviewSummary: null,
  },
);

const emit = defineEmits<{
  (e: "back"): void;
  (e: "clear"): void;
  (e: "remove", id: string): void;
  (e: "focus-scheme", id: string): void;
}>();

const sim = useSim();

function shortName(name: string): string {
  return name.length > 6 ? name.slice(0, 6) : name;
}

const matrix = computed(() => buildComparisonMatrix(props.entries));
const radarOpt = computed(() => buildCompareRadarOption(props.entries, matrix.value.evals));
const winnerEntry = computed(() => props.entries.find((e) => e.id === matrix.value.winnerId));

// 复盘精度模式
const accuracy = computed(() => {
  if (props.mode !== "review") return null;
  return evaluateHistoricalAccuracy({
    result: sim.result,
    obsPyPeakM: props.obsPyPeakM,
    peakAtRatio: props.peakAtRatio,
    durationHours: props.durationHours,
  });
});

const reviewEntries = computed<CompareSchemeEntry[]>(() => {
  if (props.mode !== "review") return [];
  if (props.entries.length >= 2) return props.entries;
  const rule = sim.getComparableResult("RULE");
  const opt = sim.getComparableResult("OPT");
  const list: CompareSchemeEntry[] = [
    { id: "RULE", name: "调令调度", shortTag: "规程", color: "#ffb454", isReal: rule.isReal, result: rule.result },
    { id: "OPT", name: "优化调度", shortTag: "寻优", color: "#3ae0ff", isReal: opt.isReal, result: opt.result },
  ];
  if (sim.schemeKey !== "RULE" && sim.schemeKey !== "OPT" && sim.result) {
    list.push({
      id: sim.schemeKey,
      name: sim.schemeName,
      shortTag: "自定义",
      color: "#46e08c",
      isReal: sim.isRealResult,
      result: sim.result,
    });
  }
  return list;
});

const reviewMatrix = computed(() => buildComparisonMatrix(reviewEntries.value));
const reviewRadarOpt = computed(() => buildCompareRadarOption(reviewEntries.value, reviewMatrix.value.evals));
</script>

<style scoped>
.scp {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.scp-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border-bottom: 1px solid rgba(23, 195, 207, 0.25);
  background: rgba(6, 30, 44, 0.72);
  font-size: 13px;
  color: #eaf6f9;
  flex-shrink: 0;
}
.scp-clr {
  margin-left: auto;
  padding: 2px 7px;
  font-size: 11px;
}
.scp-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding: 7px 9px;
  border-bottom: 1px solid rgba(18, 69, 90, 0.55);
  flex-shrink: 0;
}
.scp-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 7px;
  border-radius: 3px;
  border: 1px solid rgba(18, 69, 90, 0.85);
  background: rgba(5, 24, 36, 0.72);
  font-size: 11px;
  color: var(--ink);
  transition: all 0.15s;
}
.scp-pill:hover {
  border-color: var(--aqua);
}
.scp-pill.active {
  border-color: var(--cyan);
  background: rgba(23, 195, 207, 0.2);
}
.dot-c {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.win-star {
  color: var(--green);
  font-size: 11px;
}
.px {
  color: var(--mut2);
  margin-left: 2px;
  font-size: 13px;
  line-height: 1;
}
.px:hover {
  color: var(--red);
}

.scp-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.scp-radar {
  border: 1px solid rgba(18, 69, 90, 0.65);
  border-radius: 4px;
  background: rgba(4, 18, 28, 0.6);
  padding: 4px 4px 6px;
}
.scp-tbl-wrap {
  border: 1px solid rgba(18, 69, 90, 0.7);
  border-radius: 4px;
  overflow: hidden;
  background: rgba(4, 18, 28, 0.62);
}
.scp-tb {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
}
.scp-tb th {
  padding: 5px 6px;
  background: rgba(8, 34, 49, 0.85);
  border-bottom: 1px solid var(--line);
  color: var(--mut);
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}
.scp-tb td {
  padding: 5px 6px;
  border-bottom: 1px solid rgba(18, 69, 90, 0.35);
  color: var(--mut);
}
.scp-tb tr:last-child td {
  border-bottom: none;
}
.scp-tb tr.scoreRow td {
  background: rgba(23, 195, 207, 0.08);
  font-weight: 700;
}
.lbl-col {
  color: var(--ink) !important;
  white-space: nowrap;
}
.lbl-col small {
  color: var(--mut2);
  font-size: 9.5px;
  margin-left: 3px;
}
.val-col {
  text-align: right !important;
  white-space: nowrap;
}
.val-col.best {
  color: var(--green) !important;
  font-weight: 700;
}
.th-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  margin-right: 3px;
  vertical-align: middle;
}
.th-nm {
  vertical-align: middle;
}
.b-mk {
  font-style: normal;
  font-size: 9.5px;
  margin-left: 2px;
}

.scp-verdict {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 4px;
  border: 1px solid rgba(70, 224, 140, 0.4);
  background: rgba(70, 224, 140, 0.08);
}
.sv-tx {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.sv-tx b {
  font-size: 12px;
  color: #eaf6f9;
}
.sv-tx span {
  font-size: 11px;
  color: var(--cyan);
}

/* 复盘精度模式样式 */
.rev-card {
  border: 1px solid rgba(18, 69, 90, 0.78);
  border-radius: 4px;
  background: rgba(5, 24, 36, 0.65);
  padding: 8px 9px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.rc-h {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  color: #eaf6f9;
}
.acc-kpis {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.ak {
  padding: 6px 8px;
  border-radius: 3px;
  border: 1px solid rgba(18, 69, 90, 0.72);
  background: rgba(4, 18, 28, 0.7);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ak b {
  font-size: 18px;
  line-height: 1.15;
}
.ak i {
  font-style: normal;
  font-size: 10.5px;
  color: var(--mut2);
  margin-left: 2px;
}
.ak small {
  font-size: 10px;
  color: var(--mut);
}
.rs-rows {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.rs-r {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11.5px;
}
.rs-r span {
  font-size: 10px;
  color: var(--mut2);
}
.rs-r b {
  font-weight: 600;
  color: var(--ink);
  line-height: 1.4;
}
</style>
