import { echarts } from "./chartTheme";
import { KEY_SECTIONS } from "./sim";
import type { NodeKey, SimResult } from "./types";

export interface RiverProfileStation {
  key: NodeKey;
  shortName: string;
  km: number;
  bedM: number;
}

export interface RiverProfileDef {
  id: "south_main" | "north_main" | "middle_main";
  name: string;
  upstreamReservoir: { key: "QS" | "SL" | "STZ"; name: string; floodLimit: number };
  stations: RiverProfileStation[];
}

export const RIVER_PROFILES: RiverProfileDef[] = [
  {
    id: "south_main",
    name: "南苕溪—东苕溪干流",
    upstreamReservoir: { key: "QS", name: "青山水库", floodLimit: 25.0 },
    stations: [
      { key: "WJB", shortName: "汪家埠", km: 0, bedM: 2.6 },
      { key: "YH", shortName: "余杭", km: 6.2, bedM: 2.1 },
      { key: "HJ", shortName: "何家陡门", km: 14.5, bedM: 0.9 },
      { key: "PY", shortName: "瓶窑", km: 21.0, bedM: 0.6 },
      { key: "DQJ", shortName: "德清交界", km: 34.8, bedM: 0.2 },
      { key: "DQ", shortName: "德清大闸", km: 42.5, bedM: -0.2 },
      { key: "OUT", shortName: "杭长桥", km: 66.0, bedM: -0.5 },
    ],
  },
  {
    id: "north_main",
    name: "北苕溪—干流",
    upstreamReservoir: { key: "SL", name: "四岭水库", floodLimit: 72.21 },
    stations: [
      { key: "PB", shortName: "潘板", km: 0, bedM: 2.8 },
      { key: "ZC", shortName: "庄村", km: 7.4, bedM: 1.5 },
      { key: "PY", shortName: "瓶窑", km: 12.2, bedM: 0.6 },
      { key: "DQJ", shortName: "德清交界", km: 26.0, bedM: 0.2 },
      { key: "DQ", shortName: "德清大闸", km: 33.7, bedM: -0.2 },
    ],
  },
  {
    id: "middle_main",
    name: "中苕溪—干流",
    upstreamReservoir: { key: "STZ", name: "水涛庄水库", floodLimit: 141.17 },
    stations: [
      { key: "CL", shortName: "长乐", km: 0, bedM: 2.5 },
      { key: "HJ", shortName: "何家陡门", km: 10.6, bedM: 0.9 },
      { key: "PY", shortName: "瓶窑", km: 17.1, bedM: 0.6 },
      { key: "DQJ", shortName: "德清交界", km: 30.9, bedM: 0.2 },
      { key: "DQ", shortName: "德清大闸", km: 38.6, bedM: -0.2 },
    ],
  },
];

export function getRiverProfile(id: string): RiverProfileDef {
  return RIVER_PROFILES.find((r) => r.id === id) ?? RIVER_PROFILES[0];
}

