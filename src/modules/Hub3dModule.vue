<template>
  <div class="hub" ref="rootEl">
    <div class="scene" ref="sceneEl"></div>
    <div class="ctl panel" v-show="showCtl">
      <div class="panel-h"><span class="bar"></span><h3>孪生体控制台</h3>
        <button class="btn ghost sm" style="margin-left:auto" @click="showCtl = false">✕</button>
      </div>
      <div class="panel-b ctl-b">
        <div class="cg">
          <label>闸门开度 <b class="num">{{ (ctl.opening * 100).toFixed(0) }}%</b></label>
          <input type="range" min="0" max="1" step="0.01" v-model.number="ctl.opening" :disabled="ctl.link" />
          <label>上游水位 <b class="num">{{ ctl.level.toFixed(2) }} m</b></label>
          <input type="range" min="3" max="8" step="0.05" v-model.number="ctl.level" :disabled="ctl.link" />
          <label>流速倍率 <b class="num">{{ ctl.speed.toFixed(1) }}×</b></label>
          <input type="range" min="0.2" max="3" step="0.1" v-model.number="ctl.speed" />
          <label>粒子密度 <b class="num">{{ ctl.density }}</b></label>
          <input type="range" min="100" max="800" step="20" v-model.number="ctl.density" />
          <label>太阳方位 <b class="num">{{ ctl.sun.toFixed(0) }}°</b></label>
          <input type="range" min="0" max="360" step="1" v-model.number="ctl.sun" />
          <label>光照强度 <b class="num">{{ ctl.intensity.toFixed(1) }}</b></label>
          <input type="range" min="0.2" max="2.5" step="0.1" v-model.number="ctl.intensity" />
          <label>地形夸张 <b class="num">{{ ctl.exag.toFixed(0) }}×</b></label>
          <input type="range" min="2" max="12" step="1" v-model.number="ctl.exag" />
        </div>
        <div class="ct-row">
          <button class="btn sm" :class="{ primary: ctl.wire }" @click="ctl.wire = !ctl.wire">线框</button>
          <button class="btn sm" :class="{ primary: ctl.link }" @click="ctl.link = !ctl.link">模拟联动</button>
          <button class="btn sm warn" @click="surge">风暴潮</button>
          <button class="btn sm ghost" @click="reset">复位</button>
        </div>
        <div class="lab" style="margin:8px 0 4px">相机预设</div>
        <div class="ct-row">
          <button v-for="c in CAMS" :key="c.id" class="btn sm" @click="flyTo(c.id)">{{ c.label }}</button>
        </div>
        <div class="ct-row" style="margin-top:8px">
          <button class="btn sm" @click="exportPng">导出 PNG</button>
          <span class="lab" style="align-self:center">ORBIT · 拖拽旋转 / 滚轮缩放</span>
        </div>
      </div>
    </div>
    <button v-if="!showCtl" class="btn sm ctl-open" @click="showCtl = true">控制台</button>
    <div class="info" v-if="!narrow">
      <div class="panel hp">
        <div class="panel-h"><span class="bar"></span><h3>枢纽参数</h3><span class="lab">HUB</span></div>
        <div class="panel-b">
          <div class="hp-r"><b>北湖滞洪区</b><span>5.3 km² · 2050 万m³ · 6孔 525 m³/s</span></div>
          <div class="hp-r"><b>南湖滞洪区</b><span>4.96 km² · 2413 万m³ · 石门涵</span></div>
          <div class="hp-r"><b>西险大塘</b><span>东苕溪右岸 · 杭州西北屏障</span></div>
          <div class="hp-r"><b>蓄洪实时</b><span class="num" style="color:var(--amber)">北湖 {{ bhVol.toFixed(0) }} / 南湖 {{ nhVol.toFixed(0) }} 万m³</span></div>
        </div>
      </div>
    </div>
    <div class="strip lab">南湖·北湖枢纽三维数字孪生 · 闸门启闭、水位演变与蓄洪流场实时联动</div>
  </div>
</template>
<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, reactive, ref } from "vue";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { D } from "../lib/data";
import { useSim } from "../stores/sim";
import { useApp } from "../stores/app";

