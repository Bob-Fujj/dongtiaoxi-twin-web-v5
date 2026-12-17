<template>
  <div class="sl" :class="{ collapsed: leftCollapsed }">
    <aside v-if="!leftCollapsed" class="panel sl-left">
      <div class="panel-h">
        <span class="bar"></span>
        <h3>实时水工情</h3>
        <button type="button" class="btn ghost sm fold-btn" title="收起侧栏" @click="leftCollapsed = true">◀</button>
      </div>

      <div class="sl-body">
        <div class="sl-sec-t lab">骨干水库（实测 / 汛限）</div>
        <div class="sl-grid">
          <button
            v-for="r in rsvSnap"
            :key="r.id"
            type="button"
            class="sl-item"
            @click="focusNode(r.id)"
          >
            <span class="nm">{{ r.name }}</span>
            <b class="num val">{{ r.lv }}<i>m</i></b>
            <span class="sub">汛限 {{ r.fl }}m</span>
          </button>
        </div>

        <div class="sl-sec-t lab" style="margin-top: 6px">重点控制断面（实测 / 警戒）</div>
        <div class="sl-grid">
          <button
            v-for="s in secSnap"
            :key="s.id"
            type="button"
            class="sl-item"
            @click="focusNode(s.id)"
          >
            <span class="nm">{{ s.name }}</span>
            <b class="num val">{{ s.lv }}<i>m</i></b>
            <span class="sub">警戒 {{ s.warn }}m</span>
          </button>
        </div>
      </div>

      <div class="sl-foot">
        <button type="button" class="btn primary sm" style="width:100%;justify-content:center" @click="wf.setStep('meteo')">
          进入气象预报 →
        </button>
      </div>
    </aside>

    <section class="sl-map">
      <button v-if="leftCollapsed" type="button" class="unfold-pill" @click="leftCollapsed = false">
        ▶ 实时水工情
      </button>
      <MapCanvas ref="mapRef" context-mode="live" @station="onStation" />
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import MapCanvas from "../components/MapCanvas.vue";
import { useDataV4 } from "../stores/dataV4";
import { useSim } from "../stores/sim";
import { useWorkflow } from "../stores/workflow";
import { useApp } from "../stores/app";
import { KEY_SECTIONS, RSV_FL } from "../lib/sim";
import type { NodeKey, StationProps } from "../lib/types";

const dataV4 = useDataV4();
const sim = useSim();
const wf = useWorkflow();
const app = useApp();
const leftCollapsed = ref(false);
const mapRef = ref<{ openStationNode: (n: NodeKey) => void } | null>(null);

const rsvSnap = computed(() => {
  const rt = dataV4.realtime?.reservoirs ?? {};
  return [
    { id: "QS" as NodeKey, name: "青山水库", fl: RSV_FL.QS },
    { id: "SL" as NodeKey, name: "四岭水库", fl: RSV_FL.SL },
    { id: "STZ" as NodeKey, name: "水涛庄水库", fl: RSV_FL.STZ },
    { id: "DHK" as NodeKey, name: "对河口水库", fl: RSV_FL.DHK },
  ].map((r) => ({
    ...r,
    lv: (rt[r.id]?.waterLevelM ?? sim.cur(r.id).level).toFixed(2),
  }));
});

const secSnap = computed(() => {
  const rt = dataV4.realtime?.sections ?? {};
  return (["PY", "YH", "CL", "PB", "DQ", "OUT"] as NodeKey[]).map((k) => {
    const def = KEY_SECTIONS.find((s) => s.key === k)!;
    return {
      id: k,
      name: def.name,
      warn: def.warn.toFixed(2),
      lv: (rt[k]?.waterLevelM ?? sim.cur(k).level).toFixed(2),
    };
  });
});

function focusNode(node: NodeKey) {
  sim.selectedSection = node;
  mapRef.value?.openStationNode(node);
}

function onStation(s: StationProps) {
  wf.setSpatialAnchor(s);
  app.toast(`已选中「${s.name}」`, "ok");
}
</script>

<style scoped>
.sl {
  display: grid;
  grid-template-columns: var(--ws-left-w, 388px) 1fr;
  gap: 10px;
  height: 100%;
  min-height: 0;
}
.sl.collapsed {
  grid-template-columns: 1fr;
}
.sl-left {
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
.sl-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sl-sec-t {
  font-size: 10.5px;
  color: var(--mut);
}
.sl-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.sl-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  text-align: left;
  padding: 7px 9px;
  border-radius: 3px;
  border: 1px solid rgba(18, 69, 90, 0.72);
  background: rgba(6, 28, 42, 0.72);
  transition: all 0.15s;
}
.sl-item:hover {
  border-color: var(--cyan);
  background: rgba(23, 195, 207, 0.16);
}
.sl-item .nm {
  font-size: 12px;
  color: var(--ink);
  font-weight: 600;
}
.sl-item .val {
  font-size: 17px;
  color: var(--cyan);
  line-height: 1.2;
}
.sl-item .val i {
  font-style: normal;
  font-size: 10.5px;
  color: var(--mut2);
  margin-left: 2px;
}
.sl-item .sub {
  font-size: 10.5px;
  color: var(--mut2);
}
.sl-foot {
  padding: 8px 10px;
  border-top: 1px solid var(--line);
}
.sl-map {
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
</style>
