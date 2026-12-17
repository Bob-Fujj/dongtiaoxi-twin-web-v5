<template>
  <div class="map-wrap" ref="wrap">
    <div class="map-el" ref="el"></div>
    <canvas class="flow-cv" ref="cv"></canvas>
    <div v-if="showViewBtns || showBasemapBtns" class="map-ctl">
      <div v-if="showViewBtns" class="seg">
        <button :class="{ on: viewMode === 'basin' }" @click="goBasin">聚焦流域</button>
        <button :class="{ on: viewMode === 'regional' }" @click="goRegional">省域宏观</button>
      </div>
      <div v-if="showBasemapBtns" class="seg">
        <button v-for="m in MODES" :key="m.id" :class="{ on: app.basemap === m.id }" @click="app.basemap = m.id">{{ m.label }}</button>
      </div>
    </div>
    <div v-if="legend" class="legend" :class="{ fold: legendFold }">
      <button class="lg-h" @click="legendFold = !legendFold">
        <span class="bar"></span>图例 · 要素开关<span class="lab">{{ legendFold ? "展开" : "收起" }}</span>
      </button>
      <div v-if="!legendFold" class="lg-b">
        <input type="text" v-model="q" placeholder="搜索站点 / 水库…定位" class="lg-q" />
        <div v-if="q" class="lg-list">
          <button v-for="s in searchHits" :key="s.code" class="lg-hit" @click="locate(s)">
            <b>{{ s.name }}</b><span class="lab">{{ TYPE_LABEL[s.type] ?? s.type }}</span>
          </button>
          <div v-if="!searchHits.length" class="empty">无匹配要素</div>
        </div>
        <template v-for="s in legendItems" :key="s.id">
          <label
            class="lg-r"
            :class="{ off: s.id === 'rain-all' ? !prefs.showAllRain : prefs.hidden[s.id] }"
          >
            <input
              type="checkbox"
              :checked="s.id === 'rain-all' ? prefs.showAllRain : !prefs.hidden[s.id]"
              @change="toggleSym(s.id, $event)"
            />
            <svg width="16" height="14" viewBox="0 0 16 14"><Glyph :s="s" /></svg>
            <span>{{ s.label }}</span>
            <i class="num">{{ counts[s.id] ?? "" }}</i>
          </label>

          <!-- 驾驶舱气象云图开启时，在图例内联呈现当前时刻雨强与色阶标尺 -->
          <div v-if="s.id === 'rain-cloud' && props.rainCloud && !prefs.hidden['rain-cloud']" class="lg-cloud-sub">
            <div class="lcs-stat num">
              <span>T+{{ srcSim.hour.toFixed(0) }}h</span>
              <b>{{ curRainStat.maxMm >= 0.5 ? `峰值 ${curRainStat.maxMm.toFixed(1)}` : `微雨 ${curRainStat.maxMm.toFixed(2)}` }} mm/h</b>
              <small>面均 {{ curRainStat.meanMm < 1 ? curRainStat.meanMm.toFixed(2) : curRainStat.meanMm.toFixed(1) }}</small>
            </div>
            <div class="lcs-bins">
              <span v-for="b in RAIN_BINS" :key="b.label" class="lcs-b" :title="`${b.label} mm/h`">
                <i :style="{ background: b.color }"></i>
                <em>{{ b.label }}</em>
              </span>
            </div>
          </div>
        </template>
      </div>
    </div>
    <div style="display:none">
      <div ref="customPopDom" class="custom-st-pop">
        <slot name="station-popup">
          <StationDetailPopup
            v-if="popupVisible"
            :station="selectedPopupStation"
            :node-key="selectedPopupNode"
            :source="props.source"
            :context-mode="resolvedContextMode"
            :compare-entries="props.compareEntries"
            :rain-now="rainNowState"
            :rain-history="rainHistState"
            :realtime-stations="realtimeStationsState"
            :initial-metric="popupInitialMetric"
            :render-tick="popupRenderTick"
          />
        </slot>
      </div>
    </div>
    <slot name="overlay"></slot>
  </div>
</template>

