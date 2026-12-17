<template>
  <div class="ihud panel" :class="{ fold }">
    <div class="ih-head" @click="fold = !fold">
      <span class="bar"></span>
      <b>{{ hasRealRaster ? "淹没演进" : "淹没预估" }}</b>
      <div v-if="hasRealRaster && !fold" class="seg ih-seg" @click.stop>
        <button v-if="native" :class="{ on: modelValue === 'all' }" @click="emit('update:modelValue', 'all')">全域水深</button>
        <button :class="{ on: modelValue === 'hourly' }" @click="emit('update:modelValue', 'hourly')">{{ native ? '漫滩淹没' : '逐时水深' }}</button>
        <button :class="{ on: modelValue === 'hmax' }" @click="emit('update:modelValue', 'hmax')">最大包络</button>
      </div>
      <span class="lab ih-fold">{{ fold ? "展开" : "收起" }}</span>
    </div>

    <div v-if="!fold" class="ih-body">
      <template v-if="hasRealRaster">
        <div v-if="modelValue !== 'hmax' && !frame && (stats?.hourlyFrames?.length || native)" class="ih-safe">
          <span v-if="hour < (stats?.hourlyFrames?.[0]?.hour ?? 1)">首帧为 T+{{ stats?.hourlyFrames?.[0]?.hour ?? 1 }}h，当前尚无水深快照</span>
          <span v-else>正在加载水深数据…</span>
          <button v-if="peakAreaKm2 > 0" class="ih-jump" @click="emit('seekPeak', peakHour)">跳至最大面积 T+{{ peakHour }}h →</button>
        </div>
        <div v-else-if="hasOverbankFlood" class="ih-kpis">
          <div class="ih-k">
            <span class="lab">{{ modelValue === "hmax" ? "包络总淹没" : `T+${frame?.hour}h ${modelValue === 'all' ? '有水' : '漫滩'}面积` }}</span>
            <b class="num" style="color: var(--cyan)">
              {{ displayAreaKm2.toFixed(2) }}<i>km²</i>
            </b>
            <small v-if="modelValue === 'hourly' && stats">峰值 {{ peakAreaKm2.toFixed(2) }} km² @T+{{ peakHour }}h</small>
            <small v-else-if="modelValue === 'hmax' && stats">峰值 @T+{{ peakHour }}h</small>
          </div>
          <div class="ih-k">
            <span class="lab">{{ modelValue === "hmax" ? "全过程极值水深" : `T+${frame?.hour}h 最大水深` }}</span>
            <b class="num" :style="{ color: displayMaxDepthM >= 1.5 ? '#c026d3' : 'var(--amber)' }">
              {{ displayMaxDepthM.toFixed(2) }}<i>m</i>
            </b>
            <small>{{ modelValue === "all" ? "有水" : "淹没" }}单元 {{ displayWetCells.toLocaleString() }}</small>
          </div>
          <div class="ih-k">
            <span class="lab">南北湖蓄洪体积</span>
            <b class="num" style="color: var(--aqua)">
              {{ displayDetentionWm3.toFixed(0) }}<i>万m³</i>
            </b>
            <button
              v-if="modelValue === 'hourly' && peakAreaKm2 > 0"
              class="ih-jump"
              title="将时间轴定位至漫滩最大时刻"
              @click="emit('seekPeak', peakHour)"
            >
              跳至最大面积 T+{{ peakHour }}h →
            </button>
            <small v-else>南湖 {{ (nativeStat?.nhVolumeWm3 ?? stats?.maxNhVolumeWm3 ?? 0).toFixed(0) }} / 北湖 {{ (nativeStat?.bhVolumeWm3 ?? stats?.maxBhVolumeWm3 ?? 0).toFixed(0) }}</small>
          </div>
        </div>

        <div v-else class="ih-safe">
          <span class="ih-safe-dot"></span>
          <div>
            <b>全程河槽内行洪 · 无漫滩淹没（0.00 km²）</b>
          </div>
        </div>

        <div class="ih-scale">
          <div class="ih-scale-top">
            <span class="lab">淹没水深分级 (m)</span>
          </div>
          <div class="ih-bins">
            <div v-for="b in DEPTH_BINS" :key="b.label" class="ih-bin">
              <i :style="{ background: b.color }"></i>
              <b>{{ b.label }}</b>
              <span>{{ b.desc }}</span>
            </div>
          </div>
        </div>
      </template>

      <div v-else-if="hydrating" class="ih-hydrating">
        <div class="ih-hy-top">
          <span class="ih-spin"></span>
          <span>{{ hydrateStageText }}</span>
          <b class="num" style="color: var(--cyan); margin-left: auto">{{ hydratePct }}%</b>
        </div>
        <div class="ih-hy-bar">
          <div class="ih-hy-fill" :style="{ width: `${Math.max(5, hydratePct)}%` }"></div>
        </div>
      </div>

      <div v-else class="ih-fallback">
        <div class="ih-fb-row">
          <span>预估淹没面积：<b class="num" style="color: var(--amber)">{{ fallbackAreaKm2.toFixed(1) }} km²</b></span>
          <button v-if="canRunReal" class="btn primary sm" @click="emit('triggerCalc')">启动模型计算</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { inject, computed, onUnmounted, ref, watch } from "vue";
