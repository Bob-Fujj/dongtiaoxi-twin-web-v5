<template><div ref="el" :style="{ width: '100%', height: fluid ? '100%' : height + 'px' }"></div></template>
<script setup lang="ts">
import { nextTick, onActivated, onMounted, onUnmounted, ref, watch } from "vue";
import { echarts } from "../lib/chartTheme";

const props = withDefaults(defineProps<{ option: any; height?: number; fluid?: boolean }>(), {
  height: 220,
  fluid: false,
});
const emit = defineEmits<{
  (e: "point-click", params: { name: string; dataIndex: number; seriesName?: string }): void;
}>();

const el = ref<HTMLElement>();
let chart: echarts.ECharts | null = null;
let ro: ResizeObserver | null = null;

onMounted(() => {
  chart = echarts.init(el.value!, "twin");
  chart.setOption(props.option);
  chart.on("click", (params: any) => {
    if (params && typeof params.dataIndex === "number") {
      emit("point-click", {
        name: String(params.name ?? ""),
        dataIndex: params.dataIndex,
        seriesName: params.seriesName,
      });
    }
  });
  ro = new ResizeObserver(() => chart?.resize());
  ro.observe(el.value!);
});
onActivated(() => nextTick(() => chart?.resize()));
watch(
  () => props.option,
  (o) => chart?.setOption(o, { notMerge: true, lazyUpdate: true, silent: true }),
);
onUnmounted(() => {
  ro?.disconnect();
  chart?.dispose();
  chart = null;
});
</script>
