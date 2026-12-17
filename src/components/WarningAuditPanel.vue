<template>
  <div class="wap" :class="{ compact }">
    <div v-if="!hideHeader" class="panel-h">
      <span class="bar"></span>
      <h3>全流域风险体检</h3>
      <span class="tag" :class="auditTag">{{ auditStatusLabel }}</span>
      <slot name="header-extra"></slot>
    </div>

    <!-- 紧凑单行风险汇总条 -->
    <div v-if="!hideKpis" class="wap-kpis">
      <div class="sk" :class="{ hot: audit.guarCount > 0 }">
        <span class="sk-l">超保证</span>
        <b class="num" :style="{ color: audit.guarCount > 0 ? 'var(--red)' : 'var(--green)' }">{{ audit.guarCount }}<i>处</i></b>
      </div>
      <div class="sk" :class="{ warn: audit.warnCount > 0 }">
        <span class="sk-l">超警戒</span>
        <b class="num" :style="{ color: audit.warnCount > 0 ? 'var(--amber)' : 'var(--green)' }">{{ audit.warnCount }}<i>处</i></b>
      </div>
      <div class="sk">
        <span class="sk-l">超汛限</span>
        <b class="num" :style="{ color: audit.rsvOverCount > 0 ? 'var(--amber)' : 'var(--green)' }">{{ audit.rsvOverCount }}<i>座</i></b>
      </div>
      <div class="sk">
        <span class="sk-l">漫滩</span>
        <b class="num" style="color:var(--cyan)">{{ baseInund.toFixed(1) }}<i>km²</i></b>
      </div>
    </div>

    <!-- 重要工程与控制节点：2 列无冗余文字紧凑网格（一屏总览全部 10 处节点） -->
    <div class="wap-nodes">
      <button
        v-for="it in audit.items"
        :key="it.node"
        type="button"
        class="sn-card"
        :class="[it.severity, { active: selectedNode === it.node }]"
        :title="`${it.name} · 峰 ${it.peak.toFixed(2)}m (T+${it.peakHour}h) · ${it.advice}`"
        @click="pickItem(it)"
      >
        <div class="sn-r1">
          <span class="sn-dot" :class="it.severity"></span>
          <b class="sn-nm">{{ it.name }}</b>
          <span class="sn-pk num">{{ it.peak.toFixed(2) }}<i>m</i></span>
        </div>
        <div class="sn-r2">
          <span class="sn-badge" :class="it.severity">
            {{ shortStatus(it) }}
          </span>
          <span class="sn-hr num">T+{{ it.peakHour }}h</span>
        </div>
      </button>
    </div>

    <!-- 双图同屏分析区：断面水位过程线 + 河道纵剖面（无需切换） -->
    <div class="wap-dual">
      <!-- 图表一：断面水位过程线 -->
      <div class="wap-cbox">
        <div class="wc-head">
          <span class="wc-bar"></span>
          <b class="wc-title">断面过程线</b>
          <span v-if="pickedItem" class="wc-meta num">
            {{ pickedItem.name }} · 峰 {{ pickedItem.peak.toFixed(2) }}m
          </span>
        </div>
        <div class="wc-canvas">
          <HydroChart :option="sectionChartOpt" fluid />
        </div>
      </div>

      <!-- 图表二：河道水位纵剖面 -->
      <div class="wap-cbox">
        <div class="wc-head">
          <span class="wc-bar"></span>
          <b class="wc-title">河道纵剖面</b>
          <select v-model="riverId" class="wc-river-sel" title="选择河道">
            <option v-for="r in RIVER_PROFILES" :key="r.id" :value="r.id">{{ r.name }}</option>
          </select>
        </div>
        <div class="wc-rsv-bar">
          <span>上游 <b>{{ activeProfile.upstreamReservoir.name }}</b></span>
          <span class="num cyan">{{ upstreamRsvLevel.toFixed(2) }}m</span>
          <span class="mut">汛限 {{ activeProfile.upstreamReservoir.floodLimit.toFixed(1) }}m</span>
          <span class="num tm">T+{{ sim.hour.toFixed(0) }}h</span>
        </div>
        <div class="wc-canvas">
          <HydroChart
            :option="profileChartOpt"
            fluid
            @point-click="onProfilePointClick"
          />
        </div>
      </div>
    </div>

    <div v-if="$slots.footer" class="wap-foot">
      <slot name="footer"></slot>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import HydroChart from "./HydroChart.vue";
import { hydroOption, HUES } from "../lib/chartTheme";
import { KEY_SECTIONS, RSV_FL } from "../lib/sim";
import { RIVER_PROFILES, buildRiverProfileOption, getRiverProfile } from "../lib/riverProfile";
import { useSim } from "../stores/sim";
import type { NodeKey, SafetyItem } from "../lib/types";

