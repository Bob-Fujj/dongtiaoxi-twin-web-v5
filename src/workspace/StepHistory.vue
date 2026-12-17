<template>
  <div class="sh" :class="{ collapsed: leftCollapsed }">
    <!-- 顶部居中浮动计算进度弹窗 -->
    <transition name="pop-fade">
      <div v-if="sim.isJobRunning" class="calc-pop panel">
        <div class="cp-top">
          <span class="cp-spin"></span>
          <span class="tag" :class="sim.job.engine === 'mech' ? 'green' : 'cyan'">
            {{ sim.job.engine === "mech" ? "机理耦合模型" : "AI 模型" }}
          </span>
          <b class="cp-title">正在计算：{{ sim.job.schemeName || selectedEvent?.name || "历史复盘" }}</b>
          <span class="cp-time num">{{ sim.job.elapsedSec }}s</span>
          <button type="button" class="btn ghost sm cp-cancel" @click="sim.cancelModelJob()">取消</button>
        </div>
        <div class="cp-bar-row">
          <div class="cp-track">
            <div class="cp-fill" :style="{ width: `${Math.max(4, sim.job.progress)}%` }"></div>
          </div>
          <b class="num cp-pct">{{ Math.round(sim.job.progress) }}%</b>
        </div>
      </div>
    </transition>

    <!-- 统一左栏（388px 可折叠）：极简场次下拉 + 双模式（洪水演进 / 调度推演） -->
    <aside v-if="!leftCollapsed" class="panel sh-left">
      <div class="panel-h sh-lh">
        <span class="bar"></span>
        <h3>历史洪水复盘</h3>
        <button type="button" class="btn ghost sm fold-btn" title="收起侧栏全屏看图" @click="leftCollapsed = true">◀</button>
      </div>

      <!-- 极简历史场次下拉切换区（无降雨量表、概况默认折叠） -->
      <div class="ev-picker">
        <select
          class="ev-select"
          :value="selectedEvent?.eventId"
          title="切换历史典型洪水场次"
          @change="onEventSelect"
        >
          <option v-for="ev in events" :key="ev.eventId" :value="ev.eventId">
            {{ ev.name }}
          </option>
        </select>

        <div v-if="selectedEvent" class="ev-meta-row">
          <span class="ev-meta num">
            {{ selectedEvent.durationHours }}h · 面均 {{ selectedEvent.totals.basinMean.toFixed(0) }}mm · 瓶窑实测 <b>{{ obsPyPeak.toFixed(2) }}m</b>
          </span>
          <button type="button" class="ev-info-btn" @click="infoOpen = !infoOpen">
            {{ infoOpen ? "收起 ▴" : "概况 ▾" }}
          </button>
        </div>

        <div v-if="infoOpen && selectedEvent" class="ev-info-box">
          <p class="ei-sum">{{ selectedEvent.summary }}</p>
          <div v-if="selectedEvent.dispatchReview?.keyActions" class="ei-act">
            <span>当年调度：</span><b>{{ selectedEvent.dispatchReview.keyActions }}</b>
          </div>
        </div>
      </div>

      <!-- 清晰双模式切换：洪水演进（含精度条与双图） | 调度推演（含一键多方案对比） -->
      <div class="sh-tabs">
        <button
          type="button"
          class="sh-tab"
          :class="{ on: reviewTab === 'evolution' }"
          @click="reviewTab = 'evolution'"
        >
          洪水演进
        </button>
        <button
          type="button"
          class="sh-tab"
          :class="{ on: reviewTab === 'dispatch' }"
          @click="reviewTab = 'dispatch'"
        >
          调度推演
        </button>
      </div>

      <!-- 模式一：洪水演进（单行复盘精度条 + 压缩节点 + 断面过程线/河道纵剖面双图同屏） -->
      <div v-if="reviewTab === 'evolution'" class="sh-tab-body">
        <div v-if="accuracy" class="acc-strip">
          <span class="tag acc-grade" :class="accuracy.gradeTone" :title="`瓶窑站复盘精度评级：${accuracy.grade}`">
            {{ accuracy.grade }}
          </span>
          <div class="as-item" :title="`瓶窑模拟峰 ${accuracy.simPeakM.toFixed(2)}m / 实测峰 ${accuracy.obsPeakM.toFixed(2)}m`">
            <span>洪峰误差</span>
            <b class="num" :style="{ color: accuracy.absPeakErrorM <= 0.25 ? 'var(--green)' : 'var(--amber)' }">
              {{ accuracy.peakErrorM >= 0 ? `+${accuracy.peakErrorM.toFixed(2)}` : accuracy.peakErrorM.toFixed(2) }}m
            </b>
          </div>
          <div class="as-item" :title="`模拟峰现 T+${accuracy.simPeakHour}h / 实测峰现 T+${accuracy.obsPeakHour}h`">
            <span>峰现时差</span>
            <b class="num" :style="{ color: Math.abs(accuracy.timingErrorH) <= 3 ? 'var(--cyan)' : 'var(--amber)' }">
              {{ accuracy.timingErrorH >= 0 ? `+${accuracy.timingErrorH}` : accuracy.timingErrorH }}h
            </b>
          </div>
          <div class="as-item" :title="`均方根误差 RMSE ${accuracy.rmseM.toFixed(2)}m`">
            <span>NSE</span>
            <b class="num" :style="{ color: accuracy.nse >= 0.85 ? 'var(--green)' : 'var(--cyan)' }">
              {{ accuracy.nse.toFixed(2) }}
            </b>
          </div>
        </div>

        <div class="sh-evo-main">
          <WarningAuditPanel
            v-model="selectedNode"
            compact
            hide-header
            hide-kpis
            :use-base-series="false"
            :observed-py-peak="obsPyPeak"
            @focus-node="focusMapNode"
          />
        </div>
      </div>

      <!-- 模式二：调度推演（复用三类方案池 + 一键横向对比当年实况与优化方案） -->
      <div v-else class="sh-tab-body">
        <DispatchSchemePanel hide-header>
          <template #top-extra>
            <div class="rev-bench-bar">
              <span class="rbb-tx">当年实测 <b class="num">{{ obsPyPeak.toFixed(2) }}m</b></span>
              <button type="button" class="btn sm rbb-btn" @click="openQuickReviewCompare">
                对比实况与优化
              </button>
            </div>
          </template>
        </DispatchSchemePanel>
      </div>
    </aside>

    <!-- 统一右栏：全幅二维洪水演进 & 调度推演底图 -->
    <section class="sh-map">
      <button v-if="leftCollapsed" type="button" class="unfold-pill" @click="leftCollapsed = false">
        ▶ {{ selectedEvent?.year }} 历史复盘
      </button>

      <MapCanvas
        ref="mapRef"
        context-mode="history"
        :real-inund="true"
        :inund-mode="sim.inundMode"
        :legend="false"
        :show-view-btns="false"
        :show-basemap-btns="false"
        :custom-station-popup="true"
        :compare-entries="activeCompareEntries"
        @station="onStation"
        @popup-close="activeNode = null"
      >
        <template #overlay>
          <!-- 右上单列可滑动重点站点 -->
          <WatchStationsFloat :active-node="activeNode" @select="focusMapNode" />

          <!-- 左下二维淹没演进 HUD -->
          <div class="ihud-float">
            <InundationHud
              v-model="sim.inundMode"
              :stats="sim.result?.realMeta?.inundationStats ?? null"
              :hour="sim.hour"
              :task-id="sim.result?.realMeta?.taskId ?? ''"
              :engine="sim.result?.realMeta?.engine ?? 'local'"
              :fallback-area-km2="sim.result?.metrics.inundKm2 ?? 0"
              :can-run-real="!sim.isRealResult && !sim.isJobRunning"
              @seek-peak="onSeekPeak"
              @trigger-calc="recalcCurrentHistory"
              @hydrated="onInundHydrated"
            />
          </div>

          <!-- 底部时间轴播放条 -->
          <div class="pb-float"><PlaybackBar /></div>
        </template>
      </MapCanvas>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onActivated, onMounted, ref } from "vue";
