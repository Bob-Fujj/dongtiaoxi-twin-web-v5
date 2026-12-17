<template>
  <div class="sm-page" :class="{ collapsed: leftCollapsed }">
    <!-- 统一左栏：降雨预报情景 + 分区面雨量过程 + 模型计算启动 -->
    <aside v-if="!leftCollapsed" class="panel sm-left">
      <div class="panel-h sm-lh">
        <span class="bar"></span>
        <h3>降雨预报情景</h3>
        <button
          type="button"
          class="btn sm sm-cust-btn"
          :class="{ primary: customOpen }"
          @click="customOpen = !customOpen"
        >
          {{ customOpen ? "返回列表" : "+ 自定义" }}
        </button>
        <button type="button" class="btn ghost sm fold-btn" title="收起侧栏" @click="leftCollapsed = true">◀</button>
      </div>

      <div v-if="customOpen" class="sm-form">
        <label class="sf-row">
          <span>情景名称</span>
          <input v-model="form.name" type="text" placeholder="如：临安山区强暴雨 180mm" />
        </label>
        <div class="sf-grid">
          <div class="sf-col">
            <label>预报历时 (h)</label>
            <div class="seg sf-seg">
              <button type="button" :class="{ on: form.hours === 24 }" @click="form.hours = 24">24h</button>
              <button type="button" :class="{ on: form.hours === 48 }" @click="form.hours = 48">48h</button>
              <button type="button" :class="{ on: form.hours === 72 }" @click="form.hours = 72">72h</button>
            </div>
          </div>
          <div class="sf-col">
            <label>雨型峰形</label>
            <div class="seg sf-seg">
              <button type="button" :class="{ on: !form.double }" @click="form.double = false">单峰</button>
              <button type="button" :class="{ on: form.double }" @click="form.double = true">双峰</button>
            </div>
          </div>
          <div class="sf-col">
            <label>山区雨量 (mm)</label>
            <input v-model.number="form.mountainMm" type="number" min="5" max="600" class="num-in" />
          </div>
          <div class="sf-col">
            <label>平原雨量 (mm)</label>
            <input v-model.number="form.plainMm" type="number" min="5" max="600" class="num-in" />
          </div>
        </div>
        <button type="button" class="btn primary sm" style="width:100%;justify-content:center" @click="submitCustomAndRun">
          创建情景并启动计算 →
        </button>
      </div>

      <div v-else class="sc-list">
        <button
          v-for="sc in sim.forecastScenarios"
          :key="sc.id"
          type="button"
          class="sc-card"
          :class="{ active: sim.scenario.id === sc.id }"
          :title="sc.name"
          @click="selectScenario(sc.id)"
        >
          <span class="tag sc-tag" :class="scKindTag(sc)">{{ scKindName(sc) }}</span>
          <b class="sc-nm">{{ sc.name }}</b>
          <span class="sc-meta num">
            {{ sc.hours }}h · <b>{{ meanRain(sc) < 10 ? meanRain(sc).toFixed(1) : meanRain(sc).toFixed(0) }}mm</b>
          </span>
        </button>
      </div>

      <!-- 分区面雨量过程与起调水位（占主要纵向空间，图柱舒展可读） -->
      <div class="sm-qpf">
        <div class="sq-h">
          <span>分区面雨量过程</span>
          <span class="num sq-tot">{{ sim.scenario.hours }}h 过程</span>
        </div>
        <div class="qpf-wrap"><QpfModule /></div>
        <div class="rsv-init">
          <div class="ri-item"><span>青山</span><b>{{ initLv("QS") }}m</b></div>
          <div class="ri-item"><span>四岭</span><b>{{ initLv("SL") }}m</b></div>
          <div class="ri-item"><span>水涛庄</span><b>{{ initLv("STZ") }}m</b></div>
          <div class="ri-item"><span>对河口</span><b>{{ initLv("DHK") }}m</b></div>
        </div>
      </div>

      <div class="sm-runner-foot">
        <ModelRunnerBar
          :model-value="sim.selectedEngine"
          context="meteo"
          :scenario-id="sim.scenario.id"
          :scenario-hours="sim.scenario.hours"
          :primary-label="primaryBtnText"
          compact
          @update:model-value="sim.setEngineChoice($event)"
          @run="launchModelToWarning"
          @cancel="sim.cancelModelJob()"
        />
      </div>
    </aside>

    <!-- 统一右栏：全高气象降雨云图 & 台风路径底图 -->
    <section class="sm-map">
      <button v-if="leftCollapsed" type="button" class="unfold-pill" @click="leftCollapsed = false">
        ▶ 降雨预报情景
      </button>
      <MetMapModule />
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import MetMapModule from "../modules/MetMapModule.vue";
import QpfModule from "../modules/QpfModule.vue";
import ModelRunnerBar from "../components/ModelRunnerBar.vue";
import { useSim } from "../stores/sim";
import { useWorkflow } from "../stores/workflow";
import { useApp } from "../stores/app";
import { useDataV4 } from "../stores/dataV4";
import { createCustomScenario } from "../lib/scenarios";
import { RSV_FL } from "../lib/sim";
import type { RealEngineChoice, Scenario } from "../lib/types";

const sim = useSim();
const wf = useWorkflow();
const app = useApp();
const dataV4 = useDataV4();

const leftCollapsed = ref(false);
const customOpen = ref(false);
const form = reactive({
  name: "临安山区强暴雨 180mm",
  hours: 24 as 24 | 48 | 72,
  mountainMm: 180,
  plainMm: 110,
  double: false,
});

const isCurrentPreReady = computed(() =>
  sim.isPrecomputedReady(sim.scenario.id, sim.selectedEngine),
);

