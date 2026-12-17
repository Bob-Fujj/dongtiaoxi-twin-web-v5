<template>
  <div class="pb">
    <button class="btn primary sm" @click="srcSim.playing ? srcSim.pause() : srcSim.play()">
      {{ srcSim.playing ? "❚ 暂停" : "▶ 推演" }}
    </button>
    <div class="seg">
      <button v-for="s in [1, 6]" :key="s" :class="{ on: srcSim.speed === s }" @click="srcSim.speed = s as 1 | 6">{{ s }}h/s</button>
    </div>
    <input type="range" :min="0" :max="srcSim.hours" :step="0.1" :value="srcSim.hour" @input="onSeek" style="flex:1" />
    <div class="pb-t num">{{ clockLabel }}</div>
    <div class="pb-h lab">T+{{ srcSim.hour.toFixed(1) }}H / {{ srcSim.hours }}H</div>
  </div>
</template>
<script setup lang="ts">
import { computed } from "vue";
import { useSim } from "../stores/sim";
import { useCockpit } from "../stores/cockpit";
import { hourLabel } from "../lib/geo";

const props = withDefaults(defineProps<{ source?: "cockpit" | "workspace" }>(), {
  source: "workspace",
});
const sim = useSim();
const cockpit = useCockpit();
const srcSim = computed(() => (props.source === "cockpit" ? cockpit : sim));

const clockLabel = computed(() => {
  const start = srcSim.value.scenario.startTime ?? "2026-12-10 15:00";
  return hourLabel(srcSim.value.hour, start);
});
function onSeek(e: Event) {
  srcSim.value.seek(+(e.target as HTMLInputElement).value);
}
</script>
<style scoped>
.pb {
  display: flex; align-items: center; gap: 12px; padding: 8px 12px;
  background: rgba(4, 18, 28, 0.94); border: 1px solid var(--line); border-radius: 4px;
}
.pb-t { font-size: 16px; color: var(--sand); min-width: 108px; text-align: center; }
.pb-h { min-width: 96px; text-align: right; }
</style>