import MapCanvas from "../components/MapCanvas.vue";
import PlaybackBar from "../components/PlaybackBar.vue";
import InundationHud from "../components/InundationHud.vue";
import WarningAuditPanel from "../components/WarningAuditPanel.vue";
import DispatchSchemePanel from "../components/DispatchSchemePanel.vue";
import WatchStationsFloat from "../components/WatchStationsFloat.vue";
import { useDataV4 } from "../stores/dataV4";
import { useWorkflow } from "../stores/workflow";
import { useSim } from "../stores/sim";
import { useApp } from "../stores/app";
import { HISTORICAL_SCENARIOS } from "../lib/scenarios";
import { evaluateHistoricalAccuracy } from "../lib/schemeMetrics";
import { normalizeSchemeKey } from "../lib/dispatchSchemes";
import type { HistoricalEventSummary } from "../schemas/v4";
import type { NodeKey, RealInundationStats, StationProps } from "../lib/types";

const dataV4 = useDataV4();
const wf = useWorkflow();
const sim = useSim();
const app = useApp();

const leftCollapsed = ref(false);
const infoOpen = ref(false);
const reviewTab = ref<"evolution" | "dispatch">("evolution");
const selectedNode = ref<NodeKey>("PY");
const activeNode = ref<NodeKey | null>(null);
const mapRef = ref<{
  openStationNode: (n: NodeKey, opts?: { fly?: boolean; zoom?: number }) => void;
} | null>(null);