const primaryBtnText = computed(() =>
  isCurrentPreReady.value ? "进入洪水预警 →" : "启动计算并进入预警 →",
);

function initLv(k: "QS" | "SL" | "STZ" | "DHK"): string {
  const v = dataV4.realtime?.reservoirs[k]?.waterLevelM ?? RSV_FL[k];
  return v.toFixed(2);
}

function meanRain(sc: Scenario) {
  const v = Object.values(sc.totals) as number[];
  return v.reduce((a, b) => a + b, 0) / v.length;
}
function scKindName(sc: Scenario) {
  if (sc.custom) return "自定义";
  if (sc.rainKind === "realtime") return "实时";
  if (sc.rainKind === "forecast") return "预报";
  return "设计";
}
function scKindTag(sc: Scenario) {
  if (sc.custom) return "amber";
  if (sc.rainKind === "realtime") return "green";
  if (sc.rainKind === "forecast") return "cyan";
  return "blue";
}

function selectScenario(id: string) {
  sim.setScenario(id);
  app.toast(`已切换降雨情景「${sim.scenario.name}」`, "ok");
}

async function launchModelToWarning(engine: RealEngineChoice) {
  wf.setStep("warning");
  const outcome = await sim.executeBaselineForWarning({ engine });
  if (outcome.mode === "precomputed" || outcome.mode === "remote") {
    app.toast(`已更新「${sim.scenario.name}」洪水预警结果`, "ok");
  }
}

async function submitCustomAndRun() {
  const sc = createCustomScenario({
    name: form.name.trim() || `自定义${form.hours}h暴雨`,
    hours: form.hours,
    totals: {
      QS: form.mountainMm,
      STZ: Math.round(form.mountainMm * 0.9),
      SL: Math.round(form.mountainMm * 0.92),
      PL: form.plainMm,
    },
    double: form.double,
  });
  sim.addCustomScenario(sc);
  customOpen.value = false;
  await launchModelToWarning(sim.selectedEngine);
}
</script>

<style scoped>
.sm-page {
  display: grid;
  grid-template-columns: var(--ws-left-w, 388px) 1fr;
  gap: 10px;
  height: 100%;
  min-height: 0;
}
.sm-page.collapsed {
  grid-template-columns: 1fr;
}
.sm-left {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.sm-lh {
  gap: 6px;
}
.sm-cust-btn {
  margin-left: auto;
  padding: 2px 8px;
  font-size: 11.5px;
  flex-shrink: 0;
}
.fold-btn {
  padding: 2px 7px;
  font-size: 11px;
  flex-shrink: 0;
}

.sc-list {
  flex: 0 0 auto;
  max-height: 300px;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.sc-card {
  text-align: left;
  padding: 6px 8px;
  border-radius: 3px;
  border: 1px solid rgba(18, 69, 90, 0.78);
  background: rgba(5, 24, 36, 0.65);
  display: flex;
  align-items: center;
  gap: 6px;
  transition: all 0.16s;
  flex-shrink: 0;
}
.sc-card:hover {
  border-color: var(--aqua);
  background: rgba(14, 52, 72, 0.7);
}
.sc-card.active {
  border-color: var(--cyan);
  background: rgba(23, 195, 207, 0.18);
  box-shadow: inset 0 0 14px rgba(58, 224, 255, 0.16);
}
.sc-tag {
  padding: 0 5px;
  font-size: 10px;
}
.sc-nm {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sc-meta {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--mut);
  white-space: nowrap;
}
.sc-meta b {
  color: var(--cyan);
  font-size: 12px;
}

.sm-form {
  flex: 0 0 auto;
  max-height: 300px;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.sf-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: var(--mut);
}
.sf-row input {
  width: 100%;
}
.sf-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.sf-col {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.sf-col label {
  font-size: 11px;
  color: var(--mut2);
}
.num-in {
  background: rgba(4, 18, 28, 0.85);
  border: 1px solid var(--line);
  border-radius: 3px;
  padding: 5px 8px;
  font-size: 13px;
  color: var(--cyan);
  font-family: var(--font-num);
  font-weight: 700;
  width: 100%;
}
.sf-seg {
  width: 100%;
}
.sf-seg button {
  flex: 1;
  padding: 4px 5px;
  font-size: 11.5px;
}

.sm-qpf {
  flex: 1;
  min-height: 340px;
  border-top: 1px solid rgba(23, 195, 207, 0.28);
  padding: 10px 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: rgba(3, 15, 24, 0.55);
}
.sq-h {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 700;
  color: var(--ink);
}
.sq-tot {
  color: var(--cyan);
  font-size: 11.5px;
}
.qpf-wrap {
  flex: 1;
  min-height: 0;
}
.rsv-init {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  border-top: 1px dashed rgba(18, 69, 90, 0.65);
  padding-top: 7px;
  flex-shrink: 0;
}
.ri-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  padding: 4px 3px;
  border-radius: 3px;
  background: rgba(5, 25, 38, 0.62);
  border: 1px solid rgba(18, 69, 90, 0.55);
  font-size: 10px;
  color: var(--mut);
}
.ri-item b {
  color: var(--cyan);
  font-family: var(--font-num);
  font-size: 12.5px;
}

.sm-runner-foot {
  padding: 7px 8px;
  border-top: 1px solid var(--line);
  background: rgba(4, 18, 28, 0.8);
  flex-shrink: 0;
}
.sm-map {
  position: relative;
  min-width: 0;
  min-height: 0;
  border: 1px solid var(--line);
  border-radius: 4px;
  overflow: hidden;
}
.unfold-pill {
  position: absolute;
  top: 48px;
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
</style>
