<template>
  <div class="fc">
    <div class="fc-impact">
      <div class="imp-main">
        <span class="imp-k">{{ selSec.name }}</span>
        <b class="num imp-v">
          <span class="cur-lbl">当前</span>
          <span style="color:var(--cyan)">{{ curLevel.toFixed(2) }}m</span>
          <i class="arr">→</i>
          <span class="cur-lbl">预估峰</span>
          <span :style="{ color: peakLevel > selSec.guar ? 'var(--red)' : peakLevel > selSec.warn ? 'var(--amber)' : 'var(--green)' }">
            {{ peakLevel.toFixed(2) }}m
          </span>
        </b>
      </div>
      <div class="imp-pills">
        <span v-if="peakLevel > selSec.guar" class="tag red">
          预计超保 +{{ (peakLevel - selSec.guar).toFixed(2) }}m
        </span>
        <span v-else-if="peakLevel > selSec.warn" class="tag amber">
          预计超警 +{{ (peakLevel - selSec.warn).toFixed(2) }}m
        </span>
        <span v-else class="tag green">
          距警戒 {{ (selSec.warn - peakLevel).toFixed(2) }}m
        </span>
      </div>
    </div>

    <div class="sec-grid">
      <button
        v-for="s in sectionCards"
        :key="s.key"
        class="sec-btn"
        :class="[s.state, { active: cockpit.selectedSection === s.key }]"
        @click="pickSection(s)"
      >
        <span class="s-dot" :class="s.state"></span>
        <span class="s-nm">{{ s.name }}</span>
        <span class="s-val num">{{ s.level.toFixed(2) }}<i>m</i></span>
        <span class="s-del num" :class="s.marginClass">
          {{ s.marginText }}
        </span>
      </button>
    </div>

    <div class="fc-chart">
      <HydroChart :option="chartOpt" fluid />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import HydroChart from "../components/HydroChart.vue";
import { hydroOption, HUES } from "../lib/chartTheme";
import { KEY_SECTIONS } from "../lib/sim";
import { useCockpit } from "../stores/cockpit";
import type { SectionDef } from "../lib/types";

const cockpit = useCockpit();

const selSec = computed(() => KEY_SECTIONS.find((s) => s.key === cockpit.selectedSection) ?? KEY_SECTIONS[0]);

const curLevel = computed(() => cockpit.cur(selSec.value.key).level);
const peakLevel = computed(() => {
  const arr = cockpit.result?.series[selSec.value.key]?.level ?? [0];
  return Math.max(...arr);
});

const sectionCards = computed(() => {
  return KEY_SECTIONS.map((s) => {
    const level = cockpit.cur(s.key).level;
    const arr = cockpit.result?.series[s.key]?.level ?? [level];
    const pk = Math.max(...arr);
    const state = pk > s.guar ? "guar" : pk > s.warn ? "warn" : "ok";
    const diffWarn = s.warn - level;
    const marginText =
      level > s.guar
        ? `超保+${(level - s.guar).toFixed(2)}`
        : level > s.warn
          ? `超警+${(level - s.warn).toFixed(2)}`
          : `余${diffWarn.toFixed(2)}m`;
    const marginClass = level > s.guar ? "bad" : level > s.warn ? "warn-tx" : "good";
    return { ...s, level, pk, state, marginText, marginClass };
  });
});

function pickSection(s: SectionDef) {
  cockpit.selectedSection = s.key;
  cockpit.focusMap(s.lon, s.lat, 10.6);
}

const chartOpt = computed(() => {
  const r = cockpit.result;
  if (!r) return {};
  const s = selSec.value;
  const curLv = r.series[s.key]?.level ?? [];
  return hydroOption(
    [
      { name: "预报水位", data: curLv, color: HUES[0] },
    ],
    curLv.map((_, i) => (i === 0 ? "实时T0" : `T+${i}h`)),
    cockpit.hourInt,
    [
      { name: `警戒 ${s.warn.toFixed(2)}`, value: s.warn, color: "#ffb454" },
      { name: `保证 ${s.guar.toFixed(2)}`, value: s.guar, color: "#ff4d5e" },
    ],
  );
});
</script>

<style scoped>
.fc { display: flex; flex-direction: column; gap: 8px; height: 100%; min-height: 0; }
.fc-impact {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 6px 10px; border: 1px solid var(--line); border-radius: 4px;
  background: rgba(6, 32, 46, 0.58);
}
.imp-main { display: flex; align-items: center; gap: 7px; font-size: 12.5px; min-width: 0; }
.imp-k { color: var(--ink); font-weight: 700; white-space: nowrap; }
.imp-v { font-size: 14px; display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.cur-lbl { font-size: 11px; color: var(--mut); font-weight: 400; font-family: var(--font-cjk); }
.imp-v .arr { font-style: normal; color: var(--mut2); font-size: 11px; }
.imp-pills { display: flex; gap: 6px; white-space: nowrap; }
.sec-grid {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 6px;
}
.sec-btn {
  display: flex; align-items: center; gap: 5px;
  padding: 4px 7px; border-radius: 3px; border: 1px solid rgba(18, 69, 90, 0.7);
  background: rgba(5, 25, 38, 0.55); transition: all 0.16s; text-align: left;
}
.sec-btn:hover { border-color: var(--aqua); background: rgba(23, 195, 207, 0.12); }
.sec-btn.active {
  border-color: var(--cyan); background: rgba(23, 195, 207, 0.2);
  box-shadow: inset 0 0 12px rgba(58, 224, 255, 0.16);
}
.sec-btn.warn { border-left: 2px solid var(--amber); }
.sec-btn.guar { border-left: 2px solid var(--red); }
.s-dot { width: 6px; height: 6px; border-radius: 50%; flex: 0 0 auto; background: var(--green); }
.s-dot.warn { background: var(--amber); box-shadow: 0 0 6px var(--amber); }
.s-dot.guar { background: var(--red); box-shadow: 0 0 6px var(--red); }
.s-nm { font-size: 11.5px; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.s-val { margin-left: auto; font-size: 13px; color: var(--cyan); white-space: nowrap; }
.s-val i { font-style: normal; font-size: 9.5px; color: var(--mut2); margin-left: 1px; }
.s-del { font-size: 10.5px; min-width: 48px; text-align: right; white-space: nowrap; }
.s-del.good { color: var(--green); opacity: 0.85; }
.s-del.warn-tx { color: var(--amber); }
.s-del.bad { color: var(--red); }
.fc-chart { flex: 1; min-height: 0; }
</style>