<script setup lang="ts">
import { provide, computed, h, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from "vue";
import maplibregl, { Map as MLMap, Popup } from "maplibre-gl";
import StationDetailPopup from "./StationDetailPopup.vue";
import { createDepthLayer, depthDisplayKey, type DepthDisplay, type InundationMode } from "../lib/nativeDepth";
import { inundFrameIndex, probeSeries } from "../lib/inundation";
import { D } from "../lib/data";
import { useApp } from "../stores/app";
import { holdPlaybackFrame, useSim } from "../stores/sim";
import { useCockpit } from "../stores/cockpit";
import { useMet } from "../stores/met";
import { useDataV4 } from "../stores/dataV4";
import { useWorkflow } from "../stores/workflow";
import { KEY_SECTIONS, RSV_FL } from "../lib/sim";
import { cumLen, pointAt, fmt } from "../lib/geo";
import { DEPTH_BINS, RAIN_BINS, SYMBOLS, loadPrefs, savePrefs, type SymbolDef } from "../lib/mapRegistry";
import { TYPHOONS, typhoonAt } from "../lib/meteo";
import { getScenarioGrid5508 } from "../lib/realModelV4";
import {
  computeHourlyRainCenters,
  createRainCloudCache,
  drawRainCloudLayer,
  interpolateRainHourStat,
  type RainHourCenterStat,
} from "../lib/rainCloudRenderer";
import type { CompareSchemeEntry, InundationProbePack, NodeKey, RealInundationStats, StationProps } from "../lib/types";

const props = withDefaults(
  defineProps<{
    flow?: boolean;
    stations?: boolean;
    inund?: boolean;
    /** 是否启用 322,176 网格真实二维水深栅格逐时演进与空间探针 */
    realInund?: boolean;
    /** 二维淹没展示模式：all 全域水深 | hourly 漫滩淹没 | hmax 最大包络 */
    inundMode?: InundationMode;
    /** 是否融入同源 5508 格点气象降雨云图图层 */
    rainCloud?: boolean;
    typhoonOverlay?: boolean;
    fit?: boolean;
    zoom?: number;
    center?: [number, number];
    legend?: boolean;
    initialView?: "basin" | "regional" | "typhoon";
    showViewBtns?: boolean;
    showBasemapBtns?: boolean;
    customStationPopup?: boolean;
    foldLegend?: boolean;
    source?: "cockpit" | "workspace";
    contextMode?: "cockpit" | "live" | "warning" | "dispatch" | "history";
    compareEntries?: CompareSchemeEntry[];
  }>(),
  {
    flow: true,
    stations: true,
    inund: true,
    realInund: false,
    inundMode: "hourly",
    rainCloud: false,
    typhoonOverlay: false,
    fit: true,
    zoom: 9.2,
    center: () => [119.82, 30.47],
    legend: true,
    initialView: "basin",
    showViewBtns: true,
    showBasemapBtns: true,
    customStationPopup: false,
    foldLegend: false,
    source: "workspace",
    compareEntries: () => [],
  },
);
const emit = defineEmits<{
  (e: "station", s: StationProps): void;
  (e: "popup-open"): void;
  (e: "popup-close"): void;
}>();
const MODES = [
  { id: "hillshade", label: "晕渲" },
  { id: "terrain", label: "地形" },
  { id: "satellite", label: "影像" },
  { id: "vector", label: "矢量" },
] as const;
const TYPE_LABEL: Record<string, string> = { rain: "雨量站", reservoir: "水库", hydro: "水文测站", gate: "闸门" };
const NAME_TO_NODE: Record<string, NodeKey> = {
  "瓶窑站": "PY", "余杭站": "YH", "德清大闸": "DQ", "长乐站": "CL", "潘板站": "PB",
  "汪家埠站": "WJB", "庄村站": "ZC", "庄村分洪闸": "ZC", "何家陡门站": "HJ",
  "德清交界口": "DQJ", "青山水库": "QS", "水涛庄水库": "STZ", "四岭水库": "SL",
  "对河口水库": "DHK", "北湖站": "BH", "北湖分洪闸": "BH", "南湖分洪闸": "NH",
};
const Glyph = (p: { s: SymbolDef }) => {
  const s = p.s;
  if (s.kind === "circle") return h("circle", { cx: 8, cy: 7, r: s.size / 2, fill: s.color, stroke: s.stroke ?? "none", "stroke-width": 1 });
  if (s.kind === "square") return h("rect", { x: 8 - s.size / 2, y: 7 - s.size / 2, width: s.size, height: s.size, fill: s.color, stroke: s.stroke ?? "none", "stroke-width": 1 });
  if (s.kind === "diamond") return h("path", { d: `M8 ${7 - s.size / 2}L${8 + s.size / 2} 7L8 ${7 + s.size / 2}L${8 - s.size / 2} 7Z`, fill: s.color, stroke: s.stroke ?? "none", "stroke-width": 1 });
  if (s.kind === "triangle") return h("path", { d: `M8 ${7 - s.size / 2}L${8 + s.size / 2} ${7 + s.size / 2}L${8 - s.size / 2} ${7 + s.size / 2}Z`, fill: s.color, stroke: s.stroke ?? "none", "stroke-width": 1 });
  if (s.kind === "line") return h("path", { d: "M1 7h14", stroke: s.color, "stroke-width": s.size, fill: "none" });
  if (s.kind === "dash") return h("path", { d: "M1 7h14", stroke: s.color, "stroke-width": 1.6, "stroke-dasharray": "3 2", fill: "none" });
  return h("rect", { x: 2, y: 3, width: 12, height: 8, fill: s.color, opacity: 0.65 });
};

const resolvedContextMode = computed(() => props.contextMode ?? (props.source === "cockpit" ? "cockpit" : "live"));
const popupVisible = ref(false);
const popupRenderTick = ref(0);
const selectedPopupStation = shallowRef<StationProps | null>(null);
const selectedPopupNode = ref<NodeKey | null>(null);
const popupInitialMetric = ref<"level" | "flow">("level");
const rainNowState = shallowRef<Record<string, number>>({});
const rainHistState = shallowRef<Record<string, [string, number][]>>({});
const realtimeStationsState = shallowRef<Record<string, any>>({});

const NODE_COORDS: Record<NodeKey, { lon: number; lat: number; zoom: number }> = {
  PY: { lon: 119.9661, lat: 30.3980, zoom: 11.2 },
  YH: { lon: 119.9257, lat: 30.2759, zoom: 11.2 },
  DQ: { lon: 120.0781, lat: 30.5451, zoom: 11.2 },
  CL: { lon: 119.8488, lat: 30.3365, zoom: 11.3 },
  PB: { lon: 119.8724, lat: 30.3877, zoom: 11.3 },
  WJB: { lon: 119.8765, lat: 30.2605, zoom: 11.3 },
  ZC: { lon: 119.9378, lat: 30.3726, zoom: 11.5 },
  HJ: { lon: 119.9478, lat: 30.3435, zoom: 11.4 },
  DQJ: { lon: 120.0607, lat: 30.4830, zoom: 11.2 },
  OUT: { lon: 120.0740, lat: 30.8640, zoom: 10.9 },
  QS: { lon: 119.7774, lat: 30.2407, zoom: 11.4 },
  STZ: { lon: 119.7023, lat: 30.3484, zoom: 11.4 },
  SL: { lon: 119.7751, lat: 30.4220, zoom: 11.4 },
  DHK: { lon: 119.8743, lat: 30.5307, zoom: 11.4 },
  BH: { lon: 119.9144, lat: 30.3483, zoom: 11.5 },
  NH: { lon: 119.9070, lat: 30.2668, zoom: 11.5 },
};

const app = useApp();
const sim = useSim();
const cockpit = useCockpit();
const dataV4 = useDataV4();
const wf = useWorkflow();
const srcSim = computed(() => (props.source === "cockpit" ? cockpit : sim));
const met = useMet();
const wrap = ref<HTMLElement>();
const el = ref<HTMLElement>();
const cv = ref<HTMLCanvasElement>();
const customPopDom = ref<HTMLElement>();
const prefs = reactive(loadPrefs());
const legendFold = ref(props.foldLegend);
const q = ref("");
const viewMode = ref<"basin" | "regional" | "typhoon">(props.initialView);

let map: MLMap | null = null;
let stationPopRef: Popup | null = null;
let customPopRef: Popup | null = null;
let hoverPopRef: Popup | null = null;
let activeDetailStationCode = "";
let raf = 0;
let ro: ResizeObserver | null = null;
let allStations: StationProps[] = [];
let rainNow: Record<string, number> = {};
let hist: Record<string, [string, number][]> = {};
let realtime: { tm: string; stations: Record<string, any>; rain: Record<string, number> } = { tm: "", stations: {}, rain: {} };
let basinRingCoords: [number, number][] = [];
let basinBounds: [[number, number], [number, number]] = [[119.4789, 30.1123], [120.1262, 30.8714]];
let focusBeacon: { lon: number; lat: number; until: number } | null = null;
let active = true;
let dirty = true;
let prevStage = -1;
let lastHourTs = performance.now();
let sizeCvFn: (() => void) | null = null;
let lastMapW = 0;
let lastMapH = 0;
let syncingCam = false;
const BASE = import.meta.env.BASE_URL;
const counts = reactive<Record<string, number | string>>({});

const legendItems = computed(() =>
  SYMBOLS.filter((s) => {
    if (!props.legend && s.group === "station") return false;
    if (s.id === "inundation" && !props.inund) return false;
    if (s.id === "rain-cloud" && !props.rainCloud) return false;
    return true;
  }),
);

const searchHits = computed(() => {
  if (!q.value.trim()) return [];
  const t = q.value.trim();
  return allStations.filter((s) => s.name.includes(t)).slice(0, 12);
});
let mapReady = false;

// ---------------------------------------------------------------------------
// 1. 气象云图（5508 格）状态与动态加载（供驾驶舱主底图联动）
// ---------------------------------------------------------------------------
const cloudGrid = shallowRef<number[][]>([]);
const cloudHourStats = shallowRef<RainHourCenterStat[]>([]);
const rainCloudCache = createRainCloudCache();
let cloudGridVer = 0;

const curRainStat = computed(() => interpolateRainHourStat(cloudHourStats.value, srcSim.value.hour));

async function reloadCloudGrid() {
  if (!props.rainCloud) return;
  const sc = srcSim.value.scenario;
  if (!sc) return;
  const ver = ++cloudGridVer;
  const [grid, meta] = await Promise.all([
    getScenarioGrid5508(sc),
    dataV4.ensureRainGridMeta().catch(() => null),
  ]);
  if (ver !== cloudGridVer) return;
  cloudGrid.value = grid;
  const { stats } = computeHourlyRainCenters(grid, meta?.inBasinIndices ?? []);
  cloudHourStats.value = stats;
  dirty = true;
}

watch(
  () => [
    props.rainCloud,
    srcSim.value.scenario?.id,
    srcSim.value.scenario?.hours,
    srcSim.value.scenario?.totals?.QS,
    srcSim.value.scenario?.totals?.PL,
  ],
  () => {
    if (props.rainCloud) void reloadCloudGrid();
  },
  { immediate: true },
);

// ---------------------------------------------------------------------------
// 2. 真实 322,176 网格二维淹没逐帧光栅叠加与局部水深空间探针
// ---------------------------------------------------------------------------
const DEFAULT_INUND_BBOX: [number, number, number, number] = [119.777417, 30.244209, 120.123692, 30.865787];
const inundOffCanvas = document.createElement("canvas");
inundOffCanvas.width = 560;
inundOffCanvas.height = 1024;
const imgCache = new Map<string, Promise<HTMLImageElement | null>>();
const probePack = shallowRef<InundationProbePack | null>(null);
let renderRevision = 0;
let quadKey = "";
let lastDrawnInundKey = "";

const realInundMeta = computed<RealInundationStats | null>(() => {
  if (!props.inund || !props.realInund) return null;
  const run = srcSim.value.result?.realMeta;
  const st = run?.inundationStats;
  if (st?.taskId && st.taskId !== run?.taskId) return null;
  if (!st || (!st.hmaxImageUrl && !st.hourlyFrames?.some((f) => f.imageUrl))) return null;
  return st;
});

const nativeLayer = createDepthLayer();
const display = shallowRef<DepthDisplay | null>(null);
provide(depthDisplayKey, display);
const runId = computed(() => props.realInund && props.inund ? srcSim.value.result?.realMeta?.taskId || "" : "");
const hasRealInundRaster = computed(() => Boolean(realInundMeta.value || display.value?.available));
let retryDepth: ReturnType<typeof setTimeout> | undefined;
let misses = 0;
let releaseFrame: (() => void) | undefined;

function resolveAssetUrl(rawUrl?: string | null): string {
  if (!rawUrl) return "";
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) return rawUrl;
  if (rawUrl.startsWith("/")) return rawUrl;
  return `${BASE}${rawUrl}`;
}

function bboxToQuad(b: [number, number, number, number]): [[number, number], [number, number], [number, number], [number, number]] {
  return [
    [b[0], b[3]],
    [b[2], b[3]],
    [b[2], b[1]],
    [b[0], b[1]],
  ];
}

function loadImageCached(url: string): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null);
  const hit = imgCache.get(url);
  if (hit) return hit;
  const pending = new Promise<HTMLImageElement | null>((resolve) => {
    const im = new Image();
    im.crossOrigin = "anonymous";
    im.onload = () => resolve(im);
    im.onerror = () => {
      if (imgCache.get(url) === pending) imgCache.delete(url);
      resolve(null);
    };
    im.src = url;
  });
  // 单张高清帧解码后占十余 MB，限制缓存并合并播放、预读的并发请求。
  imgCache.set(url, pending);
  if (imgCache.size > 5) imgCache.delete(imgCache.keys().next().value!);
  return pending;
}

function flushCanvasSourceToMap() {
  if (!map || !mapReady) return;
  const src = map.getSource("real-inund-src") as any;
  if (!src) return;
  if (typeof src.play === "function") {
    src.play();
    map.triggerRepaint();
    requestAnimationFrame(() => {
      try {
        src.pause?.();
      } catch { /* ignore */ }
    });
  } else {
    map.triggerRepaint();
  }
}

