<template>
  <div class="metm">
    <MapCanvas
      :flow="false"
      :inund="false"
      :stations="false"
      :initial-view="met.layers.typhoon && met.typhoon ? 'typhoon' : 'basin'"
      :show-view-btns="false"
      :fold-legend="true"
    >
      <template #overlay>
        <canvas ref="cv" class="met-cv"></canvas>
        <div class="met-ctl">
          <div class="seg">
            <button :class="{ on: met.layers.cloud }" @click="met.layers.cloud = !met.layers.cloud">雨量云图</button>
            <button :class="{ on: met.layers.center }" @click="met.layers.center = !met.layers.center">雨强中心</button>
            <button
              :class="{ on: hasTyphoon && met.layers.typhoon, 'is-disabled': !hasTyphoon }"
              :disabled="!hasTyphoon"
              :title="hasTyphoon ? '切换台风路径显示' : '当前气象预报无台风活动'"
              @click="toggleTyphoonLayer"
            >
              台风路径
            </button>
          </div>
          <div v-if="hasTyphoon" class="seg">
            <button :class="{ on: scope === 'typhoon' }" @click="setScope('typhoon')">洋面全景</button>
            <button :class="{ on: scope === 'basin' }" @click="setScope('basin')">流域特写</button>
          </div>
          <span class="met-live-pill">
            <b>{{ currentHourStat.maxMm >= 0.5 ? `峰值雨强 ${currentHourStat.maxMm.toFixed(1)} mm/h` : `微弱降水 ${currentHourStat.maxMm.toFixed(2)} mm/h` }}</b>
            <small>面均 {{ currentHourStat.meanMm < 1 ? currentHourStat.meanMm.toFixed(2) : currentHourStat.meanMm.toFixed(1) }} mm/h</small>
          </span>
        </div>

        <div class="met-bins">
          <span class="lab">雨强 mm/h</span>
          <span v-for="b in RAIN_BINS" :key="b.label" class="bin"><i :style="{ background: b.color }"></i>{{ b.label }}</span>
        </div>

        <div class="met-play">
          <button class="btn primary sm" @click="met.playing = !met.playing">{{ met.playing ? "❚❚" : "▶" }}</button>
          <input type="range" min="0" :max="maxHorizon" step="0.5" v-model.number="met.fh" style="flex:1" />
          <span class="num fh">T+{{ Math.min(maxHorizon, met.fh).toFixed(0) }}/{{ maxHorizon }}h</span>
        </div>
      </template>
    </MapCanvas>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import MapCanvas from "../components/MapCanvas.vue";
import { D } from "../lib/data";
import { mulberry } from "../lib/geo";
import { RAIN_BINS } from "../lib/mapRegistry";
import { TYPHOONS, typhoonAt, tyGrade } from "../lib/meteo";
import { getScenarioGrid5508 } from "../lib/realModelV4";
import { useMet } from "../stores/met";
import { useSim } from "../stores/sim";
import { useDataV4 } from "../stores/dataV4";
import type { Map as MLMap } from "maplibre-gl";

const GRID_ROWS = 81;
const GRID_COLS = 68;
// dongtiaoxi_001deg_v1 精确地理边界：[west, south, east, north]
const GRID_BOUNDS: [number, number, number, number] = [119.46, 30.09, 120.14, 30.90];

interface HourCenterStat {
  lon: number;
  lat: number;
  maxMm: number;
  meanMm: number;
}

const met = useMet();
const sim = useSim();
const dataV4 = useDataV4();
const cv = ref<HTMLCanvasElement>();
const off = document.createElement("canvas");

const activeGrid = shallowRef<number[][]>([]);
const hourStats = shallowRef<HourCenterStat[]>([]);
const inBasinIndices = shallowRef<number[]>([]);
let gridVersion = 0;
let renderedGridVersion = -1;

const maxHorizon = computed(() => Math.max(6, sim.scenario?.hours || 24));

const currentHourStat = computed<HourCenterStat>(() => {
  const arr = hourStats.value;
  if (!arr.length) return { lon: 119.86, lat: 30.38, maxMm: 0, meanMm: 0 };
  const hIdx = Math.max(0, Math.min(arr.length - 1, Math.floor(met.fh)));
  const hNext = Math.min(arr.length - 1, hIdx + 1);
  const frac = Math.max(0, Math.min(1, met.fh - hIdx));
  const a = arr[hIdx];
  const b = arr[hNext];
  return {
    lon: a.lon + (b.lon - a.lon) * frac,
    lat: a.lat + (b.lat - a.lat) * frac,
    maxMm: a.maxMm + (b.maxMm - a.maxMm) * frac,
    meanMm: a.meanMm + (b.meanMm - a.meanMm) * frac,
  };
});

