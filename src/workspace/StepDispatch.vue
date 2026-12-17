<template>
  <div class="sd" :class="{ collapsed: leftCollapsed }">
    <!-- 顶部居中浮动无损计算进度弹窗 -->
    <transition name="pop-fade">
      <div v-if="sim.isJobRunning" class="calc-pop panel">
        <div class="cp-top">
          <span class="cp-spin"></span>
          <span class="tag" :class="sim.job.engine === 'mech' ? 'green' : 'cyan'">
            {{ sim.job.engine === "mech" ? "机理耦合模型" : "AI 模型" }}
          </span>
          <b class="cp-title">正在计算：{{ sim.job.schemeName || "调度方案" }}</b>
          <span class="cp-time num">{{ sim.job.elapsedSec }}s</span>
          <button type="button" class="btn ghost sm cp-cancel" @click="onCancelJob">取消</button>
        </div>
        <div class="cp-bar-row">
          <div class="cp-track">
            <div class="cp-fill" :style="{ width: `${Math.max(4, sim.job.progress)}%` }"></div>
          </div>
          <b class="num cp-pct">{{ Math.round(sim.job.progress) }}%</b>
        </div>
        <div class="cp-sub">
          <span class="cp-stage">{{ sim.job.stage || "模型求解中…" }}</span>
        </div>
      </div>

      <div v-else-if="sim.job.status === 'error'" class="calc-pop err panel">
        <div class="cp-top">
          <span class="tag amber">计算异常</span>
          <b class="cp-title">{{ sim.job.stage }}</b>
          <button type="button" class="btn ghost sm" style="margin-left:auto" @click="sim.cancelModelJob()">关闭</button>
        </div>
      </div>
    </transition>

    <!-- 统一左栏：三类调度方案池 ↔ 多方案综合对比面板（可折叠） -->
    <aside v-if="!leftCollapsed" class="panel sd-left">
      <DispatchSchemePanel>
        <template #header-extra>
          <button type="button" class="btn ghost sm fold-btn" title="收起侧栏" @click="leftCollapsed = true">◀</button>
        </template>
        <template #footer>
          <button type="button" class="btn ghost sm" @click="wf.setStep('warning')">← 洪水预警</button>
          <button
            type="button"
            class="btn primary sm"
            style="flex:1;justify-content:center"
            :disabled="sim.isJobRunning"
            @click="wf.setStep('order')"
          >
            采纳方案 · 生成调令 →
          </button>
        </template>
      </DispatchSchemePanel>
    </aside>

    <!-- 统一右栏：全幅二维淹没底图 + 单列可滑动重点站点 + 多方案对比站点弹窗 -->
    <section class="sd-right">
      <button v-if="leftCollapsed" type="button" class="unfold-pill" @click="leftCollapsed = false">
        ▶ 调度方案池
      </button>

      <MapCanvas
        ref="mapRef"
        context-mode="dispatch"
        :real-inund="true"
        :inund-mode="sim.inundMode"
        :legend="false"
        :show-view-btns="false"
        :show-basemap-btns="false"
        :custom-station-popup="true"
        :compare-entries="activeCompareEntries"
        @station="onMapStationClick"
        @popup-close="activeNode = null"
      >
        <template #overlay>
          <!-- 右上单列可滑动重点站点 -->
          <WatchStationsFloat :active-node="activeNode" @select="focusWatchNode" />

          <!-- 左下淹没演进 HUD -->
          <div class="ihud-float">
            <InundationHud
              v-model="sim.inundMode"
              :stats="sim.result?.realMeta?.inundationStats ?? null"
              :hour="sim.hour"
              :task-id="sim.result?.realMeta?.taskId ?? ''"
              :engine="sim.result?.realMeta?.engine ?? 'local'"
              :fallback-area-km2="sim.result?.metrics.inundKm2 ?? 0"
              :can-run-real="false"
              @seek-peak="onSeekPeak"
              @hydrated="onInundHydrated"
            />
          </div>

          <!-- 底部时间轴 -->
          <div class="pb-float"><PlaybackBar /></div>
        </template>
      </MapCanvas>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onMounted, ref, watch } from "vue";