const FALLBACK_EVENTS: HistoricalEventSummary[] = HISTORICAL_SCENARIOS.map((h) => ({
  schemaVersion: "4.0.0",
  eventId: h.id,
  name: h.name,
  year: Number(h.year) || 2021,
  rainKind: h.rainKind === "meiyu" ? "meiyu" : "typhoon",
  dataSource: "historical-reconstructed",
  pendingRealArchiveNote: "",
  startTime: `${h.startTime ?? "2021-07-24 08:00"}:00`,
  durationHours: h.hours,
  peakAtRatio: h.peakAt,
  doublePeak: Boolean(h.double),
  totals: {
    ...h.totals,
    basinMean: (h.totals.QS + h.totals.STZ + h.totals.SL + h.totals.PL) / 4,
  },
  observedPeaks: h.target
    ? { PY: { stationId: "PY", name: "瓶窑站", peakLevelM: h.target, peakTime: h.year } }
    : ({} as HistoricalEventSummary["observedPeaks"]),
  summary: h.desc,
  highlights: h.facts,
  dispatchReview: {
    keyActions: "上游水库拦蓄错峰 + 滞洪区分洪联调",
    timingVerdict: "历史典型调度归档",
    score: 88,
    improvementAdvice: "结合预报提前预泄腾库可进一步压低洪峰",
  },
  typhoonTrack: null,
}));

const events = computed<HistoricalEventSummary[]>(() =>
  dataV4.historicalCatalog?.items?.length ? dataV4.historicalCatalog.items : FALLBACK_EVENTS,
);

const selectedEvent = computed<HistoricalEventSummary | undefined>(
  () =>
    events.value.find((e) => e.eventId === wf.selectedHistoryId) ??
    events.value.find((e) => e.eventId === sim.scenarioId) ??
    events.value[0],
);

const obsPyPeak = computed(() => selectedEvent.value?.observedPeaks?.PY?.peakLevelM ?? 7.12);

const accuracy = computed(() => {
  void sim.resultsTick;
  return evaluateHistoricalAccuracy({
    result: sim.result,
    obsPyPeakM: obsPyPeak.value,
    peakAtRatio: selectedEvent.value?.peakAtRatio ?? 0.62,
    durationHours: selectedEvent.value?.durationHours ?? 72,
  });
});

const activeCompareEntries = computed(() => {
  void sim.resultsTick;
  return reviewTab.value === "dispatch" && sim.compareViewActive && sim.compareSchemeIds.length >= 2
    ? sim.getCompareEntries()
    : [];
});