import { depthDisplayKey, type InundationMode } from "../lib/nativeDepth";
import { inundFrameIndex } from "../lib/inundation";
import { DEPTH_BINS } from "../lib/mapRegistry";
import type { RealEngineChoice, RealInundationStats } from "../lib/types";

const BASE = import.meta.env.BASE_URL || "/";

const props = withDefaults(
  defineProps<{
    modelValue: InundationMode;
    stats?: RealInundationStats | null;
    hour: number;
    taskId?: string;
    engine?: RealEngineChoice | "local";
    fallbackAreaKm2?: number;
    canRunReal?: boolean;
  }>(),
  {
    stats: null,
    taskId: "",
    engine: "local",
    fallbackAreaKm2: 0,
    canRunReal: false,
  },
);

const emit = defineEmits<{
  (e: "update:modelValue", v: InundationMode): void;
  (e: "seekPeak", hour: number): void;
  (e: "triggerCalc"): void;
  (e: "hydrated", manifest: RealInundationStats): void;
}>();

const display = inject(depthDisplayKey, null);
const native = computed(() => display?.value?.taskId === props.taskId ? display.value : null);
const nativeStat = computed(() => {
  const shown = native.value;
  if (!shown || shown.mode !== props.modelValue) return;
  // 整点切帧期间地图还在显示上一帧；保留该帧的时刻和全部指标，避免反复卸载卡片。
  // 跳到非相邻时刻或回到 T+0 时不沿用旧值。
  const hour = Math.floor(props.hour);
  const stat = shown.stat;
  if (shown.mode === "hmax" || stat?.hour === hour || stat?.hour === hour - 1) return stat;
});
// 与独立预览保持一致：有原始网格时默认显示河槽和漫滩，只有图片时沿用逐时模式。
let initializedTask = "";
watch(native, (n) => {
  if (!n && props.modelValue === "all") emit("update:modelValue", "hourly");
  if (n && initializedTask !== n.taskId) {
    initializedTask = n.taskId;
    if (props.modelValue === "hourly") emit("update:modelValue", "all");
  }
}, { immediate: true });
const fold = ref(false);
const hydrating = ref(false);
const hydratePct = ref(0);
const hydrateState = ref<"idle" | "downloading" | "rasterizing">("idle");
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let activePollTid = "";

const hydrateStageText = computed(() =>
  hydrateState.value === "rasterizing"
    ? "正在生成逐时淹没图层…"
    : "正在加载淹没水深数据…",
);

function stopHydratePoll() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  hydrating.value = false;
  activePollTid = "";
}