import MapCanvas from "../components/MapCanvas.vue";
import PlaybackBar from "../components/PlaybackBar.vue";
import InundationHud from "../components/InundationHud.vue";
import DispatchSchemePanel from "../components/DispatchSchemePanel.vue";
import WatchStationsFloat from "../components/WatchStationsFloat.vue";
import { useSim } from "../stores/sim";
import { useWorkflow } from "../stores/workflow";
import { useApp } from "../stores/app";
import type { NodeKey, RealInundationStats, StationProps } from "../lib/types";

const sim = useSim();
const wf = useWorkflow();
const app = useApp();

const leftCollapsed = ref(false);
const activeNode = ref<NodeKey | null>(null);
const mapRef = ref<{
  openStationNode: (n: NodeKey, opts?: { fly?: boolean; zoom?: number; metric?: "level" | "flow" }) => void;
} | null>(null);

const activeCompareEntries = computed(() => {
  void sim.resultsTick;
  return sim.compareViewActive && sim.compareSchemeIds.length >= 2 ? sim.getCompareEntries() : [];
});

let lastHandledPopupTs = 0;

function focusWatchNode(node: NodeKey, metric?: "level" | "flow") {
  activeNode.value = node;
  sim.selectedSection = node;
  mapRef.value?.openStationNode(node, { fly: true, metric });
}

function consumePendingPopupReq() {
  const req = wf.stationPopupReq;
  if (!req || req.ts === lastHandledPopupTs) return;
  lastHandledPopupTs = req.ts;
  nextTick(() => {
    if (mapRef.value) focusWatchNode(req.node, req.metric);
    else setTimeout(() => focusWatchNode(req.node, req.metric), 180);
  });
}

watch(() => wf.stationPopupReq, consumePendingPopupReq);
onMounted(consumePendingPopupReq);
onActivated(consumePendingPopupReq);

function onMapStationClick(s: StationProps) {
  wf.setSpatialAnchor(s);
}

function onCancelJob() {
  sim.cancelModelJob();
  app.toast("已取消本次计算", "warn");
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
</script>

<style scoped>
.sd {
  position: relative;
  display: grid;
  grid-template-columns: var(--ws-left-w, 388px) 1fr;
  gap: 10px;
  height: 100%;
  min-height: 0;
}
.sd.collapsed {
  grid-template-columns: 1fr;
}
.sd-left {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.fold-btn {
  padding: 2px 7px;
  font-size: 11px;
}
.sd-right {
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

.calc-pop {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 45;
  width: min(540px, 92%);
  padding: 10px 14px;
  background: rgba(4, 20, 32, 0.96);
  border: 1px solid rgba(58, 224, 255, 0.65);
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.68);
  display: flex;
  flex-direction: column;
  gap: 7px;
  backdrop-filter: blur(8px);
}
.calc-pop.err {
  border-color: rgba(255, 180, 84, 0.65);
}
.cp-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cp-spin {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 2px solid rgba(58, 224, 255, 0.25);
  border-top-color: var(--cyan);
  animation: sd-spin 0.75s linear infinite;
  flex-shrink: 0;
}
.cp-title {
  font-size: 13px;
  color: #fff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cp-time {
  margin-left: auto;
  font-size: 12.5px;
  color: var(--cyan);
  flex-shrink: 0;
}
.cp-cancel {
  border-color: rgba(255, 180, 84, 0.5);
  color: var(--amber);
  padding: 2px 8px;
}
.cp-bar-row {
  display: flex;
  align-items: center;
  gap: 9px;
}
.cp-track {
  flex: 1;
  height: 7px;
  border-radius: 4px;
  background: rgba(5, 25, 38, 0.9);
  border: 1px solid rgba(58, 224, 255, 0.35);
  overflow: hidden;
}
.cp-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--aqua), var(--cyan));
  transition: width 0.32s ease;
}
.cp-pct {
  font-size: 13.5px;
  color: var(--cyan);
  min-width: 38px;
  text-align: right;
}
.cp-sub {
  font-size: 11px;
  color: var(--mut);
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
.pop-fade-enter-active,
.pop-fade-leave-active {
  transition: opacity 0.22s ease, transform 0.22s ease;
}
.pop-fade-enter-from,
.pop-fade-leave-to {
  opacity: 0;
  transform: translate(-50%, -10px);
}
@keyframes sd-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