async function loadHistoryEvent(eventId: string, silent = false) {
  wf.selectHistory(eventId);
  await dataV4.openHistoricalReview(eventId);
  await sim.refreshPrecomputedManifest();

  const preferEng = sim.isPrecomputedReady(eventId, sim.selectedEngine)
    ? sim.selectedEngine
    : sim.isPrecomputedReady(eventId, "ai")
      ? "ai"
      : sim.selectedEngine;

  if (sim.scenarioId !== eventId || !sim.isRealResult) {
    sim.selectedEngine = preferEng;
    sim.model = preferEng === "ai" ? "ai" : "physical";
    sim.setScenario(eventId);
    if (sim.isPrecomputedReady(eventId, preferEng)) {
      await sim.executeBaselineForWarning({ engine: preferEng });
    }
  }
  if (!silent) {
    const ev = events.value.find((e) => e.eventId === eventId);
    if (ev) app.toast(`已切换历史复盘「${ev.name}」`, "ok");
  }
}

async function onEventSelect(e: Event) {
  const nextId = (e.target as HTMLSelectElement).value;
  if (!nextId) return;
  infoOpen.value = false;
  sim.setCompareViewActive(false);
  await loadHistoryEvent(nextId);
}

function openQuickReviewCompare() {
  const ids: string[] = ["RULE", "OPT"];
  const curNorm = normalizeSchemeKey(sim.schemeKey);
  if (curNorm && curNorm !== "RULE" && curNorm !== "OPT") {
    ids.push(curNorm);
  }
  sim.compareSchemeIds = ids;
  sim.setCompareViewActive(true);
}

async function recalcCurrentHistory() {
  const ev = selectedEvent.value;
  if (!ev) return;
  await sim.executeBaselineForWarning({ engine: sim.selectedEngine });
}

function focusMapNode(node: NodeKey) {
  selectedNode.value = node;
  activeNode.value = node;
  sim.selectedSection = node;
  mapRef.value?.openStationNode(node, { fly: true });
}

function onStation(s: StationProps) {
  wf.setSpatialAnchor(s);
}

function onSeekPeak(h: number) {
  sim.pause();
  sim.seek(h);
}

function onInundHydrated(manifest: RealInundationStats) {
  if (!sim.result?.realMeta) return;
  sim.result.realMeta = { ...sim.result.realMeta, inundationStats: manifest };
  if (manifest.deductedChannel) {
    const area = +(manifest.peakAreaKm2 ?? manifest.estAreaKm2 ?? 0).toFixed(2);
    sim.result.metrics.inundKm2 = area;
    if (sim.isBaselineOnly) {
      sim.result.baseMetrics.inundKm2 = area;
      sim.result.metrics.baseInundKm2 = area;
    }
  }
}

async function ensureReady() {
  const targetId = sim.isHistorical ? sim.scenarioId : wf.selectedHistoryId || "HIS-2026";
  await loadHistoryEvent(targetId, true);
}

onMounted(ensureReady);
onActivated(ensureReady);
</script>

