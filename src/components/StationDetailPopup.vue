<template>
  <div class="sdp" v-if="station || nodeKey">
    <div class="sdp-head">
      <div class="sdp-title">
        <b>{{ displayName }}</b>
        <span class="tag" :class="statusBadge.tone">{{ statusBadge.label }}</span>
      </div>

      <div v-if="showMetricToggle" class="seg sdp-seg">
        <button type="button" :class="{ on: metric === 'primary' }" @click.stop="metric = 'primary'">
          {{ primaryMetricLabel }}
        </button>
        <button type="button" :class="{ on: metric === 'secondary' }" @click.stop="metric = 'secondary'">
          {{ secondaryMetricLabel }}
        </button>
      </div>
    </div>

    <!-- 极简核心态势条：只展示 2~3 个最关键运行指标，其余全部进入下方交互图表 -->
    <div class="sdp-strip">
      <template v-if="kind === 'rain'">
        <div class="kpi">
          <span>8h 实测</span>
          <b class="num cyan">{{ rain8hText }}</b>
        </div>
        <div class="kpi">
          <span>近30日最大</span>
          <b class="num">{{ rainMax30Text }}</b>
        </div>
        <div v-if="station?.county" class="kpi right">
          <span>区县</span>
          <b>{{ station.county }}</b>
        </div>
      </template>

      <template v-else-if="kind === 'plain_gate'">
        <div class="kpi">
          <span>实测水位</span>
          <b class="num cyan">{{ liveWaterLevel != null ? `${liveWaterLevel.toFixed(2)} m` : "平稳" }}</b>
        </div>
        <div class="kpi right">
          <span>闸门开度</span>
          <b class="num">{{ gateOpeningPct.toFixed(0) }}%</b>
        </div>
      </template>

      <template v-else-if="kind === 'detention'">
        <div class="kpi">
          <span>此刻蓄洪</span>
          <b class="num cyan">{{ curDetVol.toFixed(0) }} 万m³</b>
        </div>
        <div class="kpi">
          <span>过程最大</span>
          <b class="num">{{ peakDetVol.toFixed(0) }} 万m³</b>
        </div>
        <div class="kpi bar-kpi" :title="`已用库容 ${peakDetVol.toFixed(0)} / ${detCap} 万m³`">
          <span>容积占比 {{ detPct.toFixed(0) }}%</span>
          <div class="mini-bar"><i :style="{ width: `${Math.min(100, detPct)}%` }"></i></div>
        </div>
      </template>

      <template v-else>
        <div class="kpi">
          <span>{{ curTimeLabel }}</span>
          <b class="num cyan">{{ curPrimaryValText }}</b>
        </div>
        <div class="kpi">
          <span>过程峰值</span>
          <b class="num" :style="{ color: peakColor }">{{ peakPrimaryValText }}</b>
          <em
            v-if="showDispatchDelta && Math.abs(peakDelta) >= (metric === 'primary' ? 0.01 : 0.5)"
            class="dl num"
            :class="peakDelta < 0 ? 'good' : 'warn'"
          >
            {{ peakDelta < 0 ? `▼${Math.abs(peakDelta).toFixed(metricDecimals)}` : `▲${peakDelta.toFixed(metricDecimals)}` }}
          </em>
        </div>
        <div
          v-if="kind === 'reservoir' && rsvStoragePct != null"
          class="kpi bar-kpi"
          :title="`实测库容 ${rsvStorageWm3?.toFixed(0) ?? '-'} / 设计 ${rsvCapWm3?.toFixed(0) ?? '-'} 万m³`"
        >
          <span>库容 {{ rsvStoragePct.toFixed(0) }}%</span>
          <div class="mini-bar"><i :style="{ width: `${Math.min(100, rsvStoragePct)}%` }"></i></div>
        </div>
        <div v-else-if="kind === 'control_gate'" class="kpi right">
          <span>开度</span>
          <b class="num">{{ gateOpeningPct.toFixed(0) }}%</b>
        </div>
      </template>
    </div>

    <!-- 交互式图表主区：阈值标线与悬浮读数全部在图内呈现 -->
    <div v-if="hasChart" class="sdp-chart">
      <HydroChart :key="renderTick" :option="chartOpt" :height="chartHeight" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import HydroChart from "./HydroChart.vue";
import { echarts, HUES } from "../lib/chartTheme";
import { KEY_SECTIONS, NODE_NAME, RSV_FL } from "../lib/sim";
import { useSim } from "../stores/sim";
import { useCockpit } from "../stores/cockpit";
import { useDataV4 } from "../stores/dataV4";
import type { CompareSchemeEntry, NodeKey, StationProps } from "../lib/types";

