<template>
  <div class="wsf panel" :class="{ folded: !open }">
    <div class="wsf-h" @click="open = !open">
      <span class="bar"></span>
      <b>重点站点</b>
      <span class="lab" style="margin-left:auto">{{ open ? "收起" : "展开" }}</span>
    </div>

    <div v-if="open" class="wsf-list">
      <button
        v-for="nd in nodeCards"
        :key="nd.key"
        type="button"
        class="wsf-row"
        :class="[nd.state, { active: activeNode === nd.key }]"
        @click="emit('select', nd.key)"
      >
        <span class="s-dot" :class="nd.state"></span>
        <span class="s-nm">{{ nd.label }}</span>
        <span class="s-pk num">{{ nd.curPeak.toFixed(2) }}<i>m</i></span>
        <span v-if="nd.deltaText" class="s-dl num" :class="nd.deltaCls">{{ nd.deltaText }}</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { KEY_SECTIONS, RSV_FL } from "../lib/sim";
import { useSim } from "../stores/sim";
import type { NodeKey } from "../lib/types";

interface WatchNodeDef {
  key: NodeKey;
  label: string;
  kind: "section" | "reservoir" | "detention";
}

const WATCH_NODES: WatchNodeDef[] = [
  { key: "PY", label: "瓶窑站", kind: "section" },
  { key: "YH", label: "余杭站", kind: "section" },
  { key: "DQ", label: "德清大闸", kind: "section" },
  { key: "CL", label: "长乐站", kind: "section" },
  { key: "PB", label: "潘板站", kind: "section" },
  { key: "OUT", label: "杭长桥", kind: "section" },
  { key: "QS", label: "青山水库", kind: "reservoir" },
  { key: "SL", label: "四岭水库", kind: "reservoir" },
  { key: "STZ", label: "水涛庄", kind: "reservoir" },
  { key: "BH", label: "北湖闸", kind: "detention" },
  { key: "NH", label: "南湖闸", kind: "detention" },
  { key: "ZC", label: "庄村闸", kind: "section" },
];

const props = withDefaults(
  defineProps<{
    activeNode?: NodeKey | null;
    defaultOpen?: boolean;
  }>(),
  {
    activeNode: null,
    defaultOpen: true,
  },
);

const emit = defineEmits<{
  (e: "select", node: NodeKey): void;
}>();

const sim = useSim();
const open = ref(props.defaultOpen);

const nodeCards = computed(() => {
  const r = sim.result;
  return WATCH_NODES.map((nd) => {
    const curArr = r?.series[nd.key]?.level ?? [0];
    const baseArr = r?.baseSeries[nd.key]?.level ?? curArr;
    const curPeak = Math.max(...curArr);
    const basePeak = Math.max(...baseArr);
    const diff = curPeak - basePeak;

    const sec = KEY_SECTIONS.find((s) => s.key === nd.key);
    const fl = RSV_FL[nd.key];
    let state: "ok" | "warn" | "guar" = "ok";
    if (sec) {
      state = curPeak > sec.guar ? "guar" : curPeak > sec.warn ? "warn" : "ok";
    } else if (fl != null) {
      state = curPeak > fl + 1.5 ? "guar" : curPeak > fl + 0.05 ? "warn" : "ok";
    } else if (nd.kind === "detention") {
      const vol = Math.max(...(r?.series[nd.key]?.vol ?? [0]));
      const cap = nd.key === "BH" ? 2050 : 2413;
      state = vol > cap * 0.85 ? "guar" : vol > 20 ? "warn" : "ok";
    }

    let deltaText = "";
    let deltaCls = "mut-tx";
    if (!sim.isBaselineOnly && Math.abs(diff) >= 0.01) {
      if (diff < 0) {
        deltaText = `▼${Math.abs(diff).toFixed(2)}`;
        deltaCls = "good";
      } else {
        deltaText = `▲${diff.toFixed(2)}`;
        deltaCls = "warn-tx";
      }
    }
    return { ...nd, curPeak, state, deltaText, deltaCls };
  });
});
</script>

<style scoped>
.wsf {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 12;
  width: 184px;
  background: rgba(4, 18, 28, 0.92);
  backdrop-filter: blur(6px);
}
.wsf.folded {
  width: auto;
}
.wsf-h {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  font-size: 11.5px;
  color: var(--ink);
  cursor: pointer;
  user-select: none;
}
.wsf-h .bar {
  width: 3px;
  height: 11px;
  background: linear-gradient(180deg, var(--cyan), var(--aqua));
}
.wsf-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px 6px 7px;
  max-height: 256px;
  overflow-y: auto;
  border-top: 1px solid rgba(18, 69, 90, 0.55);
}
.wsf-list::-webkit-scrollbar {
  width: 4px;
}
.wsf-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 6px;
  border-radius: 3px;
  border: 1px solid rgba(18, 69, 90, 0.72);
  background: rgba(5, 25, 38, 0.65);
  text-align: left;
  cursor: pointer;
  transition: all 0.15s;
  flex-shrink: 0;
}
.wsf-row:hover {
  border-color: var(--aqua);
  background: rgba(23, 195, 207, 0.14);
}
.wsf-row.active {
  border-color: var(--cyan);
  background: rgba(23, 195, 207, 0.24);
}
.wsf-row.warn {
  border-left: 2px solid var(--amber);
}
.wsf-row.guar {
  border-left: 2px solid var(--red);
}
.s-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--green);
}
.s-dot.warn {
  background: var(--amber);
  box-shadow: 0 0 5px var(--amber);
}
.s-dot.guar {
  background: var(--red);
  box-shadow: 0 0 5px var(--red);
}
.s-nm {
  font-size: 11px;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.s-pk {
  margin-left: auto;
  font-size: 12px;
  color: var(--cyan);
  white-space: nowrap;
}
.s-pk i {
  font-style: normal;
  font-size: 9px;
  color: var(--mut2);
}
.s-dl {
  font-size: 9.5px;
  white-space: nowrap;
}
.s-dl.good {
  color: var(--green);
  font-weight: 700;
}
.s-dl.warn-tx {
  color: var(--amber);
}
</style>