const sim = useSim();
const app = useApp();
const rootEl = ref<HTMLElement>();
const sceneEl = ref<HTMLElement>();
const showCtl = ref(false);
const narrow = ref(false);
const ctl = reactive({ opening: 0.35, level: 3.4, speed: 1, density: 420, sun: 215, intensity: 1.4, exag: 6, wire: false, link: false });
const CAMS = [
  { id: "over", label: "全景" }, { id: "bh", label: "北湖闸" }, { id: "nh", label: "南湖" }, { id: "top", label: "顶视" },
];
const bhVol = computed(() => sim.cur("BH").vol);
const nhVol = computed(() => sim.cur("NH").vol);
let renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, controls: OrbitControls;
let terrain: THREE.Mesh, river: THREE.Mesh, lakeBH: THREE.Mesh, lakeNH: THREE.Mesh, gateGroup: THREE.Group;
let gates: THREE.Mesh[] = [];
let flowPts: THREE.Points, jetPts: THREE.Points;
let flowPos: Float32Array, jetPos: Float32Array, flowT: Float32Array, jetT: Float32Array;
let raf = 0, ro: ResizeObserver, roNarrow: ResizeObserver;
let active = true;
let last = performance.now();
let resizeFn: (() => void) | null = null;
let pathLocal: THREE.Vector3[] = [];
let cum: number[] = [];
let minElev = 0;
let camTween: { p: THREE.Vector3; t: THREE.Vector3 } | null = null;
const CLON = 119.94, CLAT = 30.36;
const lx = (lon: number) => (lon - CLON) * 111.32 * Math.cos((CLAT * Math.PI) / 180);
const lz = (lat: number) => -(lat - CLAT) * 110.57;
const BH = { lon: 119.93, lat: 30.448, r: 1.3 };
const NH = { lon: 119.9154, lat: 30.2625, r: 1.26 };

