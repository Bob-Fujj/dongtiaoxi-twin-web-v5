<template>
  <div class="qpfm">
    <div class="qpf-kpi">
      <div class="qk">
        <span class="lab">过程均值面雨量</span>
        <b class="num" style="color:var(--cyan)">{{ meanTotal < 10 ? meanTotal.toFixed(1) : meanTotal.toFixed(0) }}<i>mm</i></b>
      </div>
      <div class="qk">
        <span class="lab">强降雨峰值</span>
        <b class="num" style="color:var(--amber)">T+{{ peakHour }}<i>h</i></b>
      </div>
      <div class="qk">
        <span class="lab">降雨属性</span>
        <b class="qk-tx">{{ kindLabel }}</b>
      </div>
    </div>
    <div class="qpf-chart"><HydroChart :option="qpfOpt" fluid /></div>
  </div>
</template>
<script setup lang="ts">
import { computed } from "vue";
import HydroChart from "../components/HydroChart.vue";
import { hyeto } from "../lib/scenarios";
import { QPF_SUBS, QPF_NAMES, TYPHOONS } from "../lib/meteo";
import { useSim } from "../stores/sim";
import { useCockpit } from "../stores/cockpit";

const props = withDefaults(defineProps<{ source?: "cockpit" | "workspace" }>(), {
  source: "workspace",
});
const sim = useSim();
const cockpit = useCockpit();
const sc = computed(() => (props.source === "cockpit" ? cockpit.scenario : sim.scenario));

const meanTotal = computed(() => {
  const vals = Object.values(sc.value.totals) as number[];
  return vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
});
const peakHour = computed(() => Math.max(1, Math.round(sc.value.peakAt * sc.value.hours)));
const kindLabel = computed(() => {
  const cur = sc.value;
  if (cur.typhoonId && TYPHOONS[cur.typhoonId]) return TYPHOONS[cur.typhoonId].name.split("（")[0];
  if (cur.rainKind === "meiyu") return "梅汛连续暴雨";
  if (cur.rainKind === "realtime") return "实时实况外延";
  if (cur.rainKind === "forecast") return `${cur.hours}h 网格预报`;
  if (cur.rainKind === "custom") return "自定义预报";
  if (cur.rainKind === "typhoon") return "台风暴雨";
  return "设计暴雨情景";
});
const qpfOpt = computed(() => {
  const cur = sc.value;
  const labels = Array.from({ length: cur.hours }, (_, i) => `T+${i + 1}`);
  return {
    animation: false,
    tooltip: { trigger: "axis" },
    legend: { top: 2, right: 0, itemWidth: 10, itemHeight: 7, textStyle: { fontSize: 10, color: "#8fb0bd" } },
    grid: { left: 8, right: 10, top: 32, bottom: 8, containLabel: true },
    xAxis: { type: "category", data: labels },
    yAxis: { type: "value", name: "mm/h", nameGap: 10, nameTextStyle: { color: "#5d7f8d", fontSize: 10 } },
    series: QPF_SUBS.map((sb, i) => ({
      name: QPF_NAMES[i],
      type: "bar",
      stack: "q",
      data: hyeto(cur, sb).map((v) => +(v < 1 ? v.toFixed(2) : v.toFixed(1))),
      itemStyle: { color: ["#3ae0ff", "#17c3cf", "#4aa3ff", "#ffb454"][i] },
      barMaxWidth: 14,
    })),
  };
});
</script>
<style scoped>
.qpfm { display: flex; flex-direction: column; gap: 6px; height: 100%; min-height: 0; }
.qpf-kpi { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
.qk {
  border: 1px solid var(--line); border-radius: 3px; padding: 4px 8px;
  background: rgba(5, 25, 38, 0.55); display: flex; flex-direction: column; gap: 1px;
}
.qk b { font-size: 16px; line-height: 1.2; }
.qk i { font-style: normal; font-size: 10px; color: var(--mut2); margin-left: 2px; }
.qk-tx { font-size: 12.5px !important; color: var(--magenta); padding-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.qpf-chart { flex: 1; min-height: 0; }
.qpf-note { font-size: 11px; color: var(--mut); line-height: 1.45; border-top: 1px dashed rgba(18, 69, 90, 0.6); padding-top: 5px; }
</style>