<style scoped>
.sh {
  position: relative;
  display: grid;
  grid-template-columns: var(--ws-left-w, 388px) 1fr;
  gap: 10px;
  height: 100%;
  min-height: 0;
}
.sh.collapsed {
  grid-template-columns: 1fr;
}
.sh-left {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.sh-lh {
  gap: 7px;
}
.fold-btn {
  margin-left: auto;
  padding: 2px 7px;
  font-size: 11px;
}

/* 极简历史场次下拉区 */
.ev-picker {
  padding: 7px 9px;
  border-bottom: 1px solid rgba(23, 195, 207, 0.24);
  background: rgba(5, 24, 36, 0.72);
  display: flex;
  flex-direction: column;
  gap: 5px;
  flex-shrink: 0;
}
.ev-select {
  width: 100%;
  font-size: 12.5px;
  font-weight: 700;
  color: #eaf6f9;
  padding: 5px 8px;
  background: rgba(4, 18, 28, 0.92);
  border: 1px solid rgba(217, 123, 255, 0.45);
  border-radius: 3px;
  cursor: pointer;
}
.ev-select:hover,
.ev-select:focus {
  border-color: var(--cyan);
}
.ev-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.ev-meta {
  font-size: 11px;
  color: var(--mut);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ev-meta b {
  color: var(--amber);
}
.ev-info-btn {
  font-size: 10.5px;
  color: var(--cyan);
  padding: 1px 5px;
  border-radius: 2px;
  flex-shrink: 0;
}
.ev-info-btn:hover {
  background: rgba(58, 224, 255, 0.14);
}
.ev-info-box {
  padding: 6px 8px;
  border-radius: 3px;
  background: rgba(3, 15, 24, 0.78);
  border: 1px dashed rgba(18, 69, 90, 0.75);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ei-sum {
  margin: 0;
  font-size: 11px;
  color: var(--mut);
  line-height: 1.45;
}
.ei-act {
  font-size: 10.5px;
  color: var(--mut2);
}
.ei-act b {
  color: var(--cyan);
  font-weight: 600;
}

/* 双模式切换 Tab */
.sh-tabs {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  border-bottom: 1px solid var(--line);
  background: rgba(4, 18, 28, 0.85);
  flex-shrink: 0;
}
.sh-tab {
  padding: 7px 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--mut);
  border-bottom: 2px solid transparent;
  transition: all 0.16s;
}
.sh-tab:hover {
  color: var(--cyan);
}
.sh-tab.on {
  color: var(--cyan);
  border-bottom-color: var(--cyan);
  background: rgba(23, 195, 207, 0.12);
}

.sh-tab-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* 单行紧凑复盘精度条 */
.acc-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-bottom: 1px solid rgba(18, 69, 90, 0.65);
  background: rgba(6, 28, 42, 0.74);
  flex-shrink: 0;
}
.acc-grade {
  font-size: 10.5px;
  padding: 1px 6px;
}
.as-item {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0;
  cursor: help;
}
.as-item span {
  font-size: 9.5px;
  color: var(--mut2);
  line-height: 1.15;
}
.as-item b {
  font-size: 13px;
  line-height: 1.2;
  white-space: nowrap;
}
.sh-evo-main {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* 调度推演模式顶部：复盘反演对照快捷条 */
.rev-bench-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 9px;
  border-bottom: 1px solid rgba(18, 69, 90, 0.58);
  background: rgba(6, 26, 40, 0.68);
  flex-shrink: 0;
}
.rbb-tx {
  font-size: 11px;
  color: var(--mut);
}
.rbb-tx b {
  color: var(--amber);
  font-size: 12.5px;
  margin-left: 3px;
}
.rbb-btn {
  padding: 2px 8px;
  font-size: 11px;
  border-color: rgba(58, 224, 255, 0.45);
}

.sh-map {
  position: relative;
  min-width: 0;
  min-height: 0;
  border: 1px solid var(--line);
  border-radius: 4px;
  overflow: hidden;
}
.unfold-pill {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 15;
  padding: 5px 10px;
  border-radius: 4px;
  background: rgba(4, 18, 28, 0.94);
  border: 1px solid rgba(58, 224, 255, 0.45);
  color: var(--cyan);
  font-size: 12px;
  font-weight: 600;
}
.unfold-pill:hover {
  background: rgba(23, 195, 207, 0.2);
}
.ihud-float {
  position: absolute;
  left: 10px;
  bottom: 80px;
  z-index: 12;
}
.pb-float {
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 26px;
  z-index: 12;
}

.calc-pop {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 45;
  width: min(520px, 90%);
  padding: 10px 14px;
  background: rgba(4, 20, 32, 0.96);
  border: 1px solid rgba(58, 224, 255, 0.65);
  display: flex;
  flex-direction: column;
  gap: 7px;
  backdrop-filter: blur(8px);
}
.cp-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cp-spin {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid rgba(58, 224, 255, 0.25);
  border-top-color: var(--cyan);
  animation: sh-spin 0.75s linear infinite;
}
.cp-title {
  font-size: 12.5px;
  color: #fff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cp-time {
  margin-left: auto;
  color: var(--cyan);
  font-size: 12px;
}
.cp-cancel {
  color: var(--amber);
  border-color: rgba(255, 180, 84, 0.5);
  padding: 2px 8px;
}
.cp-bar-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cp-track {
  flex: 1;
  height: 6px;
  border-radius: 3px;
  background: rgba(5, 25, 38, 0.9);
  border: 1px solid rgba(58, 224, 255, 0.35);
  overflow: hidden;
}
.cp-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--aqua), var(--cyan));
  transition: width 0.3s ease;
}
.cp-pct {
  color: var(--cyan);
  font-size: 13px;
  min-width: 36px;
  text-align: right;
}
@keyframes sh-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
