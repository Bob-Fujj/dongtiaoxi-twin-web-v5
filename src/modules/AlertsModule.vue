<template>
  <div class="alerts">
    <div class="al-sum">
      <span class="tag" :class="rtWarnCount > 0 ? 'amber' : 'green'">
        实测超警 {{ rtWarnCount }}
      </span>
      <span class="tag" :class="counts.guar > 0 ? 'red' : 'mut'">
        预计超保 {{ counts.guar }}
      </span>
      <span class="tag" :class="counts.warn > 0 ? 'amber' : 'mut'">
        预计超警 {{ counts.warn }}
      </span>
    </div>

    <div v-if="alertList.length" class="rt-banner">
      <span class="dot"></span>
      <span>当前 {{ onlineCount }}/{{ totalCount }} 工程站在线</span>
    </div>

    <div class="al-list">
      <button v-for="a in alertList" :key="a.key" class="al" :class="a.level" @click="locate(a.node)">
        <span class="al-tm num">{{ a.tm }}</span>
        <span class="al-tx">{{ a.text }}</span>
      </button>
      <div v-if="!alertList.length" class="calm-box">
        <b>未来 {{ cockpit.hours }}h 水情平稳</b>
        <span>当前 {{ onlineCount }}/{{ totalCount }} 站在线，各断面与水库水位均在警戒及汛限以下。</span>
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed } from "vue";
import { useCockpit } from "../stores/cockpit";
import { useDataV4 } from "../stores/dataV4";
import { KEY_SECTIONS } from "../lib/sim";
import { hourLabel } from "../lib/geo";
import type { NodeKey } from "../lib/types";

const cockpit = useCockpit();
const dataV4 = useDataV4();

const EXTRA_COORDS: Partial<Record<NodeKey, [number, number]>> = {
  QS: [119.7774, 30.2407], SL: [119.7751, 30.4220], STZ: [119.7023, 30.3484], DHK: [119.8743, 30.5307],
  BH: [119.9144, 30.3483], NH: [119.9070, 30.2668],
};

const onlineCount = computed(() => dataV4.realtime?.summary.onlineEngineeringCount ?? 22);
const totalCount = computed(() => dataV4.realtime?.summary.totalEngineeringCount ?? 26);
const rtWarnCount = computed(
  () => (dataV4.realtime?.summary.warnStationCount ?? 0) + (dataV4.realtime?.summary.guarStationCount ?? 0),
);

const previewAlerts = computed(() => {
  if (cockpit.activeAlerts.length > 0 || cockpit.hour > 0.5) return null;
  return cockpit.safetyAudit.items
    .filter((i) => i.severity !== "safe")
    .map((i) => ({
      h: i.peakHour,
      node: i.node,
      level: (i.severity === "guar" ? "guar" : "warn") as "guar" | "warn",
      text: `预计 ${i.name}${i.severity === "guar" ? "超保证" : `超${i.thresholdLabel}`} +${Math.max(0, i.exceed).toFixed(2)} m（峰 ${i.peak.toFixed(2)}m）`,
    }));
});

const counts = computed(() => ({
  guar: cockpit.safetyAudit.guarCount,
  warn: cockpit.safetyAudit.warnCount + cockpit.safetyAudit.rsvOverCount,
}));

const alertList = computed(() => {
  const src = previewAlerts.value ?? [...cockpit.activeAlerts].reverse();
  const baseTm = cockpit.scenario.startTime ?? "2026-12-10 15:00";
  return src.slice(0, 12).map((a, i) => ({
    key: a.h + a.node + i,
    node: a.node,
    level: a.level,
    tm: previewAlerts.value ? `预计 T+${a.h}h` : hourLabel(a.h, baseTm),
    text: a.text,
  }));
});

function locate(node: NodeKey) {
  const sec = KEY_SECTIONS.find((s) => s.key === node);
  if (sec) {
    cockpit.selectedSection = sec.key;
    cockpit.focusMap(sec.lon, sec.lat, 11);
    return;
  }
  const c = EXTRA_COORDS[node];
  if (c) cockpit.focusMap(c[0], c[1], 11);
}
</script>
<style scoped>
.alerts { display: flex; flex-direction: column; gap: 6px; height: 100%; min-height: 0; }
.al-sum { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.rt-banner {
  display: flex; align-items: center; gap: 7px; padding: 5px 8px; border-radius: 3px;
  background: rgba(25, 195, 125, 0.09); border: 1px solid rgba(25, 195, 125, 0.28);
  font-size: 11px; color: var(--ink); line-height: 1.35; flex-shrink: 0;
}
.rt-banner .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--green); flex-shrink: 0; box-shadow: 0 0 6px var(--green); }
.al-list { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 5px; }
.al {
  display: flex; gap: 8px; font-size: 12px; padding: 4px 8px; text-align: left; width: 100%;
  border-left: 2px solid var(--blue); background: rgba(74, 163, 255, 0.08); transition: background 0.16s;
}
.al:hover { background: rgba(23, 195, 207, 0.16); }
.al.warn { border-left-color: var(--amber); background: rgba(255, 180, 84, 0.09); }
.al.guar { border-left-color: var(--red); background: rgba(255, 77, 94, 0.12); }
.al-tm { color: var(--mut2); min-width: 74px; font-size: 11.5px; }
.al-tx { color: var(--ink); }
.calm-box {
  margin-top: 2px; padding: 10px 12px; border-radius: 4px;
  border: 1px dashed rgba(23, 195, 207, 0.32); background: rgba(5, 25, 38, 0.45);
  display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; color: var(--mut);
}
.calm-box b { color: var(--cyan); font-size: 12.5px; }
</style>
