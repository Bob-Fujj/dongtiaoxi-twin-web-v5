<template>
  <div class="mrb" :class="[`ctx-${context}`, { compact }]">
    <div class="mrb-left">
      <span class="mrb-lab">计算模型</span>
      <div class="mrb-seg" role="group" aria-label="选择计算模型">
        <button
          type="button"
          class="mrb-opt"
          :class="{ on: modelValue === 'mech' }"
          :disabled="sim.isJobRunning"
          @click="pickEngine('mech')"
        >
          <span class="opt-name">机理模型</span>
        </button>
        <button
          type="button"
          class="mrb-opt"
          :class="{ on: modelValue === 'ai' }"
          :disabled="sim.isJobRunning"
          @click="pickEngine('ai')"
        >
          <span class="opt-name">AI 模型</span>
        </button>
      </div>

      <span v-if="hintText" class="mrb-hint" :class="hintTone">
        <i class="mrb-dot"></i>
        {{ hintText }}
      </span>
    </div>

    <div class="mrb-actions">
      <slot name="extra-actions" />
      <button
        v-if="sim.isJobRunning && showCancel"
        type="button"
        class="btn ghost sm mrb-cancel"
        @click="emit('cancel')"
      >
        取消计算 ({{ sim.job.elapsedSec }}s)
      </button>
      <button
        v-if="primaryLabel"
        type="button"
        class="btn primary sm mrb-go"
        :class="{ pulse: highlightAction && !sim.isJobRunning }"
        :disabled="sim.isJobRunning || disabled"
        @click="emit('run', modelValue)"
      >
        <span v-if="sim.isJobRunning" class="mini-spin"></span>
        {{ sim.isJobRunning ? runningLabel : primaryLabel }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useSim } from "../stores/sim";
import { snapAiHours } from "../lib/realModelV4";
import type { RealEngineChoice } from "../lib/types";

const props = withDefaults(
  defineProps<{
    modelValue: RealEngineChoice;
    context?: "meteo" | "history" | "dispatch";
    scenarioId?: string;
    scenarioHours?: number;
    primaryLabel?: string;
    runningLabel?: string;
    highlightAction?: boolean;
    showCancel?: boolean;
    compact?: boolean;
    disabled?: boolean;
  }>(),
  {
    context: "meteo",
    primaryLabel: "",
    runningLabel: "远端模型计算中…",
    highlightAction: false,
    showCancel: true,
    compact: false,
    disabled: false,
  },
);

const emit = defineEmits<{
  (e: "update:modelValue", val: RealEngineChoice): void;
  (e: "run", engine: RealEngineChoice): void;
  (e: "cancel"): void;
}>();

const sim = useSim();

const targetHours = computed(() => props.scenarioHours || sim.scenario.hours || 24);

const hintTone = computed(() => {
  if (props.context === "dispatch" && sim.hasGateChanges && props.modelValue === "ai") return "warn";
  if (props.modelValue === "ai" && ![24, 48, 72].includes(targetHours.value)) return "warn";
  return "info";
});

const hintText = computed(() => {
  if (props.context === "dispatch" && sim.hasGateChanges && props.modelValue === "ai") {
    return "含闸门调整，建议选机理模型进行精算";
  }
  if (props.modelValue === "ai") {
    const snapped = snapAiHours(targetHours.value);
    if (snapped !== targetHours.value) {
      return `AI 模型将按 ${snapped}h 窗口计算`;
    }
  }
  return "";
});

function pickEngine(eng: RealEngineChoice) {
  emit("update:modelValue", eng);
}
</script>

<style scoped>
.mrb {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 10px;
  border-radius: 4px;
  background: linear-gradient(90deg, rgba(6, 28, 42, 0.92), rgba(8, 35, 52, 0.85));
  border: 1px solid rgba(58, 224, 255, 0.3);
  flex-wrap: wrap;
}
.mrb.compact {
  padding: 4px 8px;
}
.mrb-left {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  flex: 1;
  flex-wrap: wrap;
}
.mrb-lab {
  font-size: 11px;
  color: var(--mut);
  font-weight: 600;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
.mrb-seg {
  display: inline-flex;
  border: 1px solid rgba(58, 224, 255, 0.38);
  border-radius: 4px;
  overflow: hidden;
  background: rgba(3, 16, 25, 0.9);
  flex-shrink: 0;
}
.mrb-opt {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  font-size: 12px;
  color: var(--mut);
  background: transparent;
  border: none;
  border-right: 1px solid rgba(18, 69, 90, 0.7);
  cursor: pointer;
  transition: all 0.15s;
}
.mrb-opt:last-child {
  border-right: none;
}
.mrb-opt:hover:not(:disabled) {
  color: #fff;
  background: rgba(23, 195, 207, 0.14);
}
.mrb-opt.on {
  color: #fff;
  font-weight: 700;
  background: linear-gradient(180deg, rgba(23, 195, 207, 0.36), rgba(14, 118, 146, 0.42));
  box-shadow: inset 0 0 10px rgba(58, 224, 255, 0.24);
}
.mrb-opt:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.opt-tag {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.08);
  color: var(--cyan);
  font-family: var(--font-num);
  font-weight: 600;
}
.opt-tag.pre {
  background: rgba(43, 217, 144, 0.2);
  color: var(--green);
  border: 1px solid rgba(43, 217, 144, 0.4);
}

.mrb-hint {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--mut);
  min-width: 0;
  line-height: 1.35;
}
.mrb-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cyan);
  flex-shrink: 0;
}
.mrb-hint.ok {
  color: var(--green);
}
.mrb-hint.ok .mrb-dot {
  background: var(--green);
  box-shadow: 0 0 6px var(--green);
}
.mrb-hint.warn {
  color: var(--amber);
}
.mrb-hint.warn .mrb-dot {
  background: var(--amber);
}

.mrb-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
}
.mrb-go {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.mrb-go.pulse {
  box-shadow: 0 0 14px rgba(58, 224, 255, 0.48);
}
.mrb-cancel {
  border-color: rgba(255, 180, 84, 0.55);
  color: var(--amber);
}
.mini-spin {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-top-color: #fff;
  animation: mrb-sp 0.75s linear infinite;
}
@keyframes mrb-sp {
  to {
    transform: rotate(360deg);
  }
}
</style>