const RSV_NORMAL: Partial<Record<NodeKey, number>> = {
  QS: 23.16,
  STZ: 143.0,
  SL: 73.69,
  DHK: 52.0,
};
const RSV_CAP: Partial<Record<NodeKey, number>> = {
  QS: 21500,
  STZ: 3060,
  SL: 1620,
  DHK: 11260,
};

const props = withDefaults(
  defineProps<{
    station?: StationProps | null;
    nodeKey?: NodeKey | null;
    source?: "cockpit" | "workspace";
    contextMode?: "cockpit" | "live" | "warning" | "dispatch" | "history";
    compareEntries?: CompareSchemeEntry[];
    rainNow?: Record<string, number>;
    rainHistory?: Record<string, [string, number][]>;
    realtimeStations?: Record<string, any>;
    initialMetric?: "level" | "flow";
    renderTick?: number;
  }>(),
  {
    station: null,
    nodeKey: null,
    source: "workspace",
    contextMode: "live",
    compareEntries: () => [],
    rainNow: () => ({}),
    rainHistory: () => ({}),
    realtimeStations: () => ({}),
    initialMetric: "level",
    renderTick: 0,
  },
);

const sim = useSim();
const cockpit = useCockpit();
const dataV4 = useDataV4();
const srcSim = computed(() => (props.source === "cockpit" ? cockpit : sim));

const metric = ref<"primary" | "secondary">(props.initialMetric === "flow" ? "secondary" : "primary");

watch(
  () => [props.station?.code, props.nodeKey, props.initialMetric],
  () => {
    metric.value = props.initialMetric === "flow" ? "secondary" : "primary";
  },
);

const resolvedNode = computed<NodeKey | null>(() => {
  if (props.nodeKey) return props.nodeKey;
  const s = props.station;
  if (!s) return null;
  const rawNode = (s as any).node as NodeKey | undefined;
  if (rawNode && NODE_NAME[rawNode]) return rawNode;
  const n = s.name || "";
  if (n.includes("瓶窑")) return "PY";
  if (n.includes("余杭") && !n.includes("塘")) return "YH";
  if (n.includes("德清大闸") || n.includes("洛舍")) return "DQ";
  if (n.includes("德清交界")) return "DQJ";
  if (n.includes("长乐")) return "CL";
  if (n.includes("潘板")) return "PB";
  if (n.includes("汪家埠")) return "WJB";
  if (n.includes("庄村")) return "ZC";
  if (n.includes("何家陡门")) return "HJ";
  if (n.includes("杭长桥")) return "OUT";
  if (n.includes("青山水库") || s.code === "63000600") return "QS";
  if (n.includes("水涛庄")) return "STZ";
  if (n.includes("四岭")) return "SL";
  if (n.includes("对河口")) return "DHK";
  if (n.includes("北湖")) return "BH";
  if (n.includes("南湖")) return "NH";
  return null;
});

type PopupKind = "rain" | "reservoir" | "detention" | "control_gate" | "plain_gate" | "hydro";

const kind = computed<PopupKind>(() => {
  if (props.station?.type === "rain") return "rain";
  const nk = resolvedNode.value;
  if (nk && ["QS", "SL", "STZ", "DHK"].includes(nk)) return "reservoir";
  if (nk === "BH" || nk === "NH") return "detention";
  if (nk === "DQ" || nk === "ZC") return "control_gate";
  if (props.station?.type === "gate" && !nk) return "plain_gate";
  return "hydro";
});

const displayName = computed(() => {
  if (props.station?.name) return props.station.name;
  if (resolvedNode.value) return NODE_NAME[resolvedNode.value];
  return "测站详情";
});

const showMetricToggle = computed(() =>
  kind.value === "reservoir" ||
  kind.value === "hydro" ||
  kind.value === "detention" ||
  kind.value === "control_gate",
);

const primaryMetricLabel = computed(() => (kind.value === "detention" ? "蓄洪 万m³" : "水位 m"));
const secondaryMetricLabel = computed(() =>
  kind.value === "reservoir" ? "出库 m³/s" : kind.value === "detention" ? "分洪 m³/s" : "流量 m³/s",
);
const metricUnit = computed(() => {
  if (kind.value === "detention") return metric.value === "primary" ? "万m³" : "m³/s";
  return metric.value === "primary" ? "m" : "m³/s";
});
const metricDecimals = computed(() => {
  if (kind.value === "detention") return metric.value === "primary" ? 0 : 1;
  return metric.value === "primary" ? 2 : 1;
});

