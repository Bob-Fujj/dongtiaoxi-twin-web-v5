<template>
  <div class="sw" :class="{ collapsed: leftCollapsed }">
    <!-- 统一左栏：风险体检 + 断面过程线 / 河道纵剖面双模分析 -->
    <aside v-if="!leftCollapsed" class="panel sw-left">
      <WarningAuditPanel
        v-model="selectedNode"
        :use-base-series="true"
        @focus-node="onFocusNode"
      >
        <template #header-extra>
          <button type="button" class="btn ghost sm fold-btn" title="收起侧栏" @click="leftCollapsed = true">◀</button>
        </template>
        <template #footer>
          <button type="button" class="btn ghost sm" @click="wf.setStep(sim.isHistorical ? 'history' : 'meteo')">
            ← {{ sim.isHistorical ? "历史复盘" : "气象预报" }}
          </button>
          <button
            type="button"
            class="btn primary sm"
            style="flex:1;justify-content:center"
            :disabled="sim.isJobRunning"
            @click="wf.setStep('dispatch')"
          >
            {{ audit.overall === "safe" ? "进入调度推演确认 →" : "进入调度推演制定对策 →" }}
          </button>
        </template>
      </WarningAuditPanel>
    </aside>

    <!-- 统一右栏：全幅二维淹没演进底图 + 站点图表弹窗 -->
    <section class="sw-map">
      <button v-if="leftCollapsed" type="button" class="unfold-pill" @click="leftCollapsed = false">
        ▶ 风险体检与纵剖面
      </button>

      <MapCanvas
        ref="mapRef"
        context-mode="warning"
        :fold-legend="true"
        :real-inund="true"
        :inund-mode="sim.inundMode"
        @station="onStation"
      >
        <template #overlay>
          <div v-if="!sim.isRealResult && !sim.isJobRunning" class="sw-map-top" :class="{ shifted: leftCollapsed }">
            <button type="button" class="btn primary sm" @click="triggerBaselineCalc">
              启动{{ sim.selectedEngine === "mech" ? "机理" : "AI" }}模型计算
            </button>
          </div>
          <div class="sw-ihud">
            <InundationHud
              v-model="sim.inundMode"
              :stats="sim.result?.realMeta?.inundationStats ?? null"
              :hour="sim.hour"
              :task-id="sim.result?.realMeta?.taskId ?? ''"
              :engine="sim.result?.realMeta?.engine ?? 'local'"
              :fallback-area-km2="baseInund"
              :can-run-real="!sim.isRealResult && !sim.isJobRunning"
              @seek-peak="onSeekPeak"
              @trigger-calc="triggerBaselineCalc"
              @hydrated="onInundHydrated"
            />
          </div>
          <div class="sw-pb"><PlaybackBar /></div>
        </template>
      </MapCanvas>
    </section>

    <transition name="fade">
      <div v-if="sim.isJobRunning" class="sw-calc-overlay">
        <div class="calc-card panel">
          <div class="cc-head">
            <span class="cc-spin"></span>
            <div>
              <h4>正在运行{{ sim.job.engine === "mech" ? "机理耦合模型" : "AI 模型" }}计算洪水预警</h4>
              <p class="lab">{{ sim.scenario.name }}（{{ sim.scenario.hours }}h）</p>
            </div>
            <span class="tag num" :class="sim.job.engine === 'mech' ? 'green' : 'cyan'">
              {{ sim.job.elapsedSec }}s
            </span>
          </div>

          <div class="cc-prog-row">
            <div class="cc-track">
              <div class="cc-fill" :style="{ width: `${Math.max(5, sim.job.progress)}%` }"></div>
            </div>
            <b class="num cc-pct">{{ Math.round(sim.job.progress) }}%</b>
          </div>

          <div class="cc-foot">
            <span class="cc-stage">{{ sim.job.stage || "模型求解中…" }}</span>
            <button type="button" class="btn ghost sm" @click="cancelAndBackToInput">取消计算</button>
          </div>
        </div>
      </div>
    </transition>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import MapCanvas from "../components/MapCanvas.vue";
