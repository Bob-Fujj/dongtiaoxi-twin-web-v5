<template>
  <div class="assets">
    <button v-for="r in rsvRows" :key="r.name" class="as" @click="cockpit.focusMap(r.lon, r.lat, 11)">
      <div class="as-h">
        <b>{{ r.name }}</b>
        <span class="tag" :class="r.over > 0.05 ? 'amber' : 'green'">
          {{ r.over > 0.05 ? `超汛限 +${r.over.toFixed(2)}m` : `距汛限 ${Math.abs(r.over).toFixed(2)}m` }}
        </span>
      </div>
      <div class="as-b">
        <span class="num as-lv">{{ r.level.toFixed(2) }}<i>m</i></span>
        <div class="as-bar"><i :style="{ width: r.pct + '%' }" :class="{ hot: r.over > 0.05 }"></i></div>
        <span class="lab">汛限 {{ r.fl }}</span>
      </div>
    </button>

    <button v-for="d in detRows" :key="d.name" class="as" @click="cockpit.focusMap(d.lon, d.lat, 11)">
      <div class="as-h">
        <b>{{ d.name }}</b>
        <span class="tag" :class="d.vol > 1 ? 'amber' : 'mut'">{{ d.vol > 1 ? "分洪蓄滞中" : "空库待命" }}</span>
      </div>
      <div class="as-b">
        <span class="num as-lv">{{ d.vol.toFixed(0) }}<i>万m³</i></span>
        <div class="as-bar"><i class="det" :style="{ width: d.pct + '%' }"></i></div>
        <span class="lab">设计 {{ d.cap }}</span>
      </div>
    </button>

    <button v-for="g in gateRows" :key="g.name" class="as" @click="cockpit.focusMap(g.lon, g.lat, 11)">
      <div class="as-h">
        <b>{{ g.name }}</b>
        <span class="tag" :class="g.openPct > 5 ? 'cyan' : 'mut'">{{ g.statusText }}</span>
      </div>
      <div class="as-b">
        <span class="num as-lv">{{ g.metric }}<i>{{ g.unit }}</i></span>
        <div class="as-bar"><i :style="{ width: g.openPct + '%' }"></i></div>
        <span class="lab">{{ g.subLabel }}</span>
      </div>
    </button>

    <button class="as" @click="cockpit.focusMap(119.955, 30.39, 10.6)">
      <div class="as-h">
        <b>西险大塘</b>
        <span class="tag" :class="cockpit.cur('PY').level > 5.66 ? 'red' : 'green'">
          {{ cockpit.cur("PY").level > 5.66 ? "百米一人巡查" : "正常巡护" }}
        </span>
      </div>
      <div class="as-b"><span class="lab" style="font-size:11px">东苕溪右岸 · 杭嘉湖平原防洪屏障</span></div>
    </button>
  </div>
</template>
<script setup lang="ts">
import { computed } from "vue";
import { RSV_FL } from "../lib/sim";
import { useCockpit } from "../stores/cockpit";
import { useDataV4 } from "../stores/dataV4";

const cockpit = useCockpit();
const dataV4 = useDataV4();

const rsvRows = computed(() =>
  [
    { name: "青山水库", node: "QS", fl: RSV_FL.QS, span: 12, lon: 119.7774, lat: 30.2407 },
    { name: "四岭水库", node: "SL", fl: RSV_FL.SL, span: 16, lon: 119.7751, lat: 30.4220 },
    { name: "水涛庄水库", node: "STZ", fl: RSV_FL.STZ, span: 14, lon: 119.7023, lat: 30.3484 },
    { name: "对河口水库", node: "DHK", fl: RSV_FL.DHK, span: 12, lon: 119.8743, lat: 30.5307 },
  ].map((r) => {
    const lv = cockpit.cur(r.node as any).level;
    const over = lv - r.fl;
    const pct = Math.max(8, Math.min(100, ((lv - (r.fl - r.span * 0.75)) / r.span) * 100));
    return { ...r, level: lv, over, pct };
  }),
);