async function renderRealInundFrame(force = false) {
  if (!map || !mapReady || !active || !map.getLayer("real-inund-lyr")) return;
  const meta = realInundMeta.value;
  const frames = meta?.hourlyFrames;
  const index = inundFrameIndex(frames, srcSim.value.hour);
  const envelope = props.inundMode === "hmax" && !!meta?.hmaxImageUrl;
  const url = resolveAssetUrl(envelope ? meta?.hmaxImageUrl : frames?.[index]?.imageUrl);
  const tid = runId.value;
  const mode = props.inundMode;
  const hour = Math.floor(srcSim.value.hour);
  const key = !prefs.hidden.inundation && tid ? `${tid}:${mode}:${mode === "hmax" ? "max" : hour}` : "";
  if (!force && key === lastDrawnInundKey) return;
  releaseFrame?.();
  const release = key && mode !== "hmax" && props.source === "workspace" ? holdPlaybackFrame() : undefined;
  releaseFrame = release;
  const revision = ++renderRevision;
  lastDrawnInundKey = key;
  clearTimeout(retryDepth);
  const valid = () => revision === renderRevision && !!map && active && tid === runId.value && mode === props.inundMode;
  try {
    await paint();
  } finally {
    // 等 MapLibre 提交这一帧，不只等 HTTP 返回。旧请求只能释放自己的锁。
    if (release && valid() && map && (display.value?.available || url)) {
      map.once("render", release);
      map.triggerRepaint();
    } else release?.();
  }

  async function paint() {
    if (!map) return;
    // Show a matching cached envelope while its native triangles are being assembled.
    let nativeReady = false;
    if (key && envelope && meta && misses < (meta ? 3 : 60)) {
      void drawRaster(meta, url, index, true, () => valid() && !nativeReady);
    } else if (mode !== "hmax") {
      map.setLayoutProperty("real-inund-lyr", "visibility", "none");
    }
    if (key && misses < (meta ? 3 : 60)) {
      try {
        const stat = await nativeLayer.show(map, tid, mode, hour, srcSim.value.hours, valid);
        if (!valid() || !map) return;
        nativeReady = true;
        misses = 0;
        display.value = { taskId:tid, mode, available:true, stat };
        map.setLayoutProperty("real-inund-lyr", "visibility", "none");
        return;
      } catch {
        if (!valid()) return;
        // A live job may still be downloading the NC. A static deployment may only have PNGs.
        if (!meta && misses < 60) {
          misses++;
          retryDepth = setTimeout(() => { if (valid()) void renderRealInundFrame(true); }, 1500);
        } else misses++;
        display.value = null;
      }
    }
    nativeLayer.clear(map);nativeLayer.cancel();
    if (!key || !meta || mode === "all" || !url) {
      map.setLayoutProperty("real-inund-lyr", "visibility", "none");
      return;
    }
    await drawRaster(meta, url, index, envelope, valid);
  }
}

async function drawRaster(meta: RealInundationStats, url: string, index: number, envelope: boolean, valid: () => boolean) {
  if (!map || !valid()) return;
  const frames = meta.hourlyFrames;
  // 跳时或切换包络时，缺帧期间不把上一张图当成当前结果。
  if (!imgCache.has(url)) map.setLayoutProperty("real-inund-lyr", "visibility", "none");
  const image = await loadImageCached(url);
  if (!valid() || !map || meta !== realInundMeta.value) return;
  if (!image) {
    lastDrawnInundKey = "";
    map.setLayoutProperty("real-inund-lyr", "visibility", "none");
    return;
  }
  const bbox = meta.bbox ?? DEFAULT_INUND_BBOX;
  if (quadKey !== bbox.join()) {
    (map.getSource("real-inund-src") as maplibregl.CanvasSource).setCoordinates(bboxToQuad(bbox));
    quadKey = bbox.join();
  }
  if (inundOffCanvas.width !== image.naturalWidth) inundOffCanvas.width = image.naturalWidth;
  if (inundOffCanvas.height !== image.naturalHeight) inundOffCanvas.height = image.naturalHeight;
  const ctx = inundOffCanvas.getContext("2d")!;
  ctx.clearRect(0, 0, inundOffCanvas.width, inundOffCanvas.height);
  ctx.drawImage(image, 0, 0);
  map.setLayoutProperty("real-inund-lyr", "visibility", "visible");
  flushCanvasSourceToMap();
  if (!envelope) {
    for (const offset of [1, 2]) void loadImageCached(resolveAssetUrl(frames?.[index + offset]?.imageUrl));
  }
}

function classifyDepth(d: number): { label: string; desc: string; color: string } {
  for (let i = DEPTH_BINS.length - 1; i >= 0; i--) {
    if (d >= DEPTH_BINS[i].min) return DEPTH_BINS[i];
  }
  return { label: "<0.05m", desc: "无漫滩积水", color: "#38bdf8" };
}

function queryProbeAtLngLat(lon: number, lat: number): {
  curDepthM: number;
  hmaxM: number;
  peakHour: number;
} | null {
  const native = display.value?.mode === props.inundMode && display.value.available;
  const depth = native ? nativeLayer.probe(lon,lat) : 0;
  const pk = probePack.value;
  const rec = pk ? probeSeries(pk, lon, lat) : undefined;
  if (native && props.inundMode !== "hmax") {
    if (!depth) return null;
    return {curDepthM:depth, hmaxM:rec ? rec[0]/100 : depth, peakHour:rec?.[1] ?? -1};
  }
  if (native && !depth) return null;
  if (native && depth && !rec) return {curDepthM:0,hmaxM:depth,peakHour:-1};
  if (!rec || rec.length < 3) return null;
  const hmaxM = rec[0] / 100;
  const peakHour = rec[1];
  const index = inundFrameIndex(realInundMeta.value?.hourlyFrames, srcSim.value.hour);
  const curDepthM = index < 0 ? 0 : (rec[2 + index] ?? 0) / 100;
  return { curDepthM, hmaxM, peakHour };
}

watch(
  [realInundMeta,runId],
  ([meta], _, onCleanup) => {
    clearTimeout(retryDepth);
    nativeLayer.cancel();
    nativeLayer.clear(map);
    if (display.value?.taskId !== runId.value) display.value = null;
    misses = 0;
    ++renderRevision;
    imgCache.clear();
    probePack.value = null;
    if (mapReady && map?.getLayer("real-inund-lyr")) map.setLayoutProperty("real-inund-lyr", "visibility", "none");
    void renderRealInundFrame(true);
    if (!meta) return;
    if (!meta.probeUrl || !meta.wetCells) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    const url = resolveAssetUrl(meta.probeUrl);
    fetch(url, { signal: controller.signal, priority: "low" })
      .then(async (res) => {
        if (!res.ok) return null;
        if (!url.endsWith(".gz") || res.headers.get("Content-Encoding") === "gzip") return res.json();
        const stream = res.body?.pipeThrough(new DecompressionStream("gzip"));
        return stream ? new Response(stream).json() : null;
      })
      .then((pack: InundationProbePack | null) => {
        if (!controller.signal.aborted && pack && pack.taskId === meta.taskId) probePack.value = pack;
      })
      .catch(() => { /* 探针可选，切换任务时会主动取消 */ });
  },
  { immediate: true },
);

watch(
  () => props.inundMode,
  () => {
    nativeLayer.clear(map);
    void renderRealInundFrame(true);
  },
);

function persist() { savePrefs(prefs); applyPrefs(); }
function toggleSym(id: string, e: Event) {
  const on = (e.target as HTMLInputElement).checked;
  if (id === "rain-all") {
    prefs.showAllRain = on;
    persist();
    onAllRain();
    return;
  }
  prefs.hidden[id] = !on;
  persist();
}
function onAllRain() {
  persist();
  const src = map?.getSource("rain") as any;
  if (src) src.setData(rainFc());
}
function rainFc() {
  const list = prefs.showAllRain ? allStations.filter((s) => s.type === "rain") : allStations.filter((s) => s.type === "rain" && (s as any).key);
  return { type: "FeatureCollection", features: list.map((s) => ({ type: "Feature", properties: s, geometry: { type: "Point", coordinates: [s.lon, s.lat] } })) };
}
let cachedIcons: Record<string, ImageData> | null = null;
function makeIcon(kind: "triangle" | "diamond" | "square", color: string): ImageData {
  const S = 32, c = document.createElement("canvas");
  c.width = S; c.height = S;
  const x = c.getContext("2d")!;
  x.lineWidth = 2.5; x.strokeStyle = "#eaf6f9"; x.fillStyle = color;
  x.beginPath();
  if (kind === "triangle") { x.moveTo(16, 4); x.lineTo(28, 27); x.lineTo(4, 27); x.closePath(); }
  else if (kind === "diamond") { x.moveTo(16, 3); x.lineTo(29, 16); x.lineTo(16, 29); x.lineTo(3, 16); x.closePath(); }
  else { x.rect(5, 5, 22, 22); }
  x.fill(); x.stroke();
  return x.getImageData(0, 0, S, S);
}
function getIcons(): Record<string, ImageData> {
  if (!cachedIcons) {
    cachedIcons = {
      "ico-reservoir": makeIcon("square", "#ffb454"),
      "ico-hydro": makeIcon("diamond", "#ff4d5e"),
      "ico-gate": makeIcon("triangle", "#4aa3ff"),
    };
  }
  return cachedIcons;
}
let rasMeta: { hillshade: string; terrain: string } | null = null;
let rasQuad: [[number, number], [number, number], [number, number], [number, number]] | null = null;

function ensureBasemapSource(mode: string) {
  if (!map || !rasMeta || !rasQuad) return;
  if (mode === "hillshade" && !map.getSource("hill")) {
    map.addSource("hill", { type: "image", url: BASE + "data/" + rasMeta.hillshade, coordinates: rasQuad });
    map.addLayer({ id: "hill", type: "raster", source: "hill", paint: { "raster-opacity": 0.94 } }, "cty-fill");
  } else if (mode === "terrain" && !map.getSource("terr")) {
    map.addSource("terr", { type: "image", url: BASE + "data/" + rasMeta.terrain, coordinates: rasQuad });
    map.addLayer({ id: "terr", type: "raster", source: "terr", paint: { "raster-opacity": 0.95 } }, "cty-fill");
  } else if (mode === "vector" && !map.getSource("carto-dark")) {
    map.addSource("carto-dark", {
      type: "raster",
      tiles: [
        "https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
        "https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
        "https://c.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
      ],
      tileSize: 256,
      maxzoom: 18,
    });
    map.addLayer({ id: "carto-dark", type: "raster", source: "carto-dark", paint: { "raster-opacity": 0.92 } }, "ec-water");
  }
}

