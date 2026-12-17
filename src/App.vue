<template>
  <div id="stage">
    <div class="amb amb-aurora"></div>
    <div class="amb amb-contour"></div>
    <div class="amb amb-grain"></div>
    <div class="scale-root" ref="root">
      <header class="hdr">
        <svg width="34" height="34" viewBox="0 0 34 34">
          <circle cx="17" cy="17" r="15" fill="none" stroke="#17c3cf" stroke-width="1.4" opacity="0.7" />
          <path d="M6 20q5-6 11-6t11 6" fill="none" stroke="#3ae0ff" stroke-width="2" />
          <path d="M8 25q4-4 9-4t9 4" fill="none" stroke="#17c3cf" stroke-width="1.6" opacity="0.8" />
          <circle cx="17" cy="10" r="2.4" fill="#ffb454" />
        </svg>
        <div class="hdr-brand" @click="router.push('/')">
          <div class="hdr-title">东苕溪流域大模型</div>
        </div>
        <div style="flex:1"></div>

        <div class="hdr-chip num" style="font-size:15px;color:var(--cyan)">{{ app.now }}</div>
        <button class="btn ghost sm" @click="wf.openDataDrawer(true)">
          数据底座
        </button>
        <button class="btn primary sm" @click="toggleView">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path :d="isCockpit ? ICONS.agent : ICONS.cockpit" /></svg>
          {{ isCockpit ? "预报调度智能体" : "态势感知驾驶舱" }}
        </button>
      </header>
      <div class="body-wrap">
        <main class="page">
          <router-view v-slot="{ Component }">
            <keep-alive>
              <component :is="Component" />
            </keep-alive>
          </router-view>
        </main>
      </div>
      <DataDrawer />
      <div class="toasts">
        <transition-group name="fade">
          <div v-for="t in app.toasts" :key="t.id" class="toast" :class="t.tone">{{ t.text }}</div>
        </transition-group>
      </div>
      <div v-if="!app.ready" class="boot">
        <div class="boot-ring"></div>
        <div style="letter-spacing:.3em;color:var(--cyan)">东苕溪流域大模型装载中</div>
        <div class="lab">LOADING DONGTIAOXI BASIN MODEL</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useRoute } from "vue-router";
import { router } from "./router";
import { useApp } from "./stores/app";
import { useSim } from "./stores/sim";
import { useCockpit } from "./stores/cockpit";
import { useAgent } from "./stores/agent";
import { useWorkflow } from "./stores/workflow";
import { useDataV4 } from "./stores/dataV4";
import { bootData, prewarmData } from "./lib/data";
import DataDrawer from "./components/DataDrawer.vue";

const ICONS: Record<string, string> = {
  cockpit: "M3 13h4l3-8 4 14 3-6h4 M3 21h18",
  agent: "M4 6h16 M4 12h10 M4 18h14 M17 10l4 2-4 2z",
};
const app = useApp();
const sim = useSim();
const cockpit = useCockpit();
const agent = useAgent();
const wf = useWorkflow();
const dataV4 = useDataV4();
const route = useRoute();
const root = ref<HTMLElement>();

const isCockpit = computed(() => route.path === "/");

function toggleView() {
  app.agentOpen = false;
  router.push(isCockpit.value ? "/workspace" : "/");
}

let clock: ReturnType<typeof setInterval>;
let stageRO: ResizeObserver | null = null;
function scale() {
  const stage = root.value?.parentElement;
  if (!stage || !root.value) return;
  const w = stage.clientWidth || window.innerWidth;
  const h = stage.clientHeight || window.innerHeight;
  const s = Math.min(w / 1920, h / 1080);
  root.value.style.transform = `translate(-50%, -50%) scale(${s})`;
}

onMounted(async () => {
  scale();
  window.addEventListener("resize", scale);
  stageRO = new ResizeObserver(scale);
  if (root.value?.parentElement) stageRO.observe(root.value.parentElement);
  app.tick();
  clock = setInterval(() => app.tick(), 1000);
  await agent.loadCfg();
  await Promise.all([bootData(), dataV4.bootV4Data()]);
  cockpit.boot();
  sim.boot();
  app.ready = true;
  prewarmData();
});

onUnmounted(() => {
  window.removeEventListener("resize", scale);
  stageRO?.disconnect();
  clearInterval(clock);
});
</script>

<style scoped>
.hdr-brand { cursor: pointer; }
.hdr-brand:hover .hdr-title { color: var(--cyan); }
.hdr .btn { white-space: nowrap; flex-shrink: 0; }
.toasts { position: absolute; top: 74px; right: 18px; z-index: 90; display: flex; flex-direction: column; gap: 8px; align-items: flex-end; }
.toast {
  padding: 8px 14px; border-radius: 3px; font-size: 13px; max-width: 460px;
  background: rgba(4, 18, 28, 0.94); border: 1px solid var(--line-bright);
  border-left: 3px solid var(--cyan); box-shadow: 0 6px 24px rgba(0, 0, 0, 0.5);
}
.toast.ok { border-left-color: var(--green); }
.toast.warn { border-left-color: var(--amber); }
.toast.err { border-left-color: var(--red); }
.boot {
  position: absolute; inset: 0; z-index: 100; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 14px;
  background: rgba(3, 15, 24, 0.92); backdrop-filter: blur(4px);
}
.boot-ring {
  width: 54px; height: 54px; border-radius: 50%;
  border: 2px solid rgba(23, 195, 207, 0.2); border-top-color: var(--cyan);
  animation: spin 0.9s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
</style>
