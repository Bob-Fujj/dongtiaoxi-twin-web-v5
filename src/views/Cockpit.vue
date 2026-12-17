<template>
  <div class="ck">
    <div class="col-l">
      <PanelBox title="气象预报">
        <template #extra>
          <div class="ck-met-extra">
            <select
              v-if="cockpit.forecastOptions.length > 1"
              class="ck-fc-sel"
              :value="cockpit.forecastId"
              title="切换气象预报"
              @change="onForecastChange"
            >
              <option v-for="fc in cockpit.forecastOptions" :key="fc.id" :value="fc.id">
                {{ shortForecastLabel(fc.id, fc.name) }}
              </option>
            </select>
            <button class="btn ghost sm ck-det-btn" @click="goMet">详情 →</button>
          </div>
        </template>
        <QpfModule source="cockpit" />
      </PanelBox>
      <PanelBox title="重点工程实时状态">
        <AssetsModule />
      </PanelBox>
    </div>
    <div class="col-c">
      <MapTwinModule />
    </div>
    <div class="col-r">
      <PanelBox title="断面水位与预报趋势">
        <FloodCompareModule />
      </PanelBox>
      <PanelBox title="实时与预报预警">
        <AlertsModule />
      </PanelBox>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useRouter } from "vue-router";
import PanelBox from "../components/PanelBox.vue";
import QpfModule from "../modules/QpfModule.vue";
import AssetsModule from "../modules/AssetsModule.vue";
import MapTwinModule from "../modules/MapTwinModule.vue";
import FloodCompareModule from "../modules/FloodCompareModule.vue";
import AlertsModule from "../modules/AlertsModule.vue";
import { useWorkflow } from "../stores/workflow";
import { useCockpit } from "../stores/cockpit";
import { useSim } from "../stores/sim";
import { useApp } from "../stores/app";

const router = useRouter();
const wf = useWorkflow();
const cockpit = useCockpit();
const sim = useSim();
const app = useApp();

const SHORT_LABELS: Record<string, string> = {
  "FC-NORMAL-24H": "实时外延 · 未来24h",
};

function shortForecastLabel(id: string, fallback: string) {
  return SHORT_LABELS[id] ?? fallback;
}

async function onForecastChange(e: Event) {
  const id = (e.target as HTMLSelectElement).value;
  await cockpit.setForecast(id);
  app.toast(`驾驶舱预报源已切换：${cockpit.scenario.name}`, "ok");
}

function goMet() {
  sim.setScenario(cockpit.forecastId);
  wf.setStep("meteo");
  router.push("/workspace");
}
</script>

<style scoped>
.ck { display: grid; grid-template-columns: 396px 1fr 440px; gap: 12px; padding: 12px; height: 100%; min-height: 0; }
.col-l, .col-r { display: flex; flex-direction: column; gap: 12px; min-height: 0; }
.col-l .panel:nth-child(1) { flex: 0 0 430px; }
.col-l .panel:nth-child(2) { flex: 1; min-height: 0; }
.col-r .panel:nth-child(1) { flex: 0 0 650px; }
.col-r .panel:nth-child(2) { flex: 1; min-height: 0; }
.col-c { position: relative; min-height: 0; }
.ck-met-extra {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
}
.ck-fc-sel,
.ck-fc-pill {
  font-size: 11.5px;
  padding: 2px 8px;
  max-width: 196px;
  background: rgba(5, 25, 38, 0.9);
  border: 1px solid rgba(58, 224, 255, 0.35);
  color: var(--cyan);
  border-radius: 3px;
  white-space: nowrap;
}
.ck-det-btn {
  white-space: nowrap;
  flex-shrink: 0;
}
</style>