function applyBasemapLayers() {
  if (!map) return;
  const m = app.basemap;
  ensureBasemapSource(m);
  const vis = (id: string, on: boolean) => { if (map!.getLayer(id)) map!.setLayoutProperty(id, "visibility", on ? "visible" : "none"); };
  const sur = !prefs.hidden["surrounding"];
  vis("hill", m === "hillshade");
  vis("terr", m === "terrain");
  vis("amap-sat", sur && m !== "vector");
  vis("amap-lbl", sur && m !== "vector");
  vis("carto-dark", sur && m === "vector");
}
function applyPrefs() {
  dirty = true;
  if (!map) return;
  const vis = (id: string, on: boolean) => { if (map!.getLayer(id)) map!.setLayoutProperty(id, "visibility", on ? "visible" : "none"); };
  const hid = prefs.hidden;
  const sur = !hid["surrounding"];
  vis("ec-water", sur); vis("ec-coast", sur); vis("ec-prov", sur); vis("ec-river", sur);
  vis("basin-mask", sur);
  applyBasemapLayers();
  vis("rain-pt", !hid["rain"] && props.stations);
  vis("rain-cl", !hid["rain"] && props.stations);
  vis("eng-reservoir", !hid["reservoir"]);
  vis("eng-hydro", !hid["hydro"]);
  vis("eng-gate", !hid["gate"]);
  vis("rsv-fill", !hid["reservoir"]); vis("rsv-line", !hid["reservoir"]);
  vis("trunk", !hid["mainstem"]); vis("trunk-glow", !hid["mainstem"]);
  vis("outlet-tail", !hid["mainstem"]);
  vis("surf", !hid["surface"]);
  vis("basin-line", !hid["basin"]); vis("basin-glow", !hid["basin"]); vis("basin-glow-outer", !hid["basin"]); vis("basin-fill", !hid["basin"]);
  vis("cty-line", !hid["county"]);

  const showLegacyInv = !hid["inundation"] && props.inund && !props.realInund;
  [4, 6, 8, 10].forEach((lv) => vis("inv-" + lv, showLegacyInv));
  void renderRealInundFrame(true);
}
function updateInundation(force = false) {
  if (!map || !mapReady || !props.inund || prefs.hidden["inundation"]) return;
  // 等待二维模型期间不显示按水位分档的旧估算面。
  if (props.realInund) return;
  [4, 6, 8, 10].forEach((lv) => {
    if (map!.getLayer("inv-" + lv)) map!.setLayoutProperty("inv-" + lv, "visibility", "visible");
  });
  const stage = srcSim.value.stage;
  if (!force && Math.abs(stage - prevStage) <= 0.01) return;
  prevStage = stage;
  [4, 6, 8, 10].forEach((lv, i) => {
    const o = Math.max(0, Math.min(1, stage * 4 - i)) * [0.3, 0.28, 0.26, 0.24][i];
    if (map!.getLayer("inv-" + lv)) map!.setPaintProperty("inv-" + lv, "fill-opacity", o);
  });
}
watch(() => app.basemap, applyBasemapLayers);
watch(() => srcSim.value.stage, () => updateInundation());
watch(() => srcSim.value.hour, () => {
  dirty = true;
  lastHourTs = performance.now();
  if (runId.value) void renderRealInundFrame(false);
});
watch(() => prefs.hidden, () => { dirty = true; applyPrefs(); updateInundation(true); }, { deep: true });
watch(() => srcSim.value.focusCoords, (fc) => {
  if (!fc || !map) return;
  viewMode.value = "basin";
  focusBeacon = { lon: fc.lon, lat: fc.lat, until: performance.now() + 2600 };
  dirty = true;
  map.flyTo({ center: [fc.lon, fc.lat], zoom: fc.zoom ?? 10.6, duration: 850 });
});
function goBasin() {
  viewMode.value = "basin";
  dirty = true;
  map?.fitBounds(basinBounds, { padding: 46, duration: 850 });
}
function goRegional() {
  viewMode.value = "regional";
  dirty = true;
  map?.flyTo({ center: [120.25, 30.25], zoom: 7.2, duration: 850 });
}
function goTyphoon() {
  viewMode.value = "typhoon";
  dirty = true;
  map?.flyTo({ center: [121.35, 29.75], zoom: 6.15, duration: 850 });
}
watch(() => props.typhoonOverlay, (on) => {
  dirty = true;
  if (!mapReady) return;
  if (on) goTyphoon();
  else goBasin();
});
function locate(s: StationProps) {
  viewMode.value = "basin";
  activeDetailStationCode = s.code ?? "";
  selectedPopupStation.value = s;
  selectedPopupNode.value = ((s as any).node as NodeKey | undefined) ?? NAME_TO_NODE[s.name] ?? null;
  popupInitialMetric.value = "level";
  openCustomPopup(s.lon, s.lat, { fly: true, zoom: 11 });
  emit("station", s);
}
function openCustomPopup(lon: number, lat: number, opts?: { fly?: boolean; zoom?: number }) {
  if (!map || !customPopRef || !customPopDom.value) return;
  stationPopRef?.remove();
  hoverPopRef?.remove();
  if (opts?.fly !== false) {
    viewMode.value = "basin";
    focusBeacon = { lon, lat, until: performance.now() + 2600 };
    dirty = true;
    map.flyTo({
      center: [lon, lat],
      zoom: opts?.zoom ?? Math.max(map.getZoom(), 10.9),
      offset: [0, 88],
      duration: 720,
    });
  }
  popupVisible.value = true;
  customPopRef.setLngLat([lon, lat]);
  if (!customPopRef.isOpen()) {
    customPopRef.setDOMContent(customPopDom.value).addTo(map);
  }
  nextTick(() => {
    popupRenderTick.value++;
  });
  dirty = true;
  emit("popup-open");
}
function openStationNode(node: NodeKey, opts?: { fly?: boolean; zoom?: number; metric?: "level" | "flow" }) {
  const c = NODE_COORDS[node];
  if (!c) return;
  const matched = allStations.find((s) => ((s as any).node as NodeKey | undefined) === node || NAME_TO_NODE[s.name] === node) ?? null;
  selectedPopupStation.value = matched;
  selectedPopupNode.value = node;
  popupInitialMetric.value = opts?.metric ?? "level";
  activeDetailStationCode = matched?.code ?? node;
  openCustomPopup(matched?.lon ?? c.lon, matched?.lat ?? c.lat, {
    fly: opts?.fly ?? true,
    zoom: opts?.zoom ?? c.zoom,
  });
}
function closeCustomPopup() {
  activeDetailStationCode = "";
  popupVisible.value = false;
  customPopRef?.remove();
  dirty = true;
}
defineExpose({ openCustomPopup, openStationNode, closeCustomPopup });
onMounted(async () => {
  const EMPTY_FC = { type: "FeatureCollection", features: [] };
  const [basin, eastChina, counties, lines, rsv, inv, ms, ras, st, rn, fl, rt] = await Promise.all([
    D.basin(), D.eastChina(), D.counties(), D.lines(), D.reservoirs(),
    props.inund && !props.realInund ? D.inundation() : EMPTY_FC,
    D.mainstem(), D.rasters(), D.stations(), D.rainNow(), props.flow ? D.flowLines().catch(() => []) : [], D.realtime(),
  ]);
  D.rainHistory().then((h) => { hist = h; rainHistState.value = h; }).catch(() => {});
  allStations = st.features.map((f) => f.properties as StationProps);
  realtime = rt;
  realtimeStationsState.value = rt.stations ?? {};
  rainNow = { ...rn, ...rt.rain };
  rainNowState.value = rainNow;
  counts["rain"] = allStations.filter((s) => s.type === "rain" && (s as any).key).length;
  counts["rain-all"] = allStations.filter((s) => s.type === "rain").length;
  counts["reservoir"] = allStations.filter((s) => s.type === "reservoir").length;
  counts["hydro"] = allStations.filter((s) => s.type === "hydro").length;
  counts["gate"] = allStations.filter((s) => s.type === "gate").length;

  const bb = basin.features[0].geometry.coordinates[0] as [number, number][];
  basinRingCoords = bb;
  const lngs = bb.map((p) => p[0]), lats = bb.map((p) => p[1]);
  basinBounds = [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]];

  const ecLabels = (eastChina.features as any[])
    .filter((f) => f.geometry?.type === "Point" && f.properties?.name)
    .map((f) => ({ name: f.properties.name as string, kind: f.properties.kind as string, coords: f.geometry.coordinates as [number, number] }));

  const maskFc = {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]],
          bb,
        ],
      },
    }],
  };

  const b = ras.bounds;
  const quad: [[number, number], [number, number], [number, number], [number, number]] =
    [[b[0], b[3]], [b[2], b[3]], [b[2], b[1]], [b[0], b[1]]];
  rasMeta = ras;
  rasQuad = quad;
  const initMode = app.basemap;
  const hid = prefs.hidden;
  const surVis = !hid["surrounding"];
  const visProp = (on: boolean) => ({ visibility: on ? "visible" : "none" });
  const engOf = (t: string[]) => ({ type: "FeatureCollection", features: st.features.filter((f) => t.includes(f.properties.type)) });
  const tailFc = { type: "FeatureCollection", features: (ms as any).outlet_tail?.length ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: (ms as any).outlet_tail } }] : [] };
  const TRUNK = ["南苕溪", "中苕溪", "北苕溪", "东苕溪"];
  const trunkFilter = ["in", ["get", "name"], ["literal", TRUNK]];

  const sources: Record<string, any> = {
    "amap-sat": {
      type: "raster",
      tiles: [
        "https://webst01.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}",
        "https://webst02.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}",
        "https://webst03.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}",
        "https://webst04.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}",
      ],
      tileSize: 256, maxzoom: 16,
    },
    "amap-lbl": {
      type: "raster",
      tiles: [
        "https://webst01.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}",
        "https://webst02.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}",
      ],
      tileSize: 256, maxzoom: 16,
    },
    ec: { type: "geojson", data: eastChina },
    mask: { type: "geojson", data: maskFc },
    basin: { type: "geojson", data: basin }, counties: { type: "geojson", data: counties },
    surface: { type: "geojson", data: EMPTY_FC as any }, lines: { type: "geojson", data: lines },
    named: { type: "geojson", data: EMPTY_FC as any }, rsv: { type: "geojson", data: rsv },
    inv: { type: "geojson", data: inv },
    tail: { type: "geojson", data: tailFc },
    rain: { type: "geojson", data: rainFc(), cluster: true, clusterMaxZoom: 7, clusterRadius: 36 },
    engR: { type: "geojson", data: engOf(["reservoir"]) },
    engH: { type: "geojson", data: engOf(["hydro"]) },
    engG: { type: "geojson", data: engOf(["gate"]) },
  };
  if (initMode === "hillshade") {
    sources.hill = { type: "image", url: BASE + "data/" + ras.hillshade, coordinates: quad };
  } else if (initMode === "terrain") {
    sources.terr = { type: "image", url: BASE + "data/" + ras.terrain, coordinates: quad };
  } else if (initMode === "vector") {
    sources["carto-dark"] = {
      type: "raster",
      tiles: [
        "https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
        "https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
        "https://c.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
      ],
      tileSize: 256, maxzoom: 18,
    };
  }

  const layers: any[] = [
    { id: "bg", type: "background", paint: { "background-color": "#020b14" } },
    { id: "amap-sat", type: "raster", source: "amap-sat", layout: visProp(surVis && initMode !== "vector"), paint: { "raster-opacity": 0.9, "raster-brightness-max": 0.44, "raster-saturation": -0.55, "raster-contrast": 0.16 } },
  ];
  if (sources["carto-dark"]) {
    layers.push({ id: "carto-dark", type: "raster", source: "carto-dark", layout: visProp(surVis && initMode === "vector"), paint: { "raster-opacity": 0.92 } });
  }
  layers.push(
    { id: "ec-water", type: "fill", source: "ec", filter: ["==", ["get", "kind"], "water"], layout: visProp(surVis), paint: { "fill-color": "#09344c", "fill-opacity": 0.78 } },
    { id: "ec-river", type: "line", source: "ec", filter: ["==", ["get", "kind"], "river_ref"], layout: visProp(surVis), paint: { "line-color": "#1e7c99", "line-width": 1.6, "line-opacity": 0.85 } },
    { id: "ec-coast", type: "line", source: "ec", filter: ["==", ["get", "kind"], "coast"], layout: visProp(surVis), paint: { "line-color": "#2ba5c4", "line-width": 1.8, "line-opacity": 0.9 } },
    { id: "ec-prov", type: "line", source: "ec", filter: ["==", ["get", "kind"], "province"], layout: visProp(surVis), paint: { "line-color": "#216e8a", "line-width": 1.4, "line-dasharray": [4, 3], "line-opacity": 0.9 } },
    { id: "amap-lbl", type: "raster", source: "amap-lbl", layout: visProp(surVis && initMode !== "vector"), paint: { "raster-opacity": 0.56, "raster-brightness-max": 0.85 } },
    { id: "basin-mask", type: "fill", source: "mask", layout: visProp(surVis), paint: { "fill-color": "#020a13", "fill-opacity": ["interpolate", ["linear"], ["zoom"], 6.2, 0.16, 8.5, 0.42] } },
  );
  if (sources.hill) {
    layers.push({ id: "hill", type: "raster", source: "hill", paint: { "raster-opacity": 0.94 } });
  }
  if (sources.terr) {
    layers.push({ id: "terr", type: "raster", source: "terr", paint: { "raster-opacity": 0.95 } });
  }
  layers.push(
    { id: "cty-fill", type: "fill", source: "counties", paint: { "fill-color": "rgba(23,195,207,0.03)" } },
    { id: "cty-line", type: "line", source: "counties", layout: visProp(!hid["county"]), paint: { "line-color": "#1c5a73", "line-width": 1.1, "line-dasharray": [2, 2] } },
    { id: "basin-fill", type: "fill", source: "basin", layout: visProp(!hid["basin"]), paint: { "fill-color": "rgba(23,195,207,0.07)" } },
    { id: "basin-glow-outer", type: "line", source: "basin", layout: visProp(!hid["basin"]), paint: { "line-color": "#17c3cf", "line-width": 12, "line-blur": 10, "line-opacity": 0.28 } },
    { id: "basin-glow", type: "line", source: "basin", layout: visProp(!hid["basin"]), paint: { "line-color": "#3ae0ff", "line-width": 5, "line-blur": 4, "line-opacity": 0.48 } },
    { id: "basin-line", type: "line", source: "basin", layout: visProp(!hid["basin"]), paint: { "line-color": "#6bf5ff", "line-width": 2.2 } },
    ...[4, 6, 8, 10].map((lv, i) => ({
      id: "inv-" + lv, type: "fill", source: "inv", filter: ["==", ["get", "level"], lv],
      layout: visProp(!hid["inundation"] && props.inund && !props.realInund),
      paint: { "fill-color": ["#1b6f8f", "#2f8fbf", "#4aa3ff", "#d97bff"][i], "fill-opacity": 0 },
    })),
    { id: "surf", type: "fill", source: "surface", minzoom: 9.8, layout: visProp(!hid["surface"]), paint: { "fill-color": ["interpolate", ["linear"], ["zoom"], 9.8, "#0a3d52", 12, "#10607c"], "fill-opacity": 0.95 } },
    { id: "lines", type: "line", source: "lines", paint: { "line-color": "#1b7f96", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 12, 1.6] } },
    { id: "named", type: "line", source: "named", paint: { "line-color": "#2f9db8", "line-width": 1.4 } },
    { id: "outlet-tail", type: "line", source: "tail", layout: visProp(!hid["mainstem"]), paint: { "line-color": "#5d7f8d", "line-width": 1.6, "line-dasharray": [2, 2], "line-opacity": 0.8 } },
    { id: "trunk-glow", type: "line", source: "lines", filter: trunkFilter, layout: visProp(!hid["mainstem"]), paint: { "line-color": "#3ae0ff", "line-width": 6, "line-blur": 5, "line-opacity": 0.35 } },
    { id: "trunk", type: "line", source: "lines", filter: trunkFilter, layout: visProp(!hid["mainstem"]), paint: { "line-color": "#7ff0ff", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1.8, 12, 3.4] } },
    { id: "rsv-fill", type: "fill", source: "rsv", layout: visProp(!hid["reservoir"]), paint: { "fill-color": "#0e5a74", "fill-opacity": 0.9 } },
    { id: "rsv-line", type: "line", source: "rsv", layout: visProp(!hid["reservoir"]), paint: { "line-color": "#3ae0ff", "line-width": 1.2 } },
  );
  if (props.stations) {
    layers.push(
      { id: "rain-cl", type: "circle", source: "rain", filter: ["has", "point_count"], layout: visProp(!hid["rain"]), paint: { "circle-color": ["step", ["get", "point_count"], "#0b6e80", 20, "#17c3cf", 60, "#3ae0ff"], "circle-radius": ["step", ["get", "point_count"], 11, 20, 15, 60, 20], "circle-opacity": 0.85, "circle-stroke-color": "#06202e", "circle-stroke-width": 1 } },
      { id: "rain-pt", type: "circle", source: "rain", filter: ["!", ["has", "point_count"]], layout: visProp(!hid["rain"]), paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 4, 12, 6], "circle-color": "#3ae0ff", "circle-opacity": 0.9, "circle-stroke-color": "#04121d", "circle-stroke-width": 1 } },
    );
  }
  const engLayer = (id: string, src: string, icon: string, visible: boolean) => ({
    id, type: "symbol", source: src,
    layout: {
      visibility: visible ? "visible" : "none",
      "icon-image": icon,
      "icon-size": 1,
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  });
  layers.push(
    engLayer("eng-reservoir", "engR", "ico-reservoir", !hid["reservoir"]),
    engLayer("eng-hydro", "engH", "ico-hydro", !hid["hydro"]),
    engLayer("eng-gate", "engG", "ico-gate", !hid["gate"]),
  );

  const style: any = { version: 8, sources, layers };
  const sharedCam =
    props.source === "workspace" && props.initialView === "basin" ? wf.basinCamera : null;
  const initCam =
    props.initialView === "typhoon"
      ? { center: [121.55, 29.55] as [number, number], zoom: 6.1 }
      : props.initialView === "regional"
        ? { center: [120.25, 30.25] as [number, number], zoom: 7.2 }
        : sharedCam
          ? { center: sharedCam.center, zoom: sharedCam.zoom }
          : props.fit
            ? { bounds: basinBounds, fitBoundsOptions: { padding: 46 } }
            : { center: props.center, zoom: props.zoom };

  const icons = getIcons();
  map = new maplibregl.Map({
    container: el.value!,
    style,
    ...initCam,
    attributionControl: false,
    preserveDrawingBuffer: false,
    fadeDuration: 0,
    dragRotate: false,
    pitchWithRotate: false,
  });
  (el.value as any).__map = map;
  lastMapW = wrap.value?.clientWidth ?? 0;
  lastMapH = wrap.value?.clientHeight ?? 0;
  if (props.source === "workspace" && props.initialView === "basin" && !wf.basinCamera) {
    const c = map.getCenter();
    wf.setBasinCamera([c.lng, c.lat], map.getZoom());
  }

  const ensureRealInundLayer = () => {
    if (!props.realInund || !map || map.getSource("real-inund-src")) return;
    const initBbox = realInundMeta.value?.bbox ?? DEFAULT_INUND_BBOX;
    map.addSource("real-inund-src", {
      type: "canvas",
      canvas: inundOffCanvas,
      animate: false,
      coordinates: bboxToQuad(initBbox),
    });
    map.addLayer(
      {
        id: "real-inund-lyr",
        type: "raster",
        source: "real-inund-src",
        layout: {
          visibility: "none",
        },
        paint: {
          "raster-opacity": 0.92,
          "raster-fade-duration": 0,
          "raster-resampling": "nearest",
        },
      },
      "rsv-line",
    );
  };

  // 同步响应图标请求，杜绝等外网瓦片 load 后才出现水库/水文站/水闸的问题
  const supplyIcons = () => {
    if (!map) return;
    for (const [k, img] of Object.entries(icons)) {
      if (!map.hasImage(k)) map.addImage(k, img, { pixelRatio: 2 });
    }
  };
  map.on("styleimagemissing", (e: any) => {
    const img = icons[e?.id];
    if (img && map && !map.hasImage(e.id)) {
      map.addImage(e.id, img, { pixelRatio: 2 });
    }
  });
  supplyIcons();

  map.on("error", () => { /* 离线或局部瓦片不可用时静默回退矢量底图 */ });
  map.on("move", () => { dirty = true; });
  map.on("zoom", () => { dirty = true; });
  map.on("moveend", () => {
    if (!map || !active || syncingCam) return;
    if (props.source === "workspace" && viewMode.value === "basin") {
      const c = map.getCenter();
      wf.setBasinCamera([c.lng, c.lat], map.getZoom());
    }
  });
  map.once("styledata", () => {
    supplyIcons();
    ensureRealInundLayer();
    mapReady = true;
    if (el.value) (el.value as any).__mapReady = true;
    updateInundation(true);
    void renderRealInundFrame(true);
    dirty = true;
    D.surface().then((fc) => (map?.getSource("surface") as any)?.setData(fc)).catch(() => {});
    D.named().then((fc) => (map?.getSource("named") as any)?.setData(fc)).catch(() => {});
  });
  map.on("load", () => {
    mapReady = true;
    if (el.value) (el.value as any).__mapReady = true;
    supplyIcons();
    ensureRealInundLayer();
    updateInundation(true);
    void renderRealInundFrame(true);
    dirty = true;
  });

  const pop = new Popup({ closeButton: true, maxWidth: "286px", offset: 14, className: "st-detail-pop" });
  pop.on("close", () => {
    activeDetailStationCode = "";
    dirty = true;
  });
  stationPopRef = pop;
  const cPop = new Popup({ closeButton: true, closeOnClick: false, maxWidth: "400px", offset: 14, className: "st-detail-pop" });
  cPop.on("close", () => {
    activeDetailStationCode = "";
    popupVisible.value = false;
    dirty = true;
    emit("popup-close");
  });
  customPopRef = cPop;
  const hoverPop = new Popup({ closeButton: false, offset: 10, className: "hover-pop" });
  hoverPopRef = hoverPop;
  const hitLayers = ["eng-hydro", "eng-reservoir", "eng-gate", "rain-pt"];
  const pick = (e: any) => {
    if (!map) return null;
    const box: [[number, number], [number, number]] = [[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]];
    const fs = map.queryRenderedFeatures(box, { layers: hitLayers.filter((l) => map!.getLayer(l)) });
    if (!fs.length) return null;
    fs.sort((a, b) => hitLayers.indexOf(a.layer.id) - hitLayers.indexOf(b.layer.id));
    return fs[0];
  };
  const stationHoverExtra = (s: StationProps): string => {
    if (s.type === "rain") return ` · 8h ${fmt(rainNow[s.code], 1)}mm`;
    const nk = ((s as any).node as NodeKey | undefined) ?? NAME_TO_NODE[s.name];
    if (nk) {
      if (nk === "BH" || nk === "NH") {
        const vol = srcSim.value.cur(nk).vol;
        return ` · 蓄洪 ${vol.toFixed(0)} 万m³`;
      }
      const lv = srcSim.value.cur(nk).level;
      const fl = RSV_FL[nk];
      const sec = KEY_SECTIONS.find((x) => x.key === nk);
      if (fl != null) return ` · ${lv.toFixed(2)}m (汛限 ${fl.toFixed(2)}m)`;
      if (sec) return ` · ${lv.toFixed(2)}m (警戒 ${sec.warn.toFixed(2)}m)`;
      return ` · ${lv.toFixed(2)}m`;
    }
    const rtSw = realtime.stations[s.code]?.sw;
    if (rtSw != null) return ` · ${Number(rtSw).toFixed(2)}m`;
    return "";
  };
  map.on("click", (e) => {
    const f = pick(e);
    if (f) {
      const s = f.properties as StationProps;
      hoverPop.remove();
      activeDetailStationCode = s.code ?? "";
      selectedPopupStation.value = s;
      selectedPopupNode.value = ((s as any).node as NodeKey | undefined) ?? NAME_TO_NODE[s.name] ?? null;
      popupInitialMetric.value = "level";
      emit("station", s);
      openCustomPopup(s.lon, s.lat, {
        fly: props.customStationPopup && s.type !== "rain",
        zoom: Math.max(map!.getZoom(), 10.9),
      });
      return;
    }
    // 真实二维淹没区局部水深点击探针
    if (props.realInund && props.inund && !prefs.hidden["inundation"] && hasRealInundRaster.value) {
      const probe = queryProbeAtLngLat(e.lngLat.lng, e.lngLat.lat);
      if (probe && probe.hmaxM >= 0.05) {
        hoverPop.remove();
        activeDetailStationCode = "";
        customPopRef?.remove();
        const curCls = classifyDepth(probe.curDepthM);
        const pkCls = classifyDepth(probe.hmaxM);
        const frames = realInundMeta.value?.hourlyFrames;
        const snapshot = frames?.[inundFrameIndex(frames, srcSim.value.hour)] ?? display.value?.stat;
        const curTxt = !snapshot ? "暂无快照" : probe.curDepthM >= 0.05
          ? `<b style="color:${curCls.color}">${probe.curDepthM.toFixed(2)} m</b> <small>(${curCls.desc})</small>`
          : `<b style="color:var(--mut)">0.00 m</b> <small>(当前尚未漫达)</small>`;
        pop
          .setLngLat(e.lngLat)
          .setHTML(
            `<div class="st-pop">` +
              `<h4>局部水深探查</h4>` +
              `<div class="r"><span>探查坐标</span><b>${e.lngLat.lng.toFixed(4)}°E, ${e.lngLat.lat.toFixed(4)}°N</b></div>` +
              `<div class="r"><span>T+${snapshot?.hour ?? srcSim.value.hour.toFixed(1)}h 淹没水深</span><span>${curTxt}</span></div>` +
              (probe.peakHour < 0 ? "" : `<div class="r"><span>过程峰值水深</span><span><b style="color:${pkCls.color}">${probe.hmaxM.toFixed(2)} m</b> <small>@ T+${probe.peakHour}h</small></span></div>`) +
            `</div>`,
          )
          .addTo(map!);
        dirty = true;
        return;
      }
    }
    activeDetailStationCode = "";
    pop.remove();
    customPopRef?.remove();
    dirty = true;
  });

  let hoverT = 0;
  map.on("mousemove", (e) => {
    const now = performance.now();
    if (now - hoverT < 45) return;
    hoverT = now;
    const f = pick(e);
    if (f) {
      map!.getCanvas().style.cursor = "pointer";
      const s = f.properties as StationProps;
      if ((stationPopRef?.isOpen() || customPopRef?.isOpen()) && activeDetailStationCode && s.code === activeDetailStationCode) {
        hoverPop.remove();
        return;
      }
      const extra = stationHoverExtra(s);
      hoverPop.setLngLat([s.lon, s.lat]).setHTML(`<div class="hp-t">${s.name}<span>${TYPE_LABEL[s.type] ?? s.type}${extra}</span></div>`).addTo(map!);
      return;
    }
    // 鼠标悬浮淹没区实时提示局部水深
    if (props.realInund && props.inund && !prefs.hidden["inundation"] && hasRealInundRaster.value) {
      const probe = queryProbeAtLngLat(e.lngLat.lng, e.lngLat.lat);
      const shown = props.inundMode === "hmax" ? (probe?.hmaxM ?? 0) : (probe?.curDepthM ?? 0);
      if (probe && shown >= 0.05) {
        map!.getCanvas().style.cursor = "crosshair";
        const cls = classifyDepth(shown);
        const sub = probe.peakHour < 0 ? "" : props.inundMode === "hmax"
          ? `包络极值 @ T+${probe.peakHour}h`
          : `峰值 ${probe.hmaxM.toFixed(2)}m @ T+${probe.peakHour}h`;
        hoverPop
          .setLngLat(e.lngLat)
          .setHTML(
            `<div class="hp-t"><i class="hp-dot" style="background:${cls.color}"></i>水深 ${shown.toFixed(2)}m (${cls.desc})<span>${sub}</span></div>`,
          )
          .addTo(map!);
        return;
      }
    }
    hoverPop.remove();
    map!.getCanvas().style.cursor = "";
  });
  map.on("mouseout", () => hoverPop.remove());
  map.on("click", "rain-cl", (e: any) => {
    const f = e.features?.[0];
    const src = map!.getSource("rain") as any;
    src.getClusterExpansionZoom(f.properties.cluster_id).then((z: number) => map!.easeTo({ center: f.geometry.coordinates, zoom: z }));
  });

  // ---- 气象云图（驾驶舱） + 流动附着真实河道中心线 + 周边区域标注 ----
  const flowPaths = fl.filter((f) => f.c.length > 2 && f.L > 0.4)
    .map((f, idx) => ({ path: f.c, cum: cumLen(f.c), L: f.L, trunk: f.t, idx }));
  const ctx = cv.value!.getContext("2d")!;
  sizeCvFn = () => {
    if (!cv.value || !wrap.value) return;
    const w = wrap.value.clientWidth;
    const h = wrap.value.clientHeight;
    if (w <= 0 || h <= 0) return;
    if (cv.value.width !== w || cv.value.height !== h) {
      cv.value.width = w;
      cv.value.height = h;
      dirty = true;
    }
  };
  sizeCvFn();
  // 沿河道累计位移，不用模拟时刻乘瞬时流速，避免等待水深帧或切换倍速时水流倒跳。
  let flowDistance = 0;
  let lastFlowTs = 0;
  const loop = (now: number) => {
    raf = requestAnimationFrame(loop);
    if (!active || document.hidden || !map || !mapReady) return;
    const zm = map.getZoom();
    const beaconActive = !!(focusBeacon && now < focusBeacon.until);
    const tyKey = srcSim.value.scenario.typhoonId || met.typhoon || "baihaitun";
    const activeTy = props.typhoonOverlay ? TYPHOONS[tyKey] : null;
    const showCloud = props.rainCloud && !prefs.hidden["rain-cloud"] && cloudGrid.value.length > 0;
    const animateCloud = showCloud && srcSim.value.playing;
    const showFlow = flowPaths.length > 0 && props.flow && !prefs.hidden["mainstem"] && zm >= 7.2;
    const animateFlow = showFlow && srcSim.value.playing;
    if (animateFlow && lastFlowTs) {
      const q = Math.max(0, srcSim.value.reachFlows.main || 0);
      flowDistance += Math.min(0.15, (now - lastFlowTs) / 1000) * (10 + Math.min(10, q / 60));
    }
    lastFlowTs = animateFlow ? now : 0;
    if (!dirty && !beaconActive && !animateFlow && !animateCloud && !activeTy) return;
    dirty = false;

    const w = cv.value!.width, hh = cv.value!.height;
    ctx.clearRect(0, 0, w, hh);

    const visHour = srcSim.value.playing
      ? Math.min(srcSim.value.hours, srcSim.value.hour + ((now - lastHourTs) / 1000) * srcSim.value.speed)
      : srcSim.value.hour;

    // 驾驶舱主底图融入同源 5508 格点降雨云图（随时间轴同步播放）
    if (showCloud && basinRingCoords.length > 0) {
      drawRainCloudLayer({
        ctx,
        map,
        basinRing: basinRingCoords,
        grid: cloudGrid.value,
        gridVersion: cloudGridVer,
        hour: visHour,
        cache: rainCloudCache,
        opacity: 0.54,
      });

      // 当存在显著降水（峰值 >= 1.0 mm/h）时同步标注雨强中心
      const rStat = interpolateRainHourStat(cloudHourStats.value, visHour);
      if (rStat.maxMm >= 1.0) {
        const s = map.project([rStat.lon, rStat.lat] as any);
        const rr = Math.min(38, 10 + rStat.maxMm * 0.85);
        ctx.save();
        const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, rr);
        g.addColorStop(0, "rgba(255,180,84,0.55)");
        g.addColorStop(1, "rgba(255,77,94,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(s.x, s.y, rr, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#ffb454";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 5.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#e9dcb8";
        ctx.font = "600 10.5px Rajdhani, 'Noto Sans CJK SC', sans-serif";
        ctx.fillText(`雨强中心 ${rStat.maxMm.toFixed(1)}mm/h`, s.x + 10, s.y - 7);
        ctx.restore();
      }
    }

    if (zm < 9.35 && !prefs.hidden["surrounding"]) {
      ctx.save();
      ctx.font = "11px 'Noto Sans CJK SC', sans-serif";
      ecLabels.forEach((lb) => {
        const s = map!.project(lb.coords as any);
        if (s.x < 10 || s.y < 10 || s.x > w - 40 || s.y > hh - 10) return;
        if (lb.kind === "sea") {
          ctx.fillStyle = "rgba(58, 224, 255, 0.58)";
          ctx.font = "600 12px 'Noto Sans CJK SC', sans-serif";
          ctx.fillText(lb.name, s.x - 12, s.y);
        } else {
          ctx.fillStyle = "rgba(176, 206, 218, 0.85)";
          ctx.beginPath();
          ctx.arc(s.x, s.y, 2.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.font = "11.5px 'Noto Sans CJK SC', sans-serif";
          ctx.fillText(lb.name, s.x + 6, s.y + 4);
        }
      });
      const bc = map.project([119.81, 30.48] as any);
      ctx.fillStyle = "rgba(107, 245, 255, 0.96)";
      ctx.font = "700 13px 'Noto Sans CJK SC', sans-serif";
      ctx.fillText("东苕溪流域", bc.x - 32, bc.y);
      ctx.restore();
    }

    if (activeTy) {
      ctx.save();
      const fh = srcSim.value.playing && srcSim.value.hours > 0 ? (srcSim.value.hour / srcSim.value.hours) * 72 : ((now * 0.0045) % 72);
      const cur = typhoonAt(activeTy, fh);
      const eye = map.project([cur.lon, cur.lat] as any);
      const scaleRef = Math.abs(map.project([cur.lon + 1.5, cur.lat] as any).x - eye.x);
      const outerR = Math.max(36, scaleRef * 1.4);
      const cg = ctx.createRadialGradient(eye.x, eye.y, 4, eye.x, eye.y, outerR);
      cg.addColorStop(0, "rgba(217,123,255,0.42)");
      cg.addColorStop(0.45, "rgba(58,224,255,0.22)");
      cg.addColorStop(1, "rgba(23,195,207,0)");
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(eye.x, eye.y, outerR, 0, Math.PI * 2);
      ctx.fill();

      const rot = -now * 0.0014;
      for (let arm = 0; arm < 4; arm++) {
        ctx.beginPath();
        for (let k = 0; k <= 24; k++) {
          const prog = k / 24;
          const r = 6 + prog * outerR * 0.85;
          const ang = rot + arm * (Math.PI / 2) + prog * 2.4;
          const px = eye.x + Math.cos(ang) * r;
          const py = eye.y + Math.sin(ang) * r * 0.88;
          k === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
        }
        ctx.strokeStyle = arm % 2 === 0 ? "rgba(107, 245, 255, 0.34)" : "rgba(217, 123, 255, 0.3)";
        ctx.lineWidth = 3.5;
        ctx.lineCap = "round";
        ctx.stroke();
      }

      const pts = activeTy.pts;
      ctx.strokeStyle = "#d97bff";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      pts.forEach((pt, idx) => {
        const s = map!.project([pt[0], pt[1]] as any);
        idx === 0 ? ctx.moveTo(s.x, s.y) : ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
      pts.forEach((pt) => {
        const s = map!.project([pt[0], pt[1]] as any);
        ctx.fillStyle = "#d97bff";
        ctx.beginPath();
        ctx.arc(s.x, s.y, 3, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.fillStyle = "#ff4d5e";
      ctx.beginPath();
      ctx.arc(eye.x, eye.y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#eaf6f9";
      ctx.font = "600 12px 'Noto Sans CJK SC', sans-serif";
      ctx.fillText(`${activeTy.name.split("（")[0]} · 距流域 ${cur.distKm.toFixed(0)}km`, eye.x + 12, eye.y - 8);
      ctx.restore();
    }

    if (beaconActive && focusBeacon) {
      const p = map.project([focusBeacon.lon, focusBeacon.lat] as any);
      const phase = ((now % 900) / 900);
      ctx.save();
      ctx.strokeStyle = "#3ae0ff";
      ctx.lineWidth = 2;
      ctx.globalAlpha = 1 - phase;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8 + phase * 26, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (showFlow) {
      const detailOpen = Boolean(stationPopRef?.isOpen() || customPopRef?.isOpen());
      const flowDim = detailOpen ? 0.52 : 1;
      const trunkCol = "#7ff0ff";
      const trunkHeads: [number, number][] = [];
      const tribHeads: [number, number][] = [];
      const drawBatch = (wantTrunk: boolean, strokeStyle: string, lw: number, alpha: number) => {
        ctx.beginPath();
        flowPaths.forEach((fp) => {
          if (fp.trunk !== wantTrunk) return;
          if (!wantTrunk && zm < 9.5 && fp.L <= 6) return;
          const distance = fp.trunk ? flowDistance : flowDistance * 0.55;
          const pulseLen = Math.min(fp.L * 0.4, fp.trunk ? 10 : 4);
          if (pulseLen < 0.5) return;
          const cycle = fp.L + pulseLen;
          const nP = fp.L > 25 ? 2 : 1;
          for (let i = 0; i < nP; i++) {
            const phase = (fp.idx * 0.37 + i * 0.5) % 1;
            const head = ((distance + phase * cycle) % cycle) - pulseLen * 0.5;
            const from = Math.max(0, head - pulseLen);
            const to = Math.min(fp.L, head);
            if (to <= from) continue;
            const pm = map!.project(pointAt(fp.path, fp.cum, (from + to) / 2) as any);
            if (pm.x < -40 || pm.y < -40 || pm.x > w + 40 || pm.y > hh + 40) continue;
            const p0 = map!.project(pointAt(fp.path, fp.cum, from) as any);
            ctx.moveTo(p0.x, p0.y);
            for (let sIdx = 1; sIdx <= 3; sIdx++) {
              const ks = from + ((to - from) * sIdx) / 3;
              const ps = map!.project(pointAt(fp.path, fp.cum, ks) as any);
              ctx.lineTo(ps.x, ps.y);
              if (sIdx === 3 && head > 0 && head < fp.L) {
                (wantTrunk ? trunkHeads : tribHeads).push([ps.x, ps.y]);
              }
            }
          }
        });
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = lw;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.globalAlpha = alpha * flowDim;
        ctx.stroke();
      };
      drawBatch(false, "#3ae0ff", 1.6, 0.65);
      drawBatch(true, trunkCol, 3, 0.88);
      if (tribHeads.length) {
        ctx.beginPath();
        for (const [x, y] of tribHeads) {
          ctx.moveTo(x + 1.6, y);
          ctx.arc(x, y, 1.6, 0, Math.PI * 2);
        }
        ctx.fillStyle = "#3ae0ff";
        ctx.globalAlpha = 0.8 * flowDim;
        ctx.fill();
      }
      if (trunkHeads.length) {
        ctx.beginPath();
        for (const [x, y] of trunkHeads) {
          ctx.moveTo(x + 2.6, y);
          ctx.arc(x, y, 2.6, 0, Math.PI * 2);
        }
        ctx.fillStyle = trunkCol;
        ctx.globalAlpha = 0.92 * flowDim;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  };
  raf = requestAnimationFrame(loop);
  ro = new ResizeObserver(() => {
    if (!wrap.value) return;
    const w = wrap.value.clientWidth;
    const h = wrap.value.clientHeight;
    if (w <= 0 || h <= 0) return;
    if (w !== lastMapW || h !== lastMapH) {
      lastMapW = w;
      lastMapH = h;
      map?.resize();
      sizeCvFn?.();
    }
  });
  ro.observe(wrap.value!);
});
onActivated(() => {
  active = true;
  dirty = true;
  lastHourTs = performance.now();
  nextTick(() => {
    if (wrap.value) {
      const w = wrap.value.clientWidth;
      const h = wrap.value.clientHeight;
      if (w > 0 && h > 0 && (w !== lastMapW || h !== lastMapH)) {
        lastMapW = w;
        lastMapH = h;
        map?.resize();
      }
    }
    sizeCvFn?.();
    if (map && props.source === "workspace" && viewMode.value === "basin" && wf.basinCamera) {
      const c = map.getCenter();
      const dz = Math.abs(map.getZoom() - wf.basinCamera.zoom);
      const dc = Math.abs(c.lng - wf.basinCamera.center[0]) + Math.abs(c.lat - wf.basinCamera.center[1]);
      if (dz > 1e-4 || dc > 1e-4) {
        syncingCam = true;
        map.jumpTo({ center: wf.basinCamera.center, zoom: wf.basinCamera.zoom });
        syncingCam = false;
      }
    }
    updateInundation(true);
    void renderRealInundFrame(true);
  });
});
onDeactivated(() => {
  active = false;
  releaseFrame?.();
  clearTimeout(retryDepth);nativeLayer.cancel();
});
onUnmounted(() => {
  ++renderRevision;
  releaseFrame?.();
  clearTimeout(retryDepth);nativeLayer.cancel();
  imgCache.clear();
  cancelAnimationFrame(raf);
  ro?.disconnect();
  hoverPopRef?.remove();
  customPopRef?.remove();
  stationPopRef?.remove();
  map?.remove();
  map = null;
  hoverPopRef = null;
  customPopRef = null;
  stationPopRef = null;
  activeDetailStationCode = "";
  mapReady = false;
});
</script>

<style scoped>
.map-wrap { position: relative; width: 100%; height: 100%; overflow: hidden; background: #020b14; }
.map-el { position: absolute; inset: 0; }
.flow-cv { position: absolute; inset: 0; pointer-events: none; z-index: 5; }
.map-ctl { position: absolute; top: 10px; right: 10px; z-index: 12; display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.lg-q { width: 100%; font-size: 11.5px; padding: 3px 7px; }
.lg-list { display: flex; flex-direction: column; gap: 3px; max-height: 130px; overflow: auto; }
.lg-hit { display: flex; justify-content: space-between; gap: 8px; padding: 3px 6px; font-size: 12px; color: var(--ink); border: 1px solid transparent; border-radius: 3px; text-align: left; }
.lg-hit:hover { border-color: var(--line-bright); background: rgba(23, 195, 207, 0.08); }
.empty { color: var(--mut2); font-size: 11px; }
.legend {
  position: absolute; right: 10px; bottom: 96px; z-index: 11; width: 238px;
  background: rgba(4, 18, 28, 0.94); border: 1px solid var(--line); border-radius: 4px;
}
.legend.fold { width: auto; }
.lg-h { display: flex; align-items: center; gap: 7px; width: 100%; padding: 6px 10px; font-size: 12px; font-weight: 700; letter-spacing: 0.08em; color: var(--ink); }
.lg-h .bar { width: 3px; height: 12px; background: linear-gradient(180deg, var(--cyan), var(--aqua)); }
.lg-h .lab { margin-left: auto; }
.lg-b { padding: 2px 10px 8px; display: flex; flex-direction: column; gap: 3px; max-height: 470px; overflow: auto; }
.lg-r { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--mut); cursor: pointer; }
.lg-r input { margin: 0; cursor: pointer; }
.lg-r.off { opacity: 0.4; }
.lg-r.off span { text-decoration: line-through; }
.lg-r i { margin-left: auto; font-style: normal; color: var(--mut2); font-size: 11px; }
.lg-cloud-sub {
  margin: 1px 0 3px 18px;
  padding: 5px 6px;
  border-radius: 3px;
  background: rgba(6, 28, 42, 0.72);
  border: 1px solid rgba(58, 224, 255, 0.22);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.lcs-stat {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px;
  font-size: 10.5px;
  color: var(--cyan);
}
.lcs-stat b { color: #eaf6f9; font-size: 11px; }
.lcs-stat small { color: var(--mut); font-size: 9.5px; }
.lcs-bins {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 3px 4px;
}
.lcs-b {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 9.5px;
  color: var(--mut);
  font-family: var(--font-num);
}
.lcs-b i { width: 8px; height: 6px; border-radius: 1.5px; flex-shrink: 0; }
.lcs-b em { font-style: normal; white-space: nowrap; }
.lg-note { margin-top: 4px; font-size: 9.5px; border-top: 1px dashed rgba(18, 69, 90, 0.6); padding-top: 4px; }
</style>
<style>
.st-pop { font-family: var(--font-cjk); min-width: 220px; }
.st-pop h4 { display: flex; align-items: center; gap: 8px; font-size: 14px; color: #eaf6f9; margin-bottom: 6px; padding-right: 22px; }
.st-pop .r { display: flex; justify-content: space-between; gap: 12px; font-size: 12px; color: #8fb0bd; padding: 2px 0; }
.st-pop .r b { color: #eaf6f9; font-family: var(--font-num); font-size: 13px; }
.st-pop .r small { color: #8fb0bd; font-size: 11px; }
.st-pop .lab { margin-top: 4px; }
.maplibregl-popup { z-index: 18 !important; }
.maplibregl-popup.hover-pop { z-index: 16 !important; }
.maplibregl-popup.st-detail-pop { z-index: 22 !important; }
.maplibregl-popup-content {
  background: rgba(3, 15, 25, 0.97) !important;
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 1px solid rgba(58, 224, 255, 0.5) !important;
  border-radius: 6px !important;
  padding: 10px 12px !important;
  box-shadow: 0 14px 38px rgba(0, 0, 0, 0.85), 0 0 0 1px rgba(2, 12, 21, 0.92), 0 0 18px rgba(23, 195, 207, 0.16) !important;
}
.maplibregl-popup-anchor-top .maplibregl-popup-tip,
.maplibregl-popup-anchor-top-left .maplibregl-popup-tip,
.maplibregl-popup-anchor-top-right .maplibregl-popup-tip { border-bottom-color: rgba(58, 224, 255, 0.65) !important; }
.maplibregl-popup-anchor-bottom .maplibregl-popup-tip,
.maplibregl-popup-anchor-bottom-left .maplibregl-popup-tip,
.maplibregl-popup-anchor-bottom-right .maplibregl-popup-tip { border-top-color: rgba(58, 224, 255, 0.65) !important; }
.maplibregl-popup-anchor-left .maplibregl-popup-tip { border-right-color: rgba(58, 224, 255, 0.65) !important; }
.maplibregl-popup-anchor-right .maplibregl-popup-tip { border-left-color: rgba(58, 224, 255, 0.65) !important; }
.maplibregl-popup-close-button {
  top: 6px !important; right: 6px !important;
  width: 22px; height: 22px; line-height: 20px; text-align: center;
  border-radius: 3px !important;
  color: #8fb0bd !important; font-size: 16px !important;
  transition: background 0.15s, color 0.15s;
}
.maplibregl-popup-close-button:hover {
  background: rgba(58, 224, 255, 0.16) !important;
  color: #eaf6f9 !important;
}
.hover-pop .maplibregl-popup-content {
  padding: 5px 10px !important;
  background: rgba(3, 15, 25, 0.96) !important;
  border-color: rgba(58, 224, 255, 0.55) !important;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.72) !important;
}
.hp-t { font-size: 12px; color: #eaf6f9; font-weight: 700; display: flex; gap: 7px; align-items: center; }
.hp-t span { font-weight: 400; color: #8fb0bd; font-size: 11px; }
.hp-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
</style>