async function pollHydrationOnce(tid: string, kind: "ai" | "mechanistic") {
  if (tid !== activePollTid) return;
  try {
    const res = await fetch(`${BASE}api/v4/model/inundation/job/${kind}/${encodeURIComponent(tid)}`);
    if (tid !== activePollTid) return;
    if (!res.ok) {
      stopHydratePoll();
      return;
    }
    const body = await res.json();
    if (tid !== activePollTid) return;
    if (body?.state === "ready" && body?.inundationStats?.taskId === tid && props.taskId === tid) {
      hydratePct.value = 100;
      stopHydratePoll();
      emit("hydrated", body.inundationStats as RealInundationStats);
      return;
    }
    if (body?.state === "error") {
      stopHydratePoll();
      return;
    }
    hydrating.value = true;
    hydrateState.value = body?.state === "rasterizing" ? "rasterizing" : "downloading";
    if (typeof body?.progress === "number") {
      hydratePct.value = Math.max(hydratePct.value, body.progress);
    }
    pollTimer = setTimeout(() => {
      void pollHydrationOnce(tid, kind);
    }, hydrateState.value === "rasterizing" ? 500 : 1200);
  } catch {
    if (tid === activePollTid) stopHydratePoll();
  }
}

watch(
  () => [props.taskId, props.engine, Boolean(props.stats && (props.stats.hmaxImageUrl || props.stats.hourlyFrames?.some((f) => f.imageUrl)))] as const,
  ([tid, eng, ready]) => {
    stopHydratePoll();
    if (!ready && tid && (eng === "ai" || eng === "mech")) {
      activePollTid = tid;
      hydrating.value = true;
      hydratePct.value = 5;
      hydrateState.value = "downloading";
      const kind = eng === "ai" ? "ai" : "mechanistic";
      void pollHydrationOnce(tid, kind);
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  stopHydratePoll();
});

const hasRealRaster = computed(() =>
  !!native.value || Boolean(props.stats && (props.stats.hmaxImageUrl || props.stats.hourlyFrames?.some((f) => f.imageUrl))),
);

const hasOverbankFlood = computed(() => !!nativeStat.value || (props.stats?.estAreaKm2 ?? 0) > 0.01 || (props.stats?.maxDepthM ?? 0) >= 0.05);

const peakAreaKm2 = computed(() => props.stats?.peakAreaKm2 ?? props.stats?.estAreaKm2 ?? 0);
const peakHour = computed(() => {
  if (props.stats?.peakAreaHour != null) return props.stats.peakAreaHour;
  const frames = props.stats?.hourlyFrames ?? [];
  let bestH = 0;
  let bestA = -1;
  for (const f of frames) {
    if (f.inundatedAreaKm2 > bestA) {
      bestA = f.inundatedAreaKm2;
      bestH = f.hour;
    }
  }
  return bestH;
});

const frame = computed(() => {
  const frames = props.stats?.hourlyFrames;
  if (props.modelValue === "all") return nativeStat.value;
  return nativeStat.value ?? frames?.[inundFrameIndex(frames, props.hour)];
});

const displayAreaKm2 = computed(() =>
  nativeStat.value ? nativeStat.value.inundatedAreaKm2 : props.modelValue === "hmax" ? (props.stats?.estAreaKm2 ?? 0) : (frame.value?.inundatedAreaKm2 ?? 0),
);

const displayMaxDepthM = computed(() =>
  nativeStat.value ? nativeStat.value.maxDepthM : props.modelValue === "hmax" ? (props.stats?.maxDepthM ?? 0) : (frame.value?.maxDepthM ?? 0),
);

const displayWetCells = computed(() =>
  nativeStat.value ? nativeStat.value.wetCells : props.modelValue === "hmax" ? (props.stats?.wetCells ?? 0) : (frame.value?.wetCells ?? 0),
);

const displayDetentionWm3 = computed(() =>
  nativeStat.value ? (nativeStat.value.nhVolumeWm3 ?? 0) + (nativeStat.value.bhVolumeWm3 ?? 0) : props.modelValue === "hmax"
    ? (props.stats?.maxNhVolumeWm3 ?? 0) + (props.stats?.maxBhVolumeWm3 ?? 0)
    : (frame.value?.nhVolumeWm3 ?? 0) + (frame.value?.bhVolumeWm3 ?? 0),
);
</script>

<style scoped>
.ihud {
  width: 382px;
  max-width: calc(100% - 20px);
  background: rgba(4, 18, 28, 0.93);
  border: 1px solid rgba(58, 224, 255, 0.34);
  border-radius: 4px;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.55);
}
.ihud.fold {
  width: auto;
}
.ih-head {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  cursor: pointer;
  font-size: 12px;
  color: var(--ink);
  border-bottom: 1px solid rgba(18, 69, 90, 0.55);
}
.ihud.fold .ih-head {
  border-bottom: none;
}
.ih-head .bar {
  width: 3px;
  height: 12px;
  background: linear-gradient(180deg, #38bdf8, #6366f1);
  flex-shrink: 0;
}
.ih-seg {
  margin-left: auto;
}
.ih-seg button {
  font-size: 10.5px;
  padding: 2px 7px;
}
.ih-fold {
  margin-left: 4px;
  flex-shrink: 0;
}
.ih-body {
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.ih-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  font-variant-numeric: tabular-nums;
  gap: 5px;
}
.ih-k {
  padding: 5px 7px;
  border-radius: 3px;
  border: 1px solid rgba(18, 69, 90, 0.72);
  background: rgba(6, 26, 40, 0.75);
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.ih-k b {
  font-size: 16px;
  line-height: 1.2;
}
.ih-k b i {
  font-style: normal;
  font-size: 10px;
  color: var(--mut2);
  margin-left: 2px;
}
.ih-k small {
  font-size: 9.5px;
  color: var(--mut2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ih-jump {
  margin-top: 1px;
  padding: 0;
  text-align: left;
  font-size: 10px;
  color: var(--cyan);
  cursor: pointer;
}
.ih-jump:hover {
  text-decoration: underline;
}
.ih-safe {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 3px;
  background: rgba(16, 185, 129, 0.08);
  border: 1px solid rgba(70, 224, 140, 0.32);
}
.ih-safe-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--green);
  margin-top: 4px;
  flex-shrink: 0;
  box-shadow: 0 0 8px var(--green);
}
.ih-safe b {
  font-size: 11.5px;
  color: var(--green);
}
.ih-safe p {
  margin: 2px 0 0;
  font-size: 10px;
  line-height: 1.35;
}
.ih-scale {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ih-scale-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.ih-tip {
  font-size: 10px;
  color: var(--cyan);
}
.ih-bins {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 4px;
}
.ih-bin {
  display: flex;
  flex-direction: column;
  gap: 1px;
  font-size: 9.5px;
}
.ih-bin i {
  height: 6px;
  border-radius: 2px;
  margin-bottom: 1px;
}
.ih-bin b {
  font-family: var(--font-num);
  color: var(--ink);
  font-size: 10px;
}
.ih-bin span {
  color: var(--mut2);
  font-size: 9.5px;
}
.ih-fallback {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.ih-fb-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--ink);
}
.ih-fallback p {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.4;
}
.ih-hydrating {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ih-hy-top {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--ink);
}
.ih-spin {
  width: 13px;
  height: 13px;
  border-radius: 50%;
  border: 2px solid rgba(58, 224, 255, 0.25);
  border-top-color: var(--cyan);
  animation: ih-sp 0.8s linear infinite;
  flex-shrink: 0;
}
@keyframes ih-sp {
  to { transform: rotate(360deg); }
}
.ih-hy-bar {
  height: 5px;
  border-radius: 3px;
  background: rgba(5, 25, 38, 0.9);
  border: 1px solid rgba(58, 224, 255, 0.3);
  overflow: hidden;
}
.ih-hy-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--aqua), var(--cyan));
  transition: width 0.35s ease;
}
.ih-hydrating p {
  margin: 0;
  font-size: 10px;
  line-height: 1.38;
}
</style>