// 实时数据提取
const liveWaterLevel = computed<number | null>(() => {
  const s = props.station;
  const nk = resolvedNode.value;
  const rt = dataV4.realtime;
  if (nk && rt) {
    if (rt.reservoirs[nk]?.waterLevelM != null) return rt.reservoirs[nk].waterLevelM;
    if (rt.sections[nk]?.waterLevelM != null) return rt.sections[nk].waterLevelM;
    if (rt.gates[nk]?.waterLevelM != null) return rt.gates[nk].waterLevelM;
  }
  if (s && props.realtimeStations[s.code]?.sw != null) return Number(props.realtimeStations[s.code].sw);
  if (s && rt?.gates) {
    const g = Object.values(rt.gates).find((x) => x.name === s.name);
    if (g?.waterLevelM != null) return g.waterLevelM;
  }
  return null;
});

const rsvStorageWm3 = computed<number | null>(() => {
  const nk = resolvedNode.value;
  if (!nk || kind.value !== "reservoir") return null;
  const st = dataV4.realtime?.reservoirs[nk]?.storageWm3;
  if (st != null) return st;
  const rt = props.station ? props.realtimeStations[props.station.code] : null;
  if (rt?.kr != null) return Number(rt.kr) * 100;
  return null;
});

const rsvCapWm3 = computed<number | null>(() => {
  if (props.station?.capacity != null) return props.station.capacity;
  const nk = resolvedNode.value;
  return nk ? (RSV_CAP[nk] ?? null) : null;
});

const rsvStoragePct = computed<number | null>(() => {
  if (rsvStorageWm3.value == null || !rsvCapWm3.value) return null;
  return (rsvStorageWm3.value / rsvCapWm3.value) * 100;
});

const gateOpeningPct = computed<number>(() => {
  const nk = resolvedNode.value;
  if (nk === "DQ") return Math.round((sim.params.dqGate ?? 0.6) * 100);
  const rt = dataV4.realtime?.gates;
  if (nk && rt?.[nk]?.openingPct != null) return rt[nk].openingPct;
  if (props.station && rt) {
    const g = Object.values(rt).find((x) => x.name === props.station!.name);
    if (g?.openingPct != null) return g.openingPct;
  }
  return 0;
});

// 过程序列读取
const activeSeriesArr = computed<number[]>(() => {
  const nk = resolvedNode.value;
  const r = srcSim.value.result;
  if (!nk || !r?.series[nk]) return [];
  const ser = r.series[nk];
  if (kind.value === "detention") {
    return metric.value === "primary" ? (ser.vol ?? []) : ser.flow;
  }
  return metric.value === "primary" ? ser.level : ser.flow;
});

const baseSeriesArr = computed<number[]>(() => {
  const nk = resolvedNode.value;
  const r = srcSim.value.result;
  if (!nk || !r?.baseSeries[nk]) return activeSeriesArr.value;
  const ser = r.baseSeries[nk];
  if (kind.value === "detention") {
    return metric.value === "primary" ? (ser.vol ?? []) : ser.flow;
  }
  return metric.value === "primary" ? ser.level : ser.flow;
});

const curHourVal = computed<number>(() => {
  const nk = resolvedNode.value;
  if (!nk) return 0;
  const c = srcSim.value.cur(nk);
  if (kind.value === "detention") {
    return metric.value === "primary" ? c.vol : c.flow;
  }
  return metric.value === "primary" ? c.level : c.flow;
});

const peakVal = computed<number>(() => (activeSeriesArr.value.length ? Math.max(...activeSeriesArr.value) : 0));
const basePeakVal = computed<number>(() => (baseSeriesArr.value.length ? Math.max(...baseSeriesArr.value) : peakVal.value));
const peakDelta = computed<number>(() => peakVal.value - basePeakVal.value);

const showDispatchDelta = computed(
  () =>
    (props.contextMode === "dispatch" || props.contextMode === "history") &&
    props.source === "workspace" &&
    !sim.isBaselineOnly &&
    props.compareEntries.length < 2,
);

const curTimeLabel = computed(() => {
  const h = Math.round(srcSim.value.hour);
  return h === 0 && props.contextMode !== "history" ? "实时水位" : `T+${h}h`;
});

const curPrimaryValText = computed(() => `${curHourVal.value.toFixed(metricDecimals.value)} ${metricUnit.value}`);
const peakPrimaryValText = computed(() => `${peakVal.value.toFixed(metricDecimals.value)} ${metricUnit.value}`);