const props = withDefaults(
  defineProps<{
    compact?: boolean;
    hideHeader?: boolean;
    hideKpis?: boolean;
    useBaseSeries?: boolean;
    observedPyPeak?: number | null;
    modelValue?: NodeKey;
  }>(),
  {
    compact: false,
    hideHeader: false,
    hideKpis: false,
    useBaseSeries: true,
    observedPyPeak: null,
    modelValue: "PY",
  },
);

const emit = defineEmits<{
  (e: "update:modelValue", node: NodeKey): void;
  (e: "focus-node", node: NodeKey): void;
}>();

const sim = useSim();
const innerNode = ref<NodeKey>(props.modelValue);
const riverId = ref<string>("south_main");

const selectedNode = computed({
  get: () => props.modelValue ?? innerNode.value,
  set: (v: NodeKey) => {
    innerNode.value = v;
    emit("update:modelValue", v);
  },
});

const audit = computed(() => (props.useBaseSeries ? sim.baseSafetyAudit : sim.safetyAudit));
const baseInund = computed(() =>
  props.useBaseSeries ? (sim.result?.baseMetrics.inundKm2 ?? 0) : (sim.result?.metrics.inundKm2 ?? 0),
);
const auditTag = computed(() =>
  audit.value.overall === "danger" ? "red" : audit.value.overall === "warn" ? "amber" : "green",
);
const auditStatusLabel = computed(() =>
  audit.value.overall === "danger" ? "高风险" : audit.value.overall === "warn" ? "警戒风险" : "安全可控",
);
const pickedItem = computed(
  () => audit.value.items.find((i) => i.node === selectedNode.value) ?? audit.value.items[0],
);

const activeProfile = computed(() => getRiverProfile(riverId.value));
const upstreamRsvLevel = computed(() => {
  const rk = activeProfile.value.upstreamReservoir.key;
  const r = sim.result;
  const ser = props.useBaseSeries ? r?.baseSeries[rk] : r?.series[rk];
  if (!ser?.level?.length) return activeProfile.value.upstreamReservoir.floodLimit;
  const idx = Math.min(ser.level.length - 1, Math.max(0, sim.hourInt));
  return ser.level[idx];
});

function shortStatus(it: SafetyItem): string {
  if (it.severity === "guar") return `超保 +${(it.peak - it.threshold).toFixed(2)}m`;
  if (it.severity === "warn") {
    const lbl = it.thresholdLabel === "汛限" ? "超汛" : "超警";
    return `${lbl} +${it.exceed.toFixed(2)}m`;
  }
  return "安全";
}

function pickItem(it: SafetyItem) {
  selectedNode.value = it.node;
  sim.selectedSection = it.node;
  emit("focus-node", it.node);
}

function onProfilePointClick(p: { dataIndex: number }) {
  const st = activeProfile.value.stations[p.dataIndex];
  if (!st) return;
  selectedNode.value = st.key;
  sim.selectedSection = st.key;
  emit("focus-node", st.key);
}

const sectionChartOpt = computed(() => {
  const r = sim.result;
  if (!r || !pickedItem.value) return {};
  const it = pickedItem.value;
  const src = props.useBaseSeries ? r.baseSeries : r.series;
  const lv = src[it.node]?.level ?? [];
  const lines: { name: string; value: number; color: string }[] =
    it.kind === "reservoir"
      ? [{ name: `汛限 ${RSV_FL[it.node]}m`, value: RSV_FL[it.node], color: "#ffb454" }]
      : (() => {
          const s = KEY_SECTIONS.find((x) => x.key === it.node);
          if (!s) return [];
          return [
            { name: `警戒 ${s.warn.toFixed(2)}`, value: s.warn, color: "#ffb454" },
            { name: `保证 ${s.guar.toFixed(2)}`, value: s.guar, color: "#ff4d5e" },
          ];
        })();
  if (props.observedPyPeak != null && it.node === "PY") {
    lines.push({ name: `实测峰 ${props.observedPyPeak.toFixed(2)}`, value: props.observedPyPeak, color: "#d97bff" });
  }
  return hydroOption(
    [{ name: it.name, data: lv, color: HUES[0] }],
    lv.map((_, i) => `T+${i}`),
    sim.hourInt,
    lines,
  );
});

const profileChartOpt = computed(() =>
  buildRiverProfileOption({
    profile: activeProfile.value,
    result: sim.result,
    hour: sim.hour,
    useBaseSeries: props.useBaseSeries,
    selectedNode: selectedNode.value,
  }),
);
</script>

