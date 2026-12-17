<template>
  <svg :width="w" :height="h" :viewBox="`0 0 ${w} ${h}`" class="gate-svg">
    <defs>
      <linearGradient :id="wu" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#17c3cf" stop-opacity="0.75" />
        <stop offset="1" stop-color="#0b6e80" stop-opacity="0.9" />
      </linearGradient>
    </defs>
    <!-- bed -->
    <rect x="0" :y="h - 18" :width="w" :height="18" fill="#0a2e3d" />
    <rect x="0" :y="h - 20" :width="w" :height="2" fill="#1d6b80" />
    <!-- upstream / downstream water -->
    <rect x="0" :y="upY" :width="gateX - 8" :height="h - 18 - upY" :fill="`url(#${wu})`" />
    <rect :x="gateX + 26" :y="dnY" :width="w - gateX - 26" :height="h - 18 - dnY" :fill="`url(#${wu})`" opacity="0.8" />
    <!-- piers -->
    <rect :x="gateX - 8" :y="20" width="8" :height="h - 38" fill="#123c4e" stroke="#1d6b80" />
    <rect :x="gateX + 26" :y="20" width="8" :height="h - 38" fill="#123c4e" stroke="#1d6b80" />
    <rect :x="gateX - 12" y="14" width="50" height="8" fill="#1d6b80" />
    <!-- gate panel slides up with opening -->
    <rect :x="gateX" :y="gateY" width="26" :height="gateH" fill="#2b6f86" stroke="#3ae0ff" stroke-width="1.2" />
    <line :x1="gateX + 13" :y1="gateY" :x2="gateX + 13" y2="14" stroke="#3ae0ff" stroke-width="1.4" stroke-dasharray="3 2" />
    <!-- flow jets -->
    <g v-if="opening > 0.03">
      <path v-for="i in 3" :key="i"
        :d="`M${gateX + 26} ${h - 24 - i * 5} q 18 ${2 + i} 40 ${6 + i * 2}`"
        fill="none" stroke="#7ff0ff" :stroke-width="1.6" :opacity="0.35 + opening * 0.5"
        class="jet" :style="{ animationDuration: jetDur + 's' }" />
    </g>
    <text :x="gateX - 14" y="12" fill="#8fb0bd" font-size="10" text-anchor="end">闸上 {{ upLevel.toFixed(2) }}m</text>
    <text :x="gateX + 40" y="12" fill="#8fb0bd" font-size="10">闸下 {{ dnLevel.toFixed(2) }}m</text>
    <text :x="gateX + 13" :y="h - 4" fill="#3ae0ff" font-size="10" text-anchor="middle" font-family="Rajdhani">开度 {{ (opening * 100).toFixed(0) }}%</text>
    <text x="6" :y="h - 6" fill="#5d7f8d" font-size="10">{{ label }}</text>
  </svg>
</template>
<script setup lang="ts">
import { computed } from "vue";
const props = withDefaults(defineProps<{ opening: number; flow: number; upLevel: number; dnLevel: number; label?: string; w?: number; h?: number }>(),
  { label: "分洪闸", w: 250, h: 130 });
const wu = "wu" + Math.random().toString(36).slice(2, 8);
const gateX = computed(() => props.w * 0.44);
const upY = computed(() => props.h - 18 - Math.min(props.h - 46, (props.upLevel - 2) * 16));
const dnY = computed(() => props.h - 18 - Math.min(props.h - 52, (props.dnLevel - 2) * 16));
const gateH = 46;
const gateY = computed(() => props.h - 20 - gateH - props.opening * 40);
const jetDur = computed(() => Math.max(0.35, 1.6 - props.flow / 400));
</script>
<style scoped>
.jet { stroke-dasharray: 6 5; animation: jetmove linear infinite; }
@keyframes jetmove { to { stroke-dashoffset: -22; } }
</style>