// 滞洪区专用
const detCap = computed(() => (resolvedNode.value === "BH" ? 2050 : 2413));
const curDetVol = computed(() => (resolvedNode.value ? srcSim.value.cur(resolvedNode.value).vol : 0));
const peakDetVol = computed(() => {
  const nk = resolvedNode.value;
  const arr = nk ? (srcSim.value.result?.series[nk]?.vol ?? [0]) : [0];
  return Math.max(...arr);
});
const detPct = computed(() => (detCap.value > 0 ? (peakDetVol.value / detCap.value) * 100 : 0));

// 雨量站专用
const rainHistArr = computed(() => {
  const code = props.station?.code;
  if (!code) return [];
  return (props.rainHistory[code] ?? []).slice(-30);
});
const rain8hText = computed(() => {
  const code = props.station?.code;
  const v = code ? props.rainNow[code] : null;
  return v != null && Number.isFinite(v) ? `${v.toFixed(1)} mm` : "0.0 mm";
});
const rainMax30Text = computed(() => {
  if (!rainHistArr.value.length) return "0.0 mm";
  return `${Math.max(...rainHistArr.value.map((x) => x[1])).toFixed(1)} mm`;
});

// 历史实测洪峰（仅历史复盘模式下展示于瓶窑等有实测峰值断面）
const histObservedPeak = computed<number | null>(() => {
  if (props.contextMode !== "history" || !sim.isHistorical) return null;
  const nk = resolvedNode.value;
  if (!nk) return null;
  const ev = dataV4.historicalCatalog?.items.find((e) => e.eventId === sim.scenarioId);
  const obs = ev?.observedPeaks?.[nk]?.peakLevelM;
  if (obs != null) return obs;
  if (nk === "PY" && sim.scenario.target) return sim.scenario.target;
  return null;
});

const statusBadge = computed<{ label: string; tone: string }>(() => {
  if (kind.value === "rain") return { label: "雨量站", tone: "cyan" };
  if (kind.value === "plain_gate") {
    return gateOpeningPct.value > 0
      ? { label: `开启 ${gateOpeningPct.value.toFixed(0)}%`, tone: "cyan" }
      : { label: "关闭待命", tone: "mut" };
  }
  const nk = resolvedNode.value;
  if (kind.value === "detention") {
    return peakDetVol.value > 10 ? { label: "分洪蓄滞", tone: "amber" } : { label: "待命", tone: "green" };
  }
  if (kind.value === "reservoir" && nk) {
    const fl = RSV_FL[nk];
    const lvPeak = Math.max(...(srcSim.value.result?.series[nk]?.level ?? [0]));
    if (fl != null && lvPeak > fl + 0.05) {
      return { label: `超汛限 +${(lvPeak - fl).toFixed(2)}m`, tone: "amber" };
    }
    return { label: "汛限以下", tone: "green" };
  }
  const sec = KEY_SECTIONS.find((s) => s.key === nk);
  if (sec && nk) {
    const lvPeak = Math.max(...(srcSim.value.result?.series[nk]?.level ?? [0]));
    if (lvPeak > sec.guar) return { label: `超保证 +${(lvPeak - sec.guar).toFixed(2)}m`, tone: "red" };
    if (lvPeak > sec.warn) return { label: `超警戒 +${(lvPeak - sec.warn).toFixed(2)}m`, tone: "amber" };
    return { label: "安全可控", tone: "green" };
  }
  return { label: "水文测站", tone: "cyan" };
});

const peakColor = computed(() => {
  if (metric.value !== "primary") return "var(--cyan)";
  const t = statusBadge.value.tone;
  if (t === "red") return "var(--red)";
  if (t === "amber") return "var(--amber)";
  return "var(--green)";
});

const hasChart = computed(() => {
  if (kind.value === "plain_gate") return false;
  if (kind.value === "rain") return rainHistArr.value.length > 0;
  return activeSeriesArr.value.length > 0;
});

const chartHeight = computed(() => (kind.value === "rain" ? 148 : 172));

