import * as echarts from "echarts";

export const HUES = ["#3ae0ff", "#17c3cf", "#ffb454", "#d97bff", "#46e08c", "#4aa3ff", "#ff4d5e", "#e9dcb8"];
echarts.registerTheme("twin", {
  color: HUES,
  backgroundColor: "transparent",
  textStyle: { fontFamily: "Noto Sans CJK SC, Noto Sans SC, sans-serif", color: "#8fb0bd" },
  title: { textStyle: { color: "#eaf6f9", fontSize: 13, fontWeight: 700 }, subtextStyle: { color: "#5d7f8d" } },
  legend: { textStyle: { color: "#8fb0bd", fontSize: 11 }, itemWidth: 14, itemHeight: 8, icon: "roundRect" },
  tooltip: {
    backgroundColor: "rgba(4,18,28,0.94)", borderColor: "#1d6b80", borderWidth: 1,
    textStyle: { color: "#eaf6f9", fontSize: 12 },
    axisPointer: { lineStyle: { color: "#1d6b80" }, crossStyle: { color: "#1d6b80" } },
  },
  categoryAxis: {
    axisLine: { lineStyle: { color: "#12455a" } }, axisTick: { show: false },
    axisLabel: { color: "#5d7f8d", fontSize: 10 }, splitLine: { show: false },
  },
  valueAxis: {
    axisLine: { show: false }, axisTick: { show: false },
    axisLabel: { color: "#5d7f8d", fontSize: 10 },
    splitLine: { lineStyle: { color: "rgba(18,69,90,0.5)", type: "dashed" } },
  },
  line: { smooth: true, symbol: "none", lineStyle: { width: 2 } },
  bar: { itemStyle: { borderRadius: [2, 2, 0, 0] } },
  grid: { left: 8, right: 14, top: 30, bottom: 4, containLabel: true },
});

export function hydroOption(
  series: { name: string; data: number[]; color?: string; dash?: boolean }[],
  x: string[],
  markHour?: number,
  levels?: { name: string; value: number; color: string }[],
  unit = "m",
  decimals = 2,
): echarts.EChartsOption {
  return {
    animation: false,
    tooltip: { trigger: "axis", valueFormatter: (v) => `${Number(v).toFixed(decimals)} ${unit}` },
    legend: { top: 0, right: 2, itemWidth: 14, itemHeight: 8 },
    grid: { left: 10, right: 14, top: 38, bottom: 4, containLabel: true },
    xAxis: { type: "category", data: x, boundaryGap: false },
    yAxis: { type: "value", name: unit, nameGap: 14, nameTextStyle: { color: "#5d7f8d", fontSize: 10, align: "right" }, scale: true },
    series: series.map((s, i) => ({
      name: s.name, type: "line", data: s.data, smooth: true, symbol: "none",
      lineStyle: { width: 2, color: s.color, type: s.dash ? "dashed" : "solid" },
      itemStyle: { color: s.color },
      areaStyle: i === 0 ? {
        color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: (s.color ?? HUES[0]) + "55" }, { offset: 1, color: (s.color ?? HUES[0]) + "00" }]),
      } : undefined,
      markLine: i === 0 ? {
        symbol: "none", silent: true,
        data: [
          ...(levels ?? []).map((l) => ({
            yAxis: l.value, lineStyle: { color: l.color, type: "dashed" as const, width: 1 },
            label: { formatter: l.name, color: l.color, fontSize: 10, position: "insideEndTop" as const },
          })),
          ...(markHour != null ? [{
            xAxis: markHour, lineStyle: { color: "#e9dcb8", width: 1.4 },
            label: { formatter: "此刻", color: "#e9dcb8", fontSize: 10, position: "insideEndTop" as const, align: markHour <= 4 ? "left" as const : "center" as const },
          }] : []),
        ] as any,
      } : undefined,
    })),
  };
}
export function rainOption(x: string[], bars: number[], line?: number[], name = "面雨量"): echarts.EChartsOption {
  return {
    animation: false,
    tooltip: { trigger: "axis" },
    legend: { top: 0, right: 2 },
    grid: { left: 8, right: 14, top: 34, bottom: 4, containLabel: true },
    xAxis: { type: "category", data: x },
    yAxis: { type: "value", name: "mm", nameGap: 10, nameTextStyle: { color: "#5d7f8d", fontSize: 10 } },
    series: [
      { name, type: "bar", data: bars, itemStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: "#3ae0ff" }, { offset: 1, color: "#0b6e80" }]) }, barMaxWidth: 14 },
      ...(line ? [{ name: "累计", type: "line" as const, yAxisIndex: 0, data: line, smooth: true, symbol: "none", lineStyle: { color: "#ffb454", width: 2 }, itemStyle: { color: "#ffb454" } }] : []),
    ],
  };
}
export { echarts };