const detRows = computed(() =>
  [
    { name: "北湖滞洪区", node: "BH", cap: 2050, lon: 119.9144, lat: 30.3483 },
    { name: "南湖滞洪区", node: "NH", cap: 2413, lon: 119.9070, lat: 30.2668 },
  ].map((d) => {
    const vol = cockpit.cur(d.node as any).vol;
    return { ...d, vol, pct: Math.min(100, (vol / d.cap) * 100) };
  }),
);

const gateRows = computed(() => {
  const rtGates = dataV4.realtime?.gates ?? {};
  const dqFlow = cockpit.cur("DQ").flow;
  const dqPct = rtGates.DQ?.openingPct ?? 60;
  const lsLv = rtGates.LS?.waterLevelM ?? cockpit.cur("DQJ").level;
  const lsPct = rtGates.LS?.openingPct ?? 40;
  const bhActive = cockpit.cur("BH").vol > 1;
  const nhActive = cockpit.cur("NH").vol > 1;
  return [
    {
      name: "德清大闸",
      statusText: `开启 ${dqPct.toFixed(0)}%`,
      metric: dqFlow.toFixed(0),
      unit: "m³/s",
      openPct: dqPct,
      subLabel: "导流港下泄",
      lon: 120.0781,
      lat: 30.5451,
    },
    {
      name: "洛舍大闸",
      statusText: lsPct > 0 ? `开启 ${lsPct.toFixed(0)}%` : "候潮关闭",
      metric: lsLv.toFixed(2),
      unit: "m",
      openPct: lsPct,
      subLabel: "东泄控制闸",
      lon: 120.032,
      lat: 30.591,
    },
    {
      name: "北湖分洪闸",
      statusText: bhActive ? "分洪开启" : "关闭待命",
      metric: (rtGates.BH?.waterLevelM ?? cockpit.cur("PY").level).toFixed(2),
      unit: "m",
      openPct: bhActive ? 100 : 0,
      subLabel: "6孔分洪口门",
      lon: 119.9502,
      lat: 30.3821,
    },
    {
      name: "南湖分洪闸",
      statusText: nhActive ? "分洪开启" : "关闭待命",
      metric: (rtGates.NH?.waterLevelM ?? cockpit.cur("YH").level).toFixed(2),
      unit: "m",
      openPct: nhActive ? 100 : 0,
      subLabel: "石门进洪涵",
      lon: 119.914,
      lat: 30.268,
    },
  ];
});
</script>
<style scoped>
.assets {
  display: flex;
  flex-direction: column;
  gap: 5px;
  height: 100%;
  overflow-y: auto;
  padding-right: 4px;
}
.assets::-webkit-scrollbar { width: 4px; }
.assets::-webkit-scrollbar-track { background: rgba(6, 24, 36, 0.4); }
.assets::-webkit-scrollbar-thumb { background: rgba(58, 224, 255, 0.32); border-radius: 2px; }
.as {
  width: 100%; text-align: left; padding: 4px 6px 6px; border-radius: 3px;
  border-bottom: 1px dashed rgba(18, 69, 90, 0.5); transition: background 0.16s; flex-shrink: 0;
}
.as:hover { background: rgba(23, 195, 207, 0.1); }
.as:last-child { border-bottom: none; }
.as-h { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12.5px; }
.as-b { display: flex; align-items: center; gap: 8px; margin-top: 2px; }
.as-lv { font-size: 15.5px; color: var(--cyan); min-width: 74px; }
.as-lv i { font-style: normal; font-size: 10px; color: var(--mut2); margin-left: 2px; }
.as-bar { flex: 1; height: 5px; background: rgba(18, 69, 90, 0.5); border-radius: 3px; overflow: hidden; }
.as-bar i { display: block; height: 100%; background: linear-gradient(90deg, var(--deep), var(--aqua)); }
.as-bar i.hot { background: linear-gradient(90deg, var(--amber), var(--red)); }
.as-bar i.det { background: linear-gradient(90deg, #8a5a20, var(--amber)); }
</style>