const forecastTyphoonId = computed(() => {
  if (sim.isHistorical) return "";
  const fc = dataV4.forecastCatalog?.items.find((f) => f.forecastId === sim.scenarioId);
  return fc?.overlays?.typhoonTrack?.typhoonId || sim.scenario.typhoonId || "";
});
const hasTyphoon = computed(() => Boolean(forecastTyphoonId.value));
const ty = computed(() => (hasTyphoon.value && met.typhoon ? TYPHOONS[met.typhoon] : null));
const scope = ref<"typhoon" | "basin">("basin");

function toggleTyphoonLayer() {
  if (!hasTyphoon.value) return;
  met.layers.typhoon = !met.layers.typhoon;
}

let raf = 0;
let ro: ResizeObserver | null = null;
let boundMap: MLMap | null = null;
let sizeFn: (() => void) | null = null;
let active = true;
let dirty = true;
let renderFh = met.fh;
let lastSyncedVal = met.fh;
let lastFrameTs = 0;
let lastSyncTs = 0;
let lastRainSlot = -1;
let rainImg: ImageData | null = null;
let basinRing: [number, number][] = [];
let basinBounds: [[number, number], [number, number]] = [[119.48, 30.11], [120.13, 30.87]];

const getMap = () => (cv.value?.parentElement?.querySelector(".map-el") as any)?.__map as MLMap | undefined;
const markDirty = () => { dirty = true; };