export function buildRiverProfileOption(opts: {
  profile: RiverProfileDef;
  result: SimResult | null;
  hour: number;
  useBaseSeries?: boolean;
  selectedNode?: NodeKey | null;
}): echarts.EChartsOption {
  const { profile, result, hour, useBaseSeries = false, selectedNode } = opts;
  const srcSeries = useBaseSeries ? result?.baseSeries : result?.series;
  const hIdx = Math.max(0, Math.floor(hour));
  const hNext = hIdx + 1;
  const frac = Math.max(0, Math.min(1, hour - hIdx));

  const xLabels = profile.stations.map((s) => s.shortName);
  const bedVals = profile.stations.map((s) => s.bedM);
  const warnVals: number[] = [];
  const guarVals: number[] = [];
  const curVals: number[] = [];
  const peakVals: number[] = [];
  const curFlows: number[] = [];

  for (const st of profile.stations) {
    const sec = KEY_SECTIONS.find((x) => x.key === st.key);
    const warn = sec?.warn ?? 5.5;
    const guar = sec?.guar ?? 6.5;
    warnVals.push(warn);
    guarVals.push(guar);

    const lvArr = srcSeries?.[st.key]?.level ?? [st.bedM + 1.2];
    const flArr = srcSeries?.[st.key]?.flow ?? [0];
    const i0 = Math.min(lvArr.length - 1, hIdx);
    const i1 = Math.min(lvArr.length - 1, hNext);
    const curLv = lvArr[i0] + (lvArr[i1] - lvArr[i0]) * frac;
    const curFl = flArr[i0] + (flArr[i1] - flArr[i0]) * frac;
    curVals.push(+curLv.toFixed(2));
    peakVals.push(+Math.max(...lvArr).toFixed(2));
    curFlows.push(+curFl.toFixed(1));
  }

  const allY = [...bedVals, ...curVals, ...peakVals, ...warnVals, ...guarVals];
  const yMin = Math.floor(Math.min(...allY) - 0.5);
  const yMax = Math.ceil(Math.max(...allY) + 0.6);

  const curPoints = curVals.map((v, idx) => {
    const st = profile.stations[idx];
    const isSel = st.key === selectedNode;
    const overGuar = v > guarVals[idx];
    const overWarn = v > warnVals[idx];
    const col = overGuar ? "#ff4d5e" : overWarn ? "#ffb454" : "#3ae0ff";
    return {
      value: v,
      symbol: "circle",
      symbolSize: isSel ? 9 : overGuar || overWarn ? 7 : 5,
      itemStyle: {
        color: col,
        borderColor: isSel ? "#ffffff" : "#031522",
        borderWidth: isSel ? 2 : 1.2,
      },
    };
  });

  return {
    animation: false,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "line", lineStyle: { color: "rgba(58,224,255,0.45)", type: "dashed" } },
      formatter: (params: any) => {
        const list = Array.isArray(params) ? params : [params];
        const idx = list[0]?.dataIndex ?? 0;
        const st = profile.stations[idx];
        if (!st) return "";
        const cur = curVals[idx];
        const pk = peakVals[idx];
        const w = warnVals[idx];
        const g = guarVals[idx];
        const fl = curFlows[idx];
        const diffW = cur - w;
        const statusTxt =
          cur > g
            ? `<span style="color:#ff4d5e;font-weight:700">超保证 +${(cur - g).toFixed(2)}m</span>`
            : cur > w
              ? `<span style="color:#ffb454;font-weight:700">超警戒 +${diffW.toFixed(2)}m</span>`
              : `<span style="color:#46e08c">距警戒 ${Math.abs(diffW).toFixed(2)}m</span>`;
        return [
          `<div style="font-weight:700;color:#eaf6f9;margin-bottom:4px">${st.shortName}站 <span style="color:#628796;font-weight:400;font-size:11px">(${st.km.toFixed(1)} km)</span></div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px"><span>T+${hour.toFixed(0)}h 水位</span><b style="color:#3ae0ff">${cur.toFixed(2)} m</b></div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px"><span>过程峰值</span><b style="color:#eaf6f9">${pk.toFixed(2)} m</b></div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px"><span>断面流量</span><b>${fl.toFixed(1)} m³/s</b></div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px"><span>警戒 / 保证</span><span>${w.toFixed(2)} / ${g.toFixed(2)} m</span></div>`,
          `<div style="margin-top:3px;border-top:1px dashed rgba(29,107,128,0.6);padding-top:3px">${statusTxt}</div>`,
        ].join("");
      },
    },
    legend: {
      top: 0,
      right: 2,
      itemWidth: 12,
      itemHeight: 7,
      textStyle: { fontSize: 10, color: "#8fb0bd" },
      data: ["当前水面", "过程峰值", "警戒水位", "保证水位"],
    },
    grid: { left: 8, right: 12, top: 30, bottom: 4, containLabel: true },
    xAxis: {
      type: "category",
      data: xLabels,
      boundaryGap: false,
      axisLabel: { color: "#8fb0bd", fontSize: 10.5, interval: 0 },
    },
    yAxis: {
      type: "value",
      name: "水位(m)",
      nameGap: 8,
      nameTextStyle: { color: "#5d7f8d", fontSize: 10 },
      min: yMin,
      max: yMax,
    },
    series: [
      {
        name: "当前水面",
        type: "line",
        data: curPoints,
        smooth: 0.28,
        z: 4,
        lineStyle: { width: 2.2, color: "#3ae0ff" },
        itemStyle: { color: "#3ae0ff" },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: "rgba(58, 224, 255, 0.36)" },
            { offset: 1, color: "rgba(11, 110, 128, 0.06)" },
          ]),
        },
      },
      {
        name: "过程峰值",
        type: "line",
        data: peakVals,
        smooth: 0.28,
        symbol: "none",
        z: 3,
        lineStyle: { width: 1.5, color: "#d97bff", type: "dashed" },
        itemStyle: { color: "#d97bff" },
      },
      {
        name: "警戒水位",
        type: "line",
        data: warnVals,
        smooth: false,
        symbol: "none",
        z: 2,
        lineStyle: { width: 1.2, color: "#ffb454", type: "dashed" },
        itemStyle: { color: "#ffb454" },
      },
      {
        name: "保证水位",
        type: "line",
        data: guarVals,
        smooth: false,
        symbol: "none",
        z: 2,
        lineStyle: { width: 1.2, color: "#ff4d5e", type: "dashed" },
        itemStyle: { color: "#ff4d5e" },
      },
      {
        name: "河床参考",
        type: "line",
        data: bedVals,
        smooth: 0.25,
        symbol: "none",
        silent: true,
        z: 5,
        lineStyle: { width: 1.2, color: "#365463" },
        areaStyle: { color: "rgba(16, 38, 52, 0.88)", origin: "start" },
      },
    ],
  };
}