const chartOpt = computed<echarts.EChartsOption>(() => {
  // 1) 雨量站 30 日柱状图
  if (kind.value === "rain") {
    const xs = rainHistArr.value.map((x) => x[0].slice(5));
    const ys = rainHistArr.value.map((x) => x[1]);
    return {
      animation: false,
      tooltip: {
        trigger: "axis",
        valueFormatter: (v: any) => `${Number(v).toFixed(1)} mm`,
      },
      grid: { left: 8, right: 10, top: 22, bottom: 4, containLabel: true },
      xAxis: { type: "category", data: xs, axisLabel: { fontSize: 10, color: "#628796" } },
      yAxis: { type: "value", name: "mm", nameGap: 6, nameTextStyle: { fontSize: 10, color: "#5d7f8d" } },
      series: [
        {
          name: "日雨量",
          type: "bar",
          data: ys,
          barMaxWidth: 10,
          itemStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: "#3ae0ff" },
              { offset: 1, color: "#0b6e80" },
            ]),
          },
        },
      ],
    };
  }

  // 2) 水库 / 断面 / 闸门 / 滞洪区 交互式过程线
  const nk = resolvedNode.value;
  if (!nk) return {};
  const arr = activeSeriesArr.value;
  const labels = arr.map((_, i) => (i === 0 ? "T0" : `T+${i}h`));
  const isLv = metric.value === "primary" && kind.value !== "detention";

  // 图内特征水位标线（取代文字行）
  const markLines: any[] = [];
  if (isLv) {
    const sec = KEY_SECTIONS.find((x) => x.key === nk);
    const fl = RSV_FL[nk];
    const norm = RSV_NORMAL[nk];
    if (sec) {
      markLines.push({
        yAxis: sec.warn,
        lineStyle: { color: "#ffb454", type: "dashed", width: 1.1 },
        label: { formatter: `警戒 ${sec.warn.toFixed(2)}`, color: "#ffb454", fontSize: 10, position: "insideEndTop" },
      });
      markLines.push({
        yAxis: sec.guar,
        lineStyle: { color: "#ff4d5e", type: "dashed", width: 1.1 },
        label: { formatter: `保证 ${sec.guar.toFixed(2)}`, color: "#ff4d5e", fontSize: 10, position: "insideEndTop" },
      });
    } else if (fl != null) {
      markLines.push({
        yAxis: fl,
        lineStyle: { color: "#ffb454", type: "dashed", width: 1.2 },
        label: { formatter: `汛限 ${fl.toFixed(2)}`, color: "#ffb454", fontSize: 10, position: "insideEndTop" },
      });
      if (norm != null && Math.abs(norm - fl) > 0.3) {
        markLines.push({
          yAxis: norm,
          lineStyle: { color: "#17c3cf", type: "dotted", width: 1 },
          label: { formatter: `正常 ${norm.toFixed(2)}`, color: "#8fb0bd", fontSize: 9.5, position: "insideStartBottom" },
        });
      }
    }
    if (histObservedPeak.value != null) {
      markLines.push({
        yAxis: histObservedPeak.value,
        lineStyle: { color: "#d97bff", type: "dashed", width: 1.2 },
        label: {
          formatter: `实测峰 ${histObservedPeak.value.toFixed(2)}`,
          color: "#d97bff",
          fontSize: 10,
          position: "insideStartTop",
        },
      });
    }
  } else if (kind.value === "detention" && metric.value === "primary" && peakDetVol.value > detCap.value * 0.4) {
    markLines.push({
      yAxis: detCap.value,
      lineStyle: { color: "#ff4d5e", type: "dashed", width: 1 },
      label: { formatter: `设计库容 ${detCap.value}`, color: "#ff4d5e", fontSize: 10, position: "insideEndTop" },
    });
  }

  // 当前时刻游标线
  const markHour = Math.min(arr.length - 1, Math.max(0, srcSim.value.hourInt));
  markLines.push({
    xAxis: markHour,
    lineStyle: { color: "#e9dcb8", width: 1.3 },
    label: {
      formatter: `T+${markHour}h`,
      color: "#e9dcb8",
      fontSize: 9.5,
      position: "insideEndTop",
      align: markHour <= 3 ? "left" : "center",
    },
  });

  // 实测 T0 锚点标点（不单独占文字行，直接在图上和悬浮显示）
  const markPoint =
    isLv && liveWaterLevel.value != null && props.contextMode !== "history"
      ? {
          symbol: "circle",
          symbolSize: 7,
          itemStyle: { color: "#46e08c", borderColor: "#04121d", borderWidth: 1.5 },
          label: {
            show: true,
            formatter: `实测 ${liveWaterLevel.value.toFixed(2)}`,
            position: "right" as const,
            color: "#46e08c",
            fontSize: 9.5,
          },
          data: [{ coord: [0, liveWaterLevel.value], name: "实测水位" }],
        }
      : undefined;

  // 多方案对比叠绘 vs 常规/基线对比 vs 单曲线
  const lines: { name: string; data: number[]; color: string; dash?: boolean }[] = [];
  if (props.compareEntries.length >= 2 && (props.contextMode === "dispatch" || props.contextMode === "history")) {
    for (const entry of props.compareEntries) {
      const s = entry.result.series[nk];
      if (!s) continue;
      const d =
        kind.value === "detention"
          ? metric.value === "primary"
            ? (s.vol ?? [])
            : s.flow
          : metric.value === "primary"
            ? s.level
            : s.flow;
      lines.push({ name: entry.name, data: d, color: entry.color });
    }
  } else if (showDispatchDelta.value) {
    lines.push(
      { name: sim.schemeName, data: arr, color: HUES[0] },
      { name: "调令调度", data: baseSeriesArr.value, color: "#ffb454", dash: true },
    );
  } else {
    const lbl = kind.value === "detention" ? (metric.value === "primary" ? "累计蓄洪" : "分洪流量") : isLv ? "水位过程" : "流量过程";
    lines.push({ name: lbl, data: arr, color: HUES[0] });
  }

  return {
    animation: false,
    tooltip: {
      trigger: "axis",
      valueFormatter: (v: any) => `${Number(v).toFixed(metricDecimals.value)} ${metricUnit.value}`,
    },
    legend: {
      show: lines.length > 1,
      top: 0,
      right: 2,
      itemWidth: 12,
      itemHeight: 7,
      textStyle: { fontSize: 10, color: "#8fb0bd" },
    },
    grid: { left: 8, right: 12, top: lines.length > 1 ? 30 : 24, bottom: 4, containLabel: true },
    xAxis: { type: "category", data: labels, boundaryGap: false, axisLabel: { fontSize: 10 } },
    yAxis: {
      type: "value",
      name: metricUnit.value,
      nameGap: 8,
      nameTextStyle: { color: "#5d7f8d", fontSize: 10 },
      scale: true,
    },
    series: lines.map((ln, idx) => ({
      name: ln.name,
      type: "line",
      data: ln.data,
      smooth: true,
      symbol: "none",
      lineStyle: { width: idx === 0 ? 2.1 : 1.7, color: ln.color, type: ln.dash ? "dashed" : "solid" },
      itemStyle: { color: ln.color },
      areaStyle:
        idx === 0 && lines.length <= 2
          ? {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: `${ln.color}44` },
                { offset: 1, color: `${ln.color}00` },
              ]),
            }
          : undefined,
      markLine: idx === 0 ? { symbol: "none", silent: true, data: markLines } : undefined,
      markPoint: idx === 0 ? markPoint : undefined,
    })),
  };
});
</script>