const BIN_RGBA = RAIN_BINS.map((b) => {
  const n = parseInt(b.color.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
});

function setScope(next: "typhoon" | "basin") {
  scope.value = next;
  dirty = true;
  const m = getMap();
  if (!m) return;
  if (next === "typhoon") m.flyTo({ center: [121.55, 29.55], zoom: 6.1, duration: 900 });
  else m.fitBounds(basinBounds, { padding: 46, duration: 900 });
}

function computeHourlyCenters(grid: number[][], maskIndices: number[]): { stats: HourCenterStat[]; peakHour: number } {
  const stats: HourCenterStat[] = [];
  let globalPeakH = 0;
  let globalPeakVal = -1;
  const useMask = maskIndices.length > 0;

  for (let h = 0; h < grid.length; h++) {
    const row = grid[h];
    let sumMm = 0;
    let maxMm = 0;
    let wLon = 0;
    let wLat = 0;
    let wTotal = 0;
    const count = useMask ? maskIndices.length : row.length;

    for (let k = 0; k < count; k++) {
      const idx = useMask ? maskIndices[k] : k;
      const v = row[idx] ?? 0;
      sumMm += v;
      if (v > maxMm) maxMm = v;
      if (v > 0.05) {
        const r = Math.floor(idx / GRID_COLS);
        const c = idx % GRID_COLS;
        const lat = 30.895 - r * 0.01;
        const lon = 119.465 + c * 0.01;
        const w = v * v;
        wLon += lon * w;
        wLat += lat * w;
        wTotal += w;
      }
    }

    const meanMm = count > 0 ? sumMm / count : 0;
    if (meanMm > globalPeakVal) {
      globalPeakVal = meanMm;
      globalPeakH = h;
    }

    stats.push({
      lon: wTotal > 0 ? wLon / wTotal : 119.84,
      lat: wTotal > 0 ? wLat / wTotal : 30.38,
      maxMm,
      meanMm,
    });
  }
  return { stats, peakHour: globalPeakH };
}

async function reloadScenarioGrid() {
  const sc = sim.scenario;
  if (!sc) return;
  const reqVer = ++gridVersion;
  const [grid, meta] = await Promise.all([
    getScenarioGrid5508(sc),
    dataV4.ensureRainGridMeta().catch(() => null),
  ]);
  if (reqVer !== gridVersion) return;

  if (meta?.inBasinIndices?.length) {
    inBasinIndices.value = meta.inBasinIndices;
  }
  activeGrid.value = grid;
  const { stats, peakHour } = computeHourlyCenters(grid, inBasinIndices.value);
  hourStats.value = stats;

  // 切换降雨情景时，将预览指针定位到该场降雨的主雨峰时刻，让用户第一时间直观看到该情景的真实雨带空间形态
  const targetFh = Math.max(0, Math.min(sc.hours, peakHour));
  met.fh = targetFh;
  renderFh = targetFh;
  lastSyncedVal = targetFh;
  lastRainSlot = -1;
  dirty = true;
}

watch(
  () => [
    sim.scenario?.id,
    sim.scenario?.hours,
    sim.scenario?.totals?.QS,
    sim.scenario?.totals?.STZ,
    sim.scenario?.totals?.SL,
    sim.scenario?.totals?.PL,
    sim.scenario?.double,
  ],
  () => {
    void reloadScenarioGrid();
  },
  { immediate: true },
);

watch(
  forecastTyphoonId,
  (tid) => {
    if (tid) {
      met.typhoon = tid;
      met.layers.typhoon = true;
      setScope("typhoon");
    } else {
      met.typhoon = "";
      met.layers.typhoon = false;
      setScope("basin");
    }
  },
  { immediate: true },
);

watch(
  [() => met.layers.typhoon, () => met.typhoon],
  ([show, id]) => {
    dirty = true;
    setScope(show && id ? "typhoon" : "basin");
  },
);

watch(() => met.fh, (v) => {
  const clamped = Math.max(0, Math.min(maxHorizon.value, v));
  if (Math.abs(clamped - lastSyncedVal) > 0.01) {
    renderFh = clamped;
    lastSyncedVal = clamped;
    dirty = true;
  }
});

watch(() => met.playing, (p) => {
  if (p) { lastFrameTs = 0; dirty = true; }
});
watch(() => met.layers, () => { dirty = true; }, { deep: true });

// 柔和云团自然纹理微扰（保持各格点真实雨强量级不变，消除 0.01° 方格锯齿感）
const rnd = mulberry(17);
const NG = 28;
const noise = Array.from({ length: NG * NG }, () => rnd());
function nval(x: number, y: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const g = (a: number, b: number) => noise[((b % NG) + NG) % NG * NG + (((a % NG) + NG) % NG)];
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  return g(xi, yi) * (1 - sx) * (1 - sy) + g(xi + 1, yi) * sx * (1 - sy) + g(xi, yi + 1) * (1 - sx) * sy + g(xi + 1, yi + 1) * sx * sy;
}

function sampleGridBilinear(rowA: number[], rowB: number[], fracH: number, gr: number, gc: number): number {
  const r0 = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(gr)));
  const r1 = Math.max(0, Math.min(GRID_ROWS - 1, r0 + 1));
  const c0 = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(gc)));
  const c1 = Math.max(0, Math.min(GRID_COLS - 1, c0 + 1));
  const fr = gr - r0;
  const fc = gc - c0;

  const at = (arr: number[], r: number, c: number) => arr[r * GRID_COLS + c] ?? 0;
  const interp2d = (arr: number[]) => {
    const v00 = at(arr, r0, c0);
    const v01 = at(arr, r0, c1);
    const v10 = at(arr, r1, c0);
    const v11 = at(arr, r1, c1);
    return (v00 * (1 - fc) + v01 * fc) * (1 - fr) + (v10 * (1 - fc) + v11 * fc) * fr;
  };

  if (fracH <= 0.001 || rowA === rowB) return interp2d(rowA);
  return interp2d(rowA) * (1 - fracH) + interp2d(rowB) * fracH;
}