<style scoped>
.wap {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

/* 紧凑单行 KPI 汇总 */
.wap-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  padding: 5px 8px;
  border-bottom: 1px solid rgba(18, 69, 90, 0.6);
  flex-shrink: 0;
}
.sk {
  border: 1px solid var(--line);
  border-radius: 3px;
  padding: 3px 5px;
  background: rgba(5, 25, 38, 0.6);
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 3px;
}
.sk.hot {
  border-color: rgba(255, 77, 94, 0.55);
  background: rgba(255, 77, 94, 0.08);
}
.sk.warn {
  border-color: rgba(255, 180, 84, 0.45);
}
.sk-l {
  font-size: 10px;
  color: var(--mut);
  white-space: nowrap;
}
.sk b {
  font-size: 14.5px;
  line-height: 1.1;
  white-space: nowrap;
}
.sk i {
  font-style: normal;
  font-size: 9px;
  color: var(--mut2);
  margin-left: 1px;
}

/* 2 列压缩节点网格 */
.wap-nodes {
  flex: 0 0 auto;
  max-height: 218px;
  overflow-y: auto;
  padding: 6px 8px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
  border-bottom: 1px solid rgba(18, 69, 90, 0.65);
}
.wap.compact .wap-nodes {
  max-height: 184px;
}
.sn-card {
  text-align: left;
  padding: 4px 7px;
  border-radius: 3px;
  border: 1px solid rgba(18, 69, 90, 0.72);
  background: rgba(5, 24, 36, 0.58);
  display: flex;
  flex-direction: column;
  gap: 2px;
  transition: all 0.14s;
  min-width: 0;
}
.sn-card:hover {
  border-color: var(--aqua);
  background: rgba(12, 46, 64, 0.7);
}
.sn-card.active {
  border-color: var(--cyan);
  background: rgba(23, 195, 207, 0.18);
}
.sn-card.guar {
  border-left: 2.5px solid var(--red);
}
.sn-card.warn {
  border-left: 2.5px solid var(--amber);
}
.sn-card.safe {
  border-left: 2.5px solid var(--green);
}
.sn-r1 {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.sn-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--green);
}
.sn-dot.warn {
  background: var(--amber);
  box-shadow: 0 0 5px var(--amber);
}
.sn-dot.guar {
  background: var(--red);
  box-shadow: 0 0 5px var(--red);
}
.sn-nm {
  font-size: 11.5px;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sn-pk {
  margin-left: auto;
  font-size: 12.5px;
  color: var(--cyan);
  white-space: nowrap;
}
.sn-pk i {
  font-style: normal;
  font-size: 9px;
  color: var(--mut2);
}
.sn-r2 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 10px;
}
.sn-badge {
  font-size: 10px;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sn-badge.guar {
  color: var(--red);
  font-weight: 600;
}
.sn-badge.warn {
  color: var(--amber);
  font-weight: 600;
}
.sn-badge.safe {
  color: var(--green);
}
.sn-hr {
  color: var(--mut2);
  font-size: 10px;
  flex-shrink: 0;
}

/* 双图同屏区：均分全部剩余空间 */
.wap-dual {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: rgba(3, 15, 24, 0.55);
}
.wap-cbox {
  flex: 1;
  min-height: 0;
  padding: 6px 9px 4px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-bottom: 1px solid rgba(18, 69, 90, 0.6);
}
.wap-cbox:last-child {
  border-bottom: none;
}
.wc-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.wc-bar {
  width: 2.5px;
  height: 11px;
  background: linear-gradient(180deg, var(--cyan), var(--aqua));
  flex-shrink: 0;
}
.wc-title {
  font-size: 11.5px;
  color: var(--ink);
  white-space: nowrap;
}
.wc-meta {
  margin-left: auto;
  font-size: 11px;
  color: var(--cyan);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wc-river-sel {
  margin-left: auto;
  font-size: 10.5px;
  padding: 1px 6px;
  max-width: 170px;
  background: rgba(5, 25, 38, 0.92);
  border-color: rgba(58, 224, 255, 0.35);
  color: var(--cyan);
}
.wc-rsv-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 7px;
  border-radius: 3px;
  background: rgba(6, 28, 42, 0.72);
  border: 1px solid rgba(18, 69, 90, 0.6);
  font-size: 10px;
  color: var(--mut);
  flex-shrink: 0;
}
.wc-rsv-bar b {
  color: var(--ink);
}
.wc-rsv-bar .cyan {
  color: var(--cyan);
  font-size: 11px;
}
.wc-rsv-bar .mut {
  color: var(--mut2);
}
.wc-rsv-bar .tm {
  margin-left: auto;
  color: var(--sand);
}
.wc-canvas {
  flex: 1;
  min-height: 0;
}

.wap-foot {
  padding: 7px 9px;
  border-top: 1px solid var(--line);
  display: flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
}
</style>