<style scoped>
.sdp {
  width: 348px;
  font-family: var(--font-cjk);
  color: var(--ink);
}
.sdp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-right: 20px;
  margin-bottom: 6px;
}
.sdp-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.sdp-title b {
  font-size: 13.5px;
  color: #eaf6f9;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sdp-seg button {
  padding: 2px 7px;
  font-size: 10.5px;
}
.sdp-strip {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 5px 8px;
  margin-bottom: 6px;
  border-radius: 3px;
  background: rgba(6, 28, 42, 0.72);
  border: 1px solid rgba(23, 195, 207, 0.22);
}
.kpi {
  display: flex;
  align-items: baseline;
  gap: 5px;
  font-size: 11px;
  color: var(--mut);
  white-space: nowrap;
}
.kpi b {
  font-size: 13.5px;
  color: var(--ink);
}
.kpi b.cyan {
  color: var(--cyan);
}
.kpi.right {
  margin-left: auto;
}
.dl {
  font-style: normal;
  font-size: 10.5px;
  font-weight: 700;
  padding: 0 4px;
  border-radius: 2px;
}
.dl.good {
  color: var(--green);
  background: rgba(70, 224, 140, 0.16);
}
.dl.warn {
  color: var(--amber);
  background: rgba(255, 180, 84, 0.16);
}
.bar-kpi {
  margin-left: auto;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
  min-width: 78px;
  cursor: help;
}
.bar-kpi span {
  font-size: 10px;
  color: var(--mut);
}
.mini-bar {
  width: 78px;
  height: 5px;
  border-radius: 3px;
  background: rgba(18, 69, 90, 0.65);
  overflow: hidden;
}
.mini-bar i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--aqua), var(--cyan));
}
.sdp-chart {
  width: 100%;
}
</style>