onMounted(async () => {
  met.mount();
  const basin = await D.basin();
  basinRing = basin.features[0].geometry.coordinates[0];
  const lngs = basinRing.map((p) => p[0]), lats = basinRing.map((p) => p[1]);
  basinBounds = [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]];
  if (!cv.value) return;
  const wrap = cv.value.parentElement!;
  sizeFn = () => {
    if (!cv.value) return;
    cv.value.width = wrap.clientWidth;
    cv.value.height = wrap.clientHeight;
    dirty = true;
  };
  sizeFn();
  ro = new ResizeObserver(sizeFn);
  ro.observe(wrap);
  const ctx = cv.value.getContext("2d")!;

  const loop = (now: number) => {
    raf = requestAnimationFrame(loop);
    if (!active || document.hidden) {
      lastFrameTs = 0;
      return;
    }
    const dt = lastFrameTs ? Math.min(0.05, (now - lastFrameTs) / 1000) : 0;
    lastFrameTs = now;
    const H = maxHorizon.value;
    if (met.playing) {
      renderFh = (renderFh + dt * Math.max(2.2, H / 16)) % H;
      dirty = true;
      if (now - lastSyncTs >= 150) {
        lastSyncedVal = renderFh;
        met.fh = renderFh;
        lastSyncTs = now;
      }
    }
    const m = getMap();
    const mapReady = Boolean((cv.value?.parentElement?.querySelector(".map-el") as any)?.__mapReady);
    if (!m || !mapReady || !cv.value) return;
    if (wrap.clientWidth > 0 && wrap.clientHeight > 0 && (cv.value.width !== wrap.clientWidth || cv.value.height !== wrap.clientHeight)) {
      sizeFn?.();
    }
    if (boundMap !== m) {
      boundMap?.off("move", markDirty);
      boundMap?.off("zoom", markDirty);
      boundMap = m;
      m.on("move", markDirty);
      m.on("zoom", markDirty);
      dirty = true;
    }
    const animateTy = met.layers.typhoon && !!ty.value;
    if (!dirty && !animateTy) return;
    dirty = false;

    const w = cv.value.width, h = cv.value.height;
    ctx.clearRect(0, 0, w, h);
    const t = Math.max(0, Math.min(H, renderFh));
    const grid = activeGrid.value;

    // 1) 基于当前所选情景真实 H × 5508 网格输入的双线性云图渲染
    if (met.layers.cloud && grid.length > 0) {
      const ring = new Path2D();
      basinRing.forEach((p, i) => {
        const s = m.project(p as any);
        if (i === 0) ring.moveTo(s.x, s.y); else ring.lineTo(s.x, s.y);
      });
      ring.closePath();

      const ow = GRID_COLS * 3; // 204
      const oh = GRID_ROWS * 3; // 243
      const slot = Math.round(t * 2); // 半小时粒度平滑插值更新

      if (off.width !== ow || off.height !== oh || slot !== lastRainSlot || renderedGridVersion !== gridVersion) {
        if (off.width !== ow || off.height !== oh) {
          off.width = ow;
          off.height = oh;
          rainImg = null;
        }
        const octx = off.getContext("2d")!;
        if (!rainImg) rainImg = octx.createImageData(ow, oh);
        const data = rainImg.data;
        data.fill(0);

        const h0 = Math.max(0, Math.min(grid.length - 1, Math.floor(t)));
        const h1 = Math.max(0, Math.min(grid.length - 1, h0 + 1));
        const fracH = Math.max(0, Math.min(1, t - h0));
        const rowA = grid[h0];
        const rowB = grid[h1];

        for (let iy = 0; iy < oh; iy++) {
          const gr = (iy / (oh - 1)) * (GRID_ROWS - 1);
          for (let ix = 0; ix < ow; ix++) {
            const gc = (ix / (ow - 1)) * (GRID_COLS - 1);
            const rawMm = sampleGridBilinear(rowA, rowB, fracH, gr, gc);
            if (rawMm < 0.03) continue;

            // 自然云系边缘微纹理（±12%），不改变真实雨量等级空间格局
            const tex = 0.88 + 0.24 * nval(ix * 0.14 - t * 0.08, iy * 0.14 - t * 0.05);
            const r = rawMm * tex;
            const pIdx = (iy * ow + ix) * 4;

            if (r < 0.5) {
              // 0.03~0.5 mm/h 零星微雨（如 FC-NORMAL-24H 实况外延）显示极淡薄雾，与强暴雨严格区分
              data[pIdx] = 58;
              data[pIdx + 1] = 210;
              data[pIdx + 2] = 245;
              data[pIdx + 3] = Math.min(72, Math.round(r * 135));
              continue;
            }

            let bi = RAIN_BINS.length - 1;
            for (let k = 0; k < RAIN_BINS.length; k++) {
              if (r >= RAIN_BINS[k].min && r < RAIN_BINS[k].max) {
                bi = k;
                break;
              }
            }
            const rgb = BIN_RGBA[bi];
            data[pIdx] = rgb[0];
            data[pIdx + 1] = rgb[1];
            data[pIdx + 2] = rgb[2];
            data[pIdx + 3] = Math.min(245, 165 + bi * 14);
          }
        }
        octx.putImageData(rainImg, 0, 0);
        lastRainSlot = slot;
        renderedGridVersion = gridVersion;
      }

      const pTL = m.project([GRID_BOUNDS[0], GRID_BOUNDS[3]] as any);
      const pBR = m.project([GRID_BOUNDS[2], GRID_BOUNDS[1]] as any);
      ctx.save();
      ctx.clip(ring);
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = 0.62;
      ctx.drawImage(off, 0, 0, ow, oh, pTL.x, pTL.y, pBR.x - pTL.x, pBR.y - pTL.y);
      ctx.restore();
    }

    // 2) 基于真实 5508 雨格计算的雨强中心与移动轨迹（微雨 < 1.0 mm/h 时不绘制虚假暴雨靶心）
    if (met.layers.center && hourStats.value.length > 0) {
      const stats = hourStats.value;
      const curStat = currentHourStat.value;
      const activeHours = stats
        .map((st, idx) => ({ ...st, h: idx }))
        .filter((st) => st.maxMm >= 1.0);

      if (activeHours.length >= 2) {
        ctx.save();
        ctx.strokeStyle = "rgba(233,220,184,0.75)";
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        let started = false;
        for (const pt of activeHours) {
          if (pt.h > t) break;
          const s = m.project([pt.lon, pt.lat] as any);
          if (!started) { ctx.moveTo(s.x, s.y); started = true; } else ctx.lineTo(s.x, s.y);
        }
        ctx.stroke();

        ctx.strokeStyle = "rgba(58,224,255,0.68)";
        ctx.beginPath();
        started = false;
        for (const pt of activeHours) {
          if (pt.h < t) continue;
          const s = m.project([pt.lon, pt.lat] as any);
          if (!started) { ctx.moveTo(s.x, s.y); started = true; } else ctx.lineTo(s.x, s.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      if (curStat.maxMm >= 1.0) {
        ctx.save();
        const s = m.project([curStat.lon, curStat.lat] as any);
        const rr = Math.min(44, 12 + curStat.maxMm * 0.95);
        const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, rr);
        g.addColorStop(0, "rgba(255,180,84,0.62)");
        g.addColorStop(1, "rgba(255,77,94,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(s.x, s.y, rr, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = "#ffb454";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(s.x - 12, s.y);
        ctx.lineTo(s.x + 12, s.y);
        ctx.moveTo(s.x, s.y - 12);
        ctx.lineTo(s.x, s.y + 12);
        ctx.stroke();

        ctx.fillStyle = "#e9dcb8";
        ctx.font = "600 11px Rajdhani, 'Noto Sans CJK SC', sans-serif";
        ctx.fillText(`雨强中心 T+${t.toFixed(0)}h · ${curStat.maxMm.toFixed(1)}mm/h`, s.x + 14, s.y - 10);
        ctx.restore();
      }
    }

    // 3) 台风路径层（仅当实时/预报确有台风路径数据时启用）
    if (met.layers.typhoon && ty.value) {
      ctx.save();
      const pts = ty.value.pts;
      const cur = typhoonAt(ty.value, (t / H) * 72);
      const eye = m.project([cur.lon, cur.lat] as any);
      const scaleRef = Math.abs(m.project([cur.lon + 1.5, cur.lat] as any).x - eye.x);
      const outerR = Math.max(36, scaleRef * 1.45);
      const innerR = outerR * 0.42;

      const cg = ctx.createRadialGradient(eye.x, eye.y, 4, eye.x, eye.y, outerR);
      cg.addColorStop(0, "rgba(217,123,255,0.42)");
      cg.addColorStop(0.35, "rgba(74,163,255,0.26)");
      cg.addColorStop(0.7, "rgba(23,195,207,0.14)");
      cg.addColorStop(1, "rgba(23,195,207,0)");
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(eye.x, eye.y, outerR, 0, Math.PI * 2);
      ctx.fill();

      const rot = -now * 0.0014;
      for (let arm = 0; arm < 4; arm++) {
        ctx.beginPath();
        for (let k = 0; k <= 28; k++) {
          const prog = k / 28;
          const r = 6 + prog * outerR * 0.88;
          const ang = rot + arm * (Math.PI / 2) + prog * 2.4;
          const px = eye.x + Math.cos(ang) * r;
          const py = eye.y + Math.sin(ang) * r * 0.88;
          k === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
        }
        ctx.strokeStyle = arm % 2 === 0 ? "rgba(107, 245, 255, 0.34)" : "rgba(217, 123, 255, 0.30)";
        ctx.lineWidth = 4;
        ctx.lineCap = "round";
        ctx.stroke();
      }

      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = "rgba(58, 224, 255, 0.55)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(eye.x, eye.y, outerR * 0.72, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255, 180, 84, 0.65)";
      ctx.beginPath();
      ctx.arc(eye.x, eye.y, innerR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      const aheadIdx = Math.min(pts.length - 1, cur.idx + 1);
      ctx.strokeStyle = "#e082ff";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      for (let i = 0; i <= cur.idx; i++) {
        const s = m.project([pts[i][0], pts[i][1]] as any);
        i === 0 ? ctx.moveTo(s.x, s.y) : ctx.lineTo(s.x, s.y);
      }
      ctx.lineTo(eye.x, eye.y);
      ctx.stroke();

      ctx.strokeStyle = "rgba(58, 224, 255, 0.85)";
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(eye.x, eye.y);
      for (let i = aheadIdx; i < pts.length; i++) {
        const s = m.project([pts[i][0], pts[i][1]] as any);
        ctx.lineTo(s.x, s.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      const label = `${ty.value.name.split("（")[0]} · ${cur.wind.toFixed(0)}级(${tyGrade(cur.wind)}) · 距瓶窑 ${cur.distKm.toFixed(0)}km`;
      ctx.font = "600 11.5px Rajdhani, 'Noto Sans CJK SC', sans-serif";
      const tw = ctx.measureText(label).width;
      const bx = Math.min(w - tw - 24, eye.x + 16), by = Math.max(54, eye.y - 26);
      ctx.fillStyle = "rgba(4, 18, 28, 0.88)";
      ctx.strokeStyle = "rgba(217, 123, 255, 0.7)";
      ctx.fillRect(bx, by, tw + 14, 22);
      ctx.strokeRect(bx, by, tw + 14, 22);
      ctx.fillStyle = "#eaf6f9";
      ctx.fillText(label, bx + 7, by + 15);
      ctx.restore();
    }
  };
  raf = requestAnimationFrame(loop);
});

onActivated(() => {
  active = true;
  lastFrameTs = 0;
  dirty = true;
  nextTick(() => {
    sizeFn?.();
    const m = getMap();
    m?.resize();
  });
});

onDeactivated(() => {
  active = false;
  lastFrameTs = 0;
});

onUnmounted(() => {
  cancelAnimationFrame(raf);
  ro?.disconnect();
  boundMap?.off("move", markDirty);
  boundMap?.off("zoom", markDirty);
  boundMap = null;
  met.unmount();
});
</script>

<style scoped>
.metm { position: relative; height: 100%; min-height: 0; border: 1px solid var(--line); border-radius: 4px; overflow: hidden; }
.met-cv { position: absolute; inset: 0; z-index: 6; pointer-events: none; }
.met-ctl { position: absolute; top: 10px; left: 10px; z-index: 10; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; max-width: 66%; }
.met-ctl button.is-disabled,
.met-ctl button:disabled {
  opacity: 0.36;
  cursor: not-allowed !important;
  color: var(--mut2) !important;
  background: rgba(8, 22, 32, 0.55) !important;
  pointer-events: auto;
}
.met-live-pill {
  display: inline-flex;
  align-items: baseline;
  gap: 7px;
  padding: 4px 9px;
  border-radius: 3px;
  background: rgba(4, 18, 28, 0.88);
  border: 1px solid rgba(58, 224, 255, 0.32);
  font-size: 11px;
  color: var(--cyan);
  font-family: var(--font-num);
}
.met-live-pill b { font-weight: 700; color: #fff; }
.met-live-pill small { color: var(--mut); font-size: 10.5px; }
.met-bins {
  position: absolute; top: 46px; right: 10px; z-index: 10; display: flex; gap: 7px; align-items: center;
  padding: 4px 9px; background: rgba(4, 18, 28, 0.85); border: 1px solid var(--line); border-radius: 3px;
  font-size: 10px; color: var(--mut); font-family: var(--font-num);
}
.met-bins .bin { display: inline-flex; align-items: center; gap: 3px; }
.met-bins .bin i { width: 12px; height: 8px; border-radius: 2px; }
.met-play { position: absolute; left: 10px; right: 10px; bottom: 34px; z-index: 10; display: flex; gap: 10px; align-items: center; padding: 7px 12px; background: rgba(4, 18, 28, 0.88); border: 1px solid var(--line); border-radius: 4px; }
.fh { color: var(--sand); font-size: 15px; min-width: 78px; text-align: right; }
</style>