import PlaybackBar from "../components/PlaybackBar.vue";
import InundationHud from "../components/InundationHud.vue";
import WarningAuditPanel from "../components/WarningAuditPanel.vue";
import { KEY_SECTIONS } from "../lib/sim";
import { useSim } from "../stores/sim";
import { useWorkflow } from "../stores/workflow";
import { useApp } from "../stores/app";
import type { NodeKey, RealInundationStats, StationProps } from "../lib/types";

const sim = useSim();
const wf = useWorkflow();
const app = useApp();

const leftCollapsed = ref(false);
const selectedNode = ref<NodeKey>("PY");
const mapRef = ref<{ openStationNode: (n: NodeKey) => void } | null>(null);

const audit = computed(() => sim.baseSafetyAudit);
const baseInund = computed(() => sim.result?.baseMetrics.inundKm2 ?? 0);

function onFocusNode(node: NodeKey) {
  selectedNode.value = node;
  mapRef.value?.openStationNode(node);
}

function onStation(s: StationProps) {
  wf.setSpatialAnchor(s);
  const sec = KEY_SECTIONS.find((x) => s.name.includes(x.name.replace("站", "")));
  if (sec) selectedNode.value = sec.key;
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

async function triggerBaselineCalc() {
  const outcome = await sim.executeBaselineForWarning({ engine: sim.selectedEngine });
  if (outcome.mode === "remote" || outcome.mode === "precomputed") {
    app.toast("洪水预警计算成果已更新", "ok");
  }
}

function cancelAndBackToInput() {
  sim.cancelModelJob();
  wf.setStep(sim.isHistorical ? "history" : "meteo");
  app.toast("已取消计算", "warn");
}
</script>

<style scoped>
.sw {
  position: relative;
  display: grid;
  grid-template-columns: var(--ws-left-w, 388px) 1fr;
  gap: 10px;
  height: 100%;
  min-height: 0;
}
.sw.collapsed {
  grid-template-columns: 1fr;
}
.sw-left {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.fold-btn {
  margin-left: auto;
  padding: 2px 7px;
  font-size: 11px;
}
.sw-map {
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
.sw-map-top {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 12;
  display: flex;
  gap: 6px;
}
.sw-map-top.shifted {
  left: 170px;
}
.sw-ihud {
  position: absolute;
  left: 10px;
  bottom: 80px;
  z-index: 12;
}
.sw-pb {
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 26px;
  z-index: 12;
}

.sw-calc-overlay {
  position: absolute;
  inset: 0;
  z-index: 30;
  background: rgba(3, 14, 22, 0.74);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.calc-card {
  width: min(520px, 92%);
  padding: 16px 18px;
  border: 1px solid rgba(58, 224, 255, 0.5);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.cc-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.cc-head h4 {
  margin: 0 0 2px;
  font-size: 14px;
  color: #fff;
}
.cc-head .tag {
  margin-left: auto;
}
.cc-spin {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2.5px solid rgba(58, 224, 255, 0.25);
  border-top-color: var(--cyan);
  animation: sw-sp 0.8s linear infinite;
  flex-shrink: 0;
}
@keyframes sw-sp {
  to {
    transform: rotate(360deg);
  }
}
.cc-prog-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.cc-track {
  flex: 1;
  height: 7px;
  border-radius: 4px;
  background: rgba(5, 25, 38, 0.9);
  border: 1px solid rgba(58, 224, 255, 0.35);
  overflow: hidden;
}
.cc-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--aqua), var(--cyan));
  transition: width 0.35s ease;
}
.cc-pct {
  font-size: 14px;
  color: var(--cyan);
  min-width: 40px;
  text-align: right;
}
.cc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
  color: var(--mut);
}
.cc-stage {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