function hypso(e: number): THREE.Color {
  const stops: [number, number[]][] = [[0, [10, 61, 82]], [8, [16, 86, 90]], [40, [23, 112, 95]], [120, [61, 138, 86]], [300, [201, 160, 90]], [800, [232, 217, 176]]];
  for (let i = 1; i < stops.length; i++) {
    if (e <= stops[i][0]) {
      const t = (e - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
      const a = stops[i - 1][1], b = stops[i][1];
      return new THREE.Color(a[0] / 255 + (b[0] - a[0]) / 255 * t, a[1] / 255 + (b[1] - a[1]) / 255 * t, a[2] / 255 + (b[2] - a[2]) / 255 * t);
    }
  }
  return new THREE.Color(0.9, 0.85, 0.7);
}
onMounted(async () => {
  const [grid, ms] = await Promise.all([D.demGrid(), D.mainstem()]);
  const el = sceneEl.value!;
  renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(el.clientWidth, el.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  el.appendChild(renderer.domElement);
  scene = new THREE.Scene();
  scene.background = new THREE.Color("#05141f");
  scene.fog = new THREE.FogExp2("#04121d", 0.03);
  camera = new THREE.PerspectiveCamera(52, el.clientWidth / el.clientHeight, 0.1, 300);
  camera.position.set(4.5, 4.2, 3.5);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = 1.45;
  controls.minDistance = 4;
  controls.maxDistance = 70;
  controls.target.set(-0.5, 0.2, -9.5);
  const hemi = new THREE.HemisphereLight("#7fd4e0", "#06202e", 0.55);
  scene.add(hemi);
  const key = new THREE.DirectionalLight("#ffd9a0", ctl.intensity);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -25; key.shadow.camera.right = 25;
  key.shadow.camera.top = 25; key.shadow.camera.bottom = -25;
  key.shadow.camera.far = 90;
  key.name = "key";
  scene.add(key);
  const rim = new THREE.PointLight("#3ae0ff", 30, 60);
  rim.position.set(-12, 6, -18);
  scene.add(rim);
  const pts = [...ms.south.slice(-24), ...ms.main].filter((p) => p[0] > 119.86 && p[0] < 119.995 && p[1] > 30.2 && p[1] < 30.52);
  pathLocal = pts.map((p) => new THREE.Vector3(lx(p[0]), 0, lz(p[1])));
  cum = [0];
  for (let i = 1; i < pathLocal.length; i++) cum.push(cum[i - 1] + pathLocal[i].distanceTo(pathLocal[i - 1]));
  const bhC = new THREE.Vector2(lx(BH.lon), lz(BH.lat));
  const nhC = new THREE.Vector2(lx(NH.lon), lz(NH.lat));
  const gb = grid.bounds;
  const cw = (gb[2] - gb[0]) / grid.cols, ch = (gb[3] - gb[1]) / grid.rows;
  const c0 = Math.floor((119.86 - gb[0]) / cw), c1 = Math.ceil((119.995 - gb[0]) / cw);
  const r0 = Math.floor((gb[3] - 30.52) / ch), r1 = Math.ceil((gb[3] - 30.2) / ch);
  const nc = c1 - c0, nr = r1 - r0;
  const elev: number[] = [];
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    const v = grid.data[(r0 + r) * grid.cols + (c0 + c)];
    elev.push(v == null ? 0 : v);
  }
  minElev = Math.min(...elev.filter((v) => v > -5));
  const pos = new Float32Array(nc * nr * 3);
  const col = new Float32Array(nc * nr * 3);
  const idx: number[] = [];
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    const i = r * nc + c;
    const lon = gb[0] + (c0 + c) * cw, lat = gb[3] - (r0 + r) * ch;
    let e = elev[i];
    const vx = lx(lon), vz = lz(lat);
    let dRiver = 99;
    for (let k = 0; k < pathLocal.length; k += 2) {
      const d = Math.hypot(pathLocal[k].x - vx, pathLocal[k].z - vz);
      if (d < dRiver) dRiver = d;
    }
    if (dRiver < 0.6) e = Math.min(e, 2.0);
    for (const [cc, rr] of [[bhC, BH.r], [nhC, NH.r]] as [THREE.Vector2, number][]) {
      const d = Math.hypot(cc.x - vx, cc.y - vz);
      if (d < rr * 0.95) e = Math.min(e, 2.2);
      else if (d < rr * 1.15) e = Math.max(e, 6.2);
    }
    elev[i] = e;
    pos[i * 3] = vx; pos[i * 3 + 1] = (e - minElev) * 0.001 * ctl.exag; pos[i * 3 + 2] = vz;
    const cc2 = hypso(e);
    col[i * 3] = cc2.r; col[i * 3 + 1] = cc2.g; col[i * 3 + 2] = cc2.b;
    if (r < nr - 1 && c < nc - 1) {
      const a = i, b = i + 1, d = i + nc, e2 = i + nc + 1;
      idx.push(a, d, b, b, d, e2);
    }
  }
  const tg = new THREE.BufferGeometry();
  tg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  tg.setAttribute("color", new THREE.BufferAttribute(col, 3));
  tg.setIndex(idx);
  tg.computeVertexNormals();
  terrain = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95, metalness: 0.02 }));
  terrain.receiveShadow = true;
  terrain.name = "terrain";
  scene.add(terrain);
  const rp: number[] = [];
  const ri: number[] = [];
  const width = 0.5;
  for (let i = 0; i < pathLocal.length; i++) {
    const a = pathLocal[Math.max(0, i - 1)], b = pathLocal[Math.min(pathLocal.length - 1, i + 1)];
    const dir = new THREE.Vector3().subVectors(b, a).normalize();
    const n = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(width / 2);
    const p = pathLocal[i];
    rp.push(p.x + n.x, 0, p.z + n.z, p.x - n.x, 0, p.z - n.z);
    if (i < pathLocal.length - 1) {
      const k = i * 2;
      ri.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }
  const rg = new THREE.BufferGeometry();
  rg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(rp), 3));
  rg.setIndex(ri);
  rg.computeVertexNormals();
  river = new THREE.Mesh(rg, new THREE.MeshStandardMaterial({ color: "#17c3cf", emissive: "#17c3cf", emissiveIntensity: 1.1, transparent: true, opacity: 0.95, roughness: 0.4, metalness: 0 }));
  river.name = "river";
  scene.add(river);
  const glowGeo = rg.clone();
  const glow = new THREE.Mesh(glowGeo, new THREE.MeshBasicMaterial({ color: "#3ae0ff", transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false }));
  glow.name = "riverglow";
  scene.add(glow);
  const lp: number[] = [];
  for (let i = 0; i < pathLocal.length; i += 2) {
    const a = pathLocal[Math.max(0, i - 1)], b = pathLocal[Math.min(pathLocal.length - 1, i + 1)];
    const dir = new THREE.Vector3().subVectors(b, a).normalize();
    const n = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(0.42);
    lp.push(pathLocal[i].x + n.x, pathLocal[i].z + n.z);
  }
  const leveeGeo = new THREE.BufferGeometry();
  const lpos: number[] = [];
  const lidx: number[] = [];
  for (let i = 0; i < lp.length / 2; i++) {
    lpos.push(lp[i * 2], 0, lp[i * 2 + 1], lp[i * 2], 0.55, lp[i * 2 + 1]);
    if (i < lp.length / 2 - 1) { const k = i * 2; lidx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
  }
  leveeGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(lpos), 3));
  leveeGeo.setIndex(lidx);
  leveeGeo.computeVertexNormals();
  const levee = new THREE.Mesh(leveeGeo, new THREE.MeshStandardMaterial({ color: "#3a2c1c", emissive: "#ff4d5e", emissiveIntensity: 0.12, roughness: 0.9, side: THREE.DoubleSide }));
  levee.name = "levee";
  scene.add(levee);
  const lakeMat = () => new THREE.MeshStandardMaterial({ color: "#0e5a74", emissive: "#17c3cf", emissiveIntensity: 1.0, transparent: true, opacity: 0.95, roughness: 0.6, metalness: 0 });
  lakeBH = new THREE.Mesh(new THREE.CircleGeometry(BH.r, 48), lakeMat());
  lakeBH.rotation.x = -Math.PI / 2;
  lakeBH.position.set(lx(BH.lon), 0.1, lz(BH.lat));
  scene.add(lakeBH);
  lakeNH = new THREE.Mesh(new THREE.CircleGeometry(NH.r, 48), lakeMat());
  lakeNH.rotation.x = -Math.PI / 2;
  lakeNH.position.set(lx(NH.lon), 0.1, lz(NH.lat));
  scene.add(lakeNH);
  gateGroup = new THREE.Group();
  let bi = 0, bd = 1e9;
  pathLocal.forEach((p, i) => {
    const d = Math.hypot(p.x - lx(BH.lon), p.z - lz(BH.lat));
    if (d < bd) { bd = d; bi = i; }
  });
  const inlet = pathLocal[bi].clone();
  const toLake = new THREE.Vector3(lx(BH.lon) - inlet.x, 0, lz(BH.lat) - inlet.z).normalize();
  const side = new THREE.Vector3(-toLake.z, 0, toLake.x);
  const pierMat = new THREE.MeshStandardMaterial({ color: "#123c4e", roughness: 0.7 });
  const gateMat = new THREE.MeshStandardMaterial({ color: "#2b6f86", emissive: "#3ae0ff", emissiveIntensity: 0.6, roughness: 0.4, metalness: 0.4 });
  for (let i = 0; i < 7; i++) {
    const pier = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.1, 0.34), pierMat);
    pier.position.copy(inlet).addScaledVector(side, (i - 3) * 0.24);
    pier.position.y = 0.55;
    pier.castShadow = true;
    gateGroup.add(pier);
    if (i < 6) {
      const g = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.8, 0.08), gateMat);
      g.position.copy(inlet).addScaledVector(side, (i - 2.5) * 0.24);
      g.position.y = 0.4;
      g.castShadow = true;
      g.userData.base = 0.4;
      gates.push(g);
      gateGroup.add(g);
    }
  }
  const beam = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.12, 0.4), pierMat);
  beam.position.copy(inlet); beam.position.y = 1.16;
  beam.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), side);
  gateGroup.add(beam);
  gateGroup.scale.set(0.083, 0.02, 0.083);
  gateGroup.position.y = 0.012;
  scene.add(gateGroup);
  gateGroup.userData.inlet = inlet;
  gateGroup.userData.toLake = toLake;
  const N = 800;
  flowPos = new Float32Array(N * 3);
  flowT = new Float32Array(N);
  for (let i = 0; i < N; i++) flowT[i] = Math.random();
  const fg = new THREE.BufferGeometry();
  fg.setAttribute("position", new THREE.BufferAttribute(flowPos, 3));
  flowPts = new THREE.Points(fg, new THREE.PointsMaterial({ color: "#7ff0ff", size: 0.06, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
  scene.add(flowPts);
  jetPos = new Float32Array(240 * 3);
  jetT = new Float32Array(240);
  for (let i = 0; i < 240; i++) jetT[i] = Math.random();
  const jg = new THREE.BufferGeometry();
  jg.setAttribute("position", new THREE.BufferAttribute(jetPos, 3));
  jetPts = new THREE.Points(jg, new THREE.PointsMaterial({ color: "#ffb454", size: 0.05, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
  scene.add(jetPts);
  renderer.shadowMap.needsUpdate = true;
  resizeFn = () => {
    if (!el.clientWidth || !el.clientHeight || !renderer || !camera) return;
    renderer.setSize(el.clientWidth, el.clientHeight);
    camera.aspect = el.clientWidth / el.clientHeight;
    camera.updateProjectionMatrix();
  };
  ro = new ResizeObserver(resizeFn);
  ro.observe(el);
  roNarrow = new ResizeObserver(() => { narrow.value = (rootEl.value?.clientWidth ?? 900) < 720; });
  roNarrow.observe(rootEl.value!);
  last = performance.now();
  const jetSide = new THREE.Vector3();
  const loop = (t: number) => {
    raf = requestAnimationFrame(loop);
    if (!active || document.hidden) {
      last = t;
      return;
    }
    const dt = Math.min(0.05, (t - last) / 1000); last = t;
    if (ctl.link) {
      ctl.opening = Math.min(1, Math.max(0, (sim.cur("BH").vol > 1 ? 0.4 + 0.6 * Math.min(1, sim.cur("BH").vol / 1200) : 0)));
      ctl.level = Math.max(3, Math.min(8, sim.cur("PY").level));
    }
    const key = scene.getObjectByName("key") as THREE.DirectionalLight;
    const az = (ctl.sun * Math.PI) / 180;
    key.position.set(Math.cos(az) * 30, 22, Math.sin(az) * 30);
    key.intensity = ctl.intensity;
    const tp = terrain.geometry.getAttribute("position") as THREE.BufferAttribute;
    if (terrain.userData.exag !== ctl.exag) {
      terrain.userData.exag = ctl.exag;
      for (let i = 0; i < elev.length; i++) tp.setY(i, (elev[i] - minElev) * 0.001 * ctl.exag);
      tp.needsUpdate = true;
      terrain.geometry.computeVertexNormals();
      renderer.shadowMap.needsUpdate = true;
    }
    (terrain.material as THREE.MeshStandardMaterial).wireframe = ctl.wire;
    // 水位为测站基面，DEM 为黄海基面，显示统一加 1.5m 基面差
    const ry = (ctl.level + 1.5 - minElev) * 0.001 * ctl.exag;
    river.position.y = ry;
    const glow = scene.getObjectByName("riverglow");
    if (glow) glow.position.y = ry + 0.01;
    (river.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.3 + 0.12 * Math.sin(t / 400);
    const bhFill = ctl.link ? Math.min(1, sim.cur("BH").vol / 2050) : Math.min(1, ctl.opening * 0.9);
    const nhFill = ctl.link ? Math.min(1, sim.cur("NH").vol / 2413) : Math.min(1, ctl.opening * 0.6);
    lakeBH.position.y = (3.0 + 4.8 * bhFill + 1.5 - minElev) * 0.001 * ctl.exag;
    lakeBH.scale.setScalar(0.5 + 0.5 * Math.sqrt(Math.max(0.05, bhFill)));
    lakeNH.position.y = (3.0 + 4.5 * nhFill + 1.5 - minElev) * 0.001 * ctl.exag;
    lakeNH.scale.setScalar(0.5 + 0.5 * Math.sqrt(Math.max(0.05, nhFill)));
    gates.forEach((g) => { g.position.y = g.userData.base + ctl.opening * 0.75; });
    renderer.shadowMap.needsUpdate = gates.some((g) => Math.abs(g.position.y - (g.userData.lastY ?? -1)) > 0.01);
    gates.forEach((g) => (g.userData.lastY = g.position.y));
    const total = cum[cum.length - 1] || 1;
    const n = Math.min(800, ctl.density);
    for (let i = 0; i < n; i++) {
      flowT[i] = (flowT[i] + dt * 0.05 * ctl.speed * (0.6 + ctl.level / 8)) % 1;
      const d = flowT[i] * total;
      let k = 1;
      while (k < cum.length - 1 && cum[k] < d) k++;
      const tt = (d - cum[k - 1]) / Math.max(1e-6, cum[k] - cum[k - 1]);
      const a = pathLocal[k - 1], b = pathLocal[k];
      flowPos[i * 3] = a.x + (b.x - a.x) * tt;
      flowPos[i * 3 + 1] = ry + 0.06;
      flowPos[i * 3 + 2] = a.z + (b.z - a.z) * tt;
    }
    flowPts.geometry.setDrawRange(0, n);
    (flowPts.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    const inlet = gateGroup.userData.inlet as THREE.Vector3;
    const toLake = gateGroup.userData.toLake as THREE.Vector3;
    const jn = ctl.opening > 0.03 ? Math.round(240 * ctl.opening) : 0;
    jetSide.set(-toLake.z, 0, toLake.x);
    for (let i = 0; i < jn; i++) {
      jetT[i] = (jetT[i] + dt * (0.5 + ctl.speed * 0.4)) % 1;
      const s = jetT[i];
      const lat = ((i % 6) - 2.5) * 0.24;
      jetPos[i * 3] = inlet.x + toLake.x * s * 0.9 + jetSide.x * lat * 0.083;
      jetPos[i * 3 + 1] = ry + 0.02 + Math.sin(s * Math.PI) * 0.12 - s * 0.06;
      jetPos[i * 3 + 2] = inlet.z + toLake.z * s * 0.9 + jetSide.z * lat * 0.083;
    }
    jetPts.geometry.setDrawRange(0, jn);
    (jetPts.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    if (camTween) {
      camera.position.lerp(camTween.p, 0.06);
      controls.target.lerp(camTween.t, 0.06);
      if (camera.position.distanceTo(camTween.p) < 0.15) camTween = null;
    }
    controls.update();
    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(loop);
});
function flyTo(id: string) {
  const ry = (ctl.level - minElev) * 0.001 * ctl.exag;
  const P: Record<string, [number[], number[]]> = {
    over: [[4.5, 4.2, 3.5], [-0.5, 0.2, -9.5]],
    bh: [[lx(BH.lon) + 4, ry + 3, lz(BH.lat) + 5], [lx(BH.lon), ry, lz(BH.lat)]],
    nh: [[lx(NH.lon) + 4, ry + 3.4, lz(NH.lat) + 5], [lx(NH.lon), ry, lz(NH.lat)]],
    top: [[0, 34, -8.01], [0, 0, -8]],
  };
  const [p, t] = P[id];
  camTween = { p: new THREE.Vector3(...(p as [number, number, number])), t: new THREE.Vector3(...(t as [number, number, number])) };
}
function surge() {
  ctl.link = false;
  ctl.opening = 1; ctl.level = 7.69; ctl.density = 800; ctl.speed = 2.4;
  app.toast("风暴潮工况：上游 7.69m · 6孔全开 · 粒子流最大", "warn");
}
function reset() {
  Object.assign(ctl, { opening: 0.35, level: 3.4, speed: 1, density: 420, sun: 215, intensity: 1.4, exag: 6, wire: false, link: false });
  flyTo("over");
}
function exportPng() {
  const url = renderer.domElement.toDataURL("image/png");
  const a = document.createElement("a");
  a.href = url; a.download = "东苕溪枢纽孪生体.png";
  a.click();
  app.toast("孪生体快照已导出 PNG", "ok");
}
onActivated(() => {
  active = true;
  last = performance.now();
  nextTick(() => resizeFn?.());
});
onDeactivated(() => {
  active = false;
});
onUnmounted(() => {
  cancelAnimationFrame(raf);
  ro?.disconnect();
  roNarrow?.disconnect();
  controls?.dispose();
  scene?.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose?.();
    const mat = m.material as THREE.Material | THREE.Material[];
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose?.();
  });
  renderer?.dispose();
  renderer?.domElement.remove();
});
</script>
<style scoped>
.hub { position: relative; height: 100%; overflow: hidden; border-radius: 4px; }
.scene { position: absolute; inset: 0; }
.ctl { position: absolute; right: 320px; top: 10px; width: 272px; max-height: calc(100% - 56px); z-index: 10; }
.ctl-open { position: absolute; right: 320px; top: 10px; z-index: 10; }
.ctl-b { display: flex; flex-direction: column; gap: 8px; overflow: auto; }
.cg { display: flex; flex-direction: column; gap: 4px; }
.cg label { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--mut); }
.cg b { color: var(--cyan); font-size: 12.5px; }
.ct-row { display: flex; gap: 6px; flex-wrap: wrap; }
.info { position: absolute; right: 10px; top: 10px; width: 300px; display: flex; flex-direction: column; gap: 10px; z-index: 10; }
.hp-r { display: flex; flex-direction: column; gap: 2px; padding: 4px 0; border-bottom: 1px dashed rgba(18, 69, 90, 0.5); font-size: 12px; }
.hp-r b { color: var(--ink); font-size: 12.5px; }
.hp-r span { color: var(--mut2); }
.strip {
  position: absolute; left: 0; right: 0; bottom: 0; z-index: 10; padding: 7px 16px;
  background: linear-gradient(90deg, rgba(4, 18, 28, 0.92), rgba(6, 32, 46, 0.7), rgba(4, 18, 28, 0.92));
  border-top: 1px solid var(--line); font-size: 10px; letter-spacing: 0.14em;
}
</style>