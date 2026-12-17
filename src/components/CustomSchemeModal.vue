<template>
  <Teleport to=".scale-root">
    <div v-if="open" class="csm-mask" @click.self="emit('close')">
      <div class="csm-dlg panel">
        <div class="csm-head">
          <span class="bar"></span>
          <h3>{{ editingId ? "编辑自定义调度方案" : "新建自定义调度方案" }}</h3>
          <span class="tag cyan num">{{ draftRules.length }} 条规则</span>
          <button type="button" class="csm-x" title="关闭" @click="emit('close')">×</button>
        </div>

        <div class="csm-body">
          <!-- 方案名称与备注 -->
          <div class="csm-meta">
            <label class="cm-name">
              <span>方案名称</span>
              <input
                v-model="schemeName"
                type="text"
                maxlength="24"
                placeholder="如：自定义方案一"
              />
            </label>
            <label class="cm-desc">
              <span>方案备注（选填）</span>
              <input
                v-model="schemeDesc"
                type="text"
                maxlength="60"
                placeholder="如：青山提前预泄 + 德清大闸加大东泄"
              />
            </label>
          </div>

          <!-- 添加规则区 -->
          <div class="csm-composer">
            <div class="cc-title">
              <b>添加工程控制规则</b>
              <span class="lab">预报历时 0 ~ {{ maxHours }}h</span>
            </div>
            <div class="cc-row">
              <select v-model="composer.asset" class="cc-sel">
                <optgroup label="骨干水库">
                  <option v-for="a in reservoirAssets" :key="a.key" :value="a.key">{{ a.name }}</option>
                </optgroup>
                <optgroup label="控制闸门">
                  <option v-for="a in gateAssets" :key="a.key" :value="a.key">{{ a.name }}</option>
                </optgroup>
              </select>

              <select v-model="composer.action" class="cc-sel">
                <option v-for="act in composerActions" :key="act" :value="act">
                  {{ ACTION_META[act].label }} ({{ ACTION_META[act].unit }})
                </option>
              </select>

              <div class="cc-val-wrap">
                <span class="cc-k">设定值</span>
                <input
                  v-model.number="composer.value"
                  type="number"
                  :min="ACTION_META[composer.action].min"
                  :max="ACTION_META[composer.action].max"
                  :step="ACTION_META[composer.action].step"
                  class="cc-num"
                />
                <span class="cc-u">{{ ACTION_META[composer.action].unit }}</span>
              </div>

              <div class="cc-time-wrap">
                <span class="cc-k">时段 T+</span>
                <input v-model.number="composer.startHour" type="number" min="0" :max="maxHours - 1" class="cc-hr" />
                <span class="cc-sep">~</span>
                <input v-model.number="composer.endHour" type="number" min="1" :max="maxHours" class="cc-hr" />
                <span class="cc-u">h</span>
              </div>

              <button type="button" class="btn primary sm cc-add-btn" @click="addRule">
                + 添加规则
              </button>
            </div>
          </div>

          <!-- 已添加规则交互编排区：支持拖拽排序、直接行内编辑、可视化时间轴微调 -->
          <div class="csm-rules-box">
            <div class="cr-head">
              <b>已添加规则列表</b>
              <span class="cr-tip">可拖动左侧把手调整顺序，直接修改参数或在时间条上拖动起止时段</span>
              <button
                v-if="draftRules.length"
                type="button"
                class="btn ghost sm cr-clear"
                @click="draftRules = []"
              >
                清空全部
              </button>
            </div>

            <div v-if="!draftRules.length" class="cr-empty">
              暂未添加规则，请在上方选择水库或闸门并点击「+ 添加规则」
            </div>

            <div v-else class="cr-list">
              <div
                v-for="(rule, idx) in draftRules"
                :key="rule.id"
                class="cr-card"
                :class="{
                  disabled: rule.enabled === false,
                  dragging: dragIdx === idx,
                  'drop-over': dropIdx === idx && dragIdx !== idx,
                }"
                draggable="true"
                @dragstart="onDragStart(idx, $event)"
                @dragover.prevent="onDragOver(idx)"
                @dragleave="onDragLeave(idx)"
                @drop.prevent="onDrop(idx)"
                @dragend="onDragEnd"
              >
                <div class="cr-top">
                  <span class="cr-grip" title="按住拖动调整规则顺序">⋮⋮</span>
                  <span class="cr-idx num">{{ idx + 1 }}</span>

                  <label class="cr-chk" title="启用/停用此条规则">
                    <input
                      type="checkbox"
                      :checked="rule.enabled !== false"
                      @change="toggleRuleEnabled(rule, $event)"
                    />
                  </label>

                  <select
                    :value="rule.asset"
                    class="cr-sel"
                    @change="onRuleAssetChange(rule, $event)"
                  >
                    <option v-for="a in ASSET_OPTIONS" :key="a.key" :value="a.key">{{ a.name }}</option>
                  </select>

                  <select
                    :value="rule.action"
                    class="cr-sel act"
                    @change="onRuleActionChange(rule, $event)"
                  >
                    <option v-for="act in allowedActionsFor(rule.asset)" :key="act" :value="act">
                      {{ ACTION_META[act].label }}
                    </option>
                  </select>

                  <div class="cr-inline-num">
                    <input
                      type="number"
                      :value="ruleDisplayValue(rule)"
                      :min="ACTION_META[rule.action].min"
                      :max="ACTION_META[rule.action].max"
                      :step="ACTION_META[rule.action].step"
                      class="cr-num"
                      @input="onRuleValueInput(rule, $event)"
                    />
                    <span class="cc-u">{{ ACTION_META[rule.action].unit }}</span>
                  </div>

                  <div class="cr-inline-hr">
                    <span class="cc-u">T+</span>
                    <input
                      type="number"
                      :value="rule.startHour"
                      min="0"
                      :max="maxHours - 1"
                      class="cr-hr"
                      @input="onRuleStartInput(rule, $event)"
                    />
                    <span class="cc-sep">~</span>
                    <input
                      type="number"
                      :value="rule.endHour"
                      min="1"
                      :max="maxHours"
                      class="cr-hr"
                      @input="onRuleEndInput(rule, $event)"
                    />
                    <span class="cc-u">h</span>
                  </div>

                  <div class="cr-ops">
                    <button
                      type="button"
                      class="cr-op"
                      title="上移"
                      :disabled="idx === 0"
                      @click="moveRule(idx, -1)"
                    >↑</button>
                    <button
                      type="button"
                      class="cr-op"
                      title="下移"
                      :disabled="idx === draftRules.length - 1"
                      @click="moveRule(idx, 1)"
                    >↓</button>
                    <button
                      type="button"
                      class="cr-op"
                      title="复制此规则"
                      @click="duplicateRule(idx)"
                    >⧉</button>
                    <button
                      type="button"
                      class="cr-op del"
                      title="删除此规则"
                      @click="removeRule(idx)"
                    >×</button>
                  </div>
                </div>

                <!-- 可视化分时段甘特拖动条 -->
                <div class="cr-tl-row">
                  <span class="tl-lbl num">0h</span>
                  <div class="tl-track" :ref="(el) => setTrackRef(rule.id, el as HTMLElement | null)">
                    <div
                      class="tl-bar"
                      :style="barStyle(rule)"
                      title="拖动条体平移时段，拖动左右端点伸缩起止时刻"
                      @pointerdown.stop="startBarDrag(rule, 'move', $event)"
                    >
                      <span
                        class="tl-handle left"
                        @pointerdown.stop="startBarDrag(rule, 'start', $event)"
                      ></span>
                      <span class="tl-txt num">T+{{ rule.startHour }}~{{ rule.endHour }}h</span>
                      <span
                        class="tl-handle right"
                        @pointerdown.stop="startBarDrag(rule, 'end', $event)"
                      ></span>
                    </div>
                  </div>
                  <span class="tl-lbl num">{{ maxHours }}h</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="csm-foot">
          <div class="cf-eng">
            <span class="lab">计算引擎</span>
            <div class="seg cf-seg">
              <button type="button" :class="{ on: runEngine === 'ai' }" @click="runEngine = 'ai'">AI 模型</button>
              <button type="button" :class="{ on: runEngine === 'mech' }" @click="runEngine = 'mech'">机理模型</button>
            </div>
          </div>

          <div class="cf-btns">
            <button type="button" class="btn ghost sm" @click="emit('close')">取消</button>
            <button type="button" class="btn sm" :disabled="!draftRules.length" @click="submitSave(false)">
              保存至方案池
            </button>
            <button type="button" class="btn primary sm" :disabled="!draftRules.length" @click="submitSave(true)">
              保存并计算
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onUnmounted, reactive, ref, watch } from "vue";
import {
  ACTION_META,
  ASSET_DISPLAY,
  ASSET_OPTIONS,
  formatRuleNote,
  normalizeRuleValue,
  ruleDisplayValue,
} from "../lib/dispatchSchemes";
import { useSim } from "../stores/sim";
import type {
  DispatchAssetKey,
  DispatchRule,
  DispatchRuleAction,
  RealEngineChoice,
  SavedCustomScheme,
} from "../lib/types";

const props = withDefaults(
  defineProps<{
    open: boolean;
    editingScheme?: SavedCustomScheme | null;
    defaultEngine?: RealEngineChoice;
  }>(),
  {
    editingScheme: null,
    defaultEngine: "ai",
  },
);

const emit = defineEmits<{
  (e: "close"): void;
  (e: "saved", payload: { scheme: SavedCustomScheme; runNow: boolean; engine: RealEngineChoice }): void;
}>();

const sim = useSim();
const maxHours = computed(() => Math.max(12, sim.scenario.hours || 24));
const reservoirAssets = ASSET_OPTIONS.filter((a) => a.group === "reservoir");
const gateAssets = ASSET_OPTIONS.filter((a) => a.group === "gate");

const editingId = ref<string | undefined>(undefined);
const schemeName = ref("");
const schemeDesc = ref("");
const draftRules = ref<DispatchRule[]>([]);
const runEngine = ref<RealEngineChoice>(props.defaultEngine);

let localRuleSeq = 0;

const composer = reactive<{
  asset: DispatchAssetKey;
  action: DispatchRuleAction;
  value: number;
  startHour: number;
  endHour: number;
}>({
  asset: "QS",
  action: "release_flow",
  value: 80,
  startHour: 0,
  endHour: 10,
});

function allowedActionsFor(asset: DispatchAssetKey): DispatchRuleAction[] {
  return ASSET_OPTIONS.find((a) => a.key === asset)?.allowedActions ?? ["release_flow"];
}

const composerActions = computed(() => allowedActionsFor(composer.asset));

watch(
  () => composer.asset,
  (asset) => {
    const allowed = allowedActionsFor(asset);
    if (!allowed.includes(composer.action)) {
      composer.action = allowed[0];
    }
    composer.value = ACTION_META[composer.action].defaultVal;
  },
);

watch(
  () => composer.action,
  (act) => {
    composer.value = ACTION_META[act].defaultVal;
  },
);

watch(
  () => [props.open, props.editingScheme?.id],
  () => {
    if (!props.open) return;
    runEngine.value = props.defaultEngine;
    if (props.editingScheme) {
      editingId.value = props.editingScheme.id;
      schemeName.value = props.editingScheme.name;
      schemeDesc.value = props.editingScheme.desc;
      draftRules.value = props.editingScheme.rules.map((r) => ({ ...r, enabled: r.enabled !== false }));
    } else {
      editingId.value = undefined;
      schemeName.value = sim.nextCustomSchemeName();
      schemeDesc.value = "";
      draftRules.value = [];
    }
    composer.endHour = Math.min(maxHours.value, Math.max(6, Math.round(maxHours.value * 0.4)));
  },
  { immediate: true },
);

function syncRuleNote(r: DispatchRule) {
  r.assetName = ASSET_DISPLAY[r.asset];
  r.unit = ACTION_META[r.action].unit;
  r.note = formatRuleNote(r);
}

function addRule() {
  const startH = Math.max(0, Math.min(maxHours.value - 1, Math.round(composer.startHour || 0)));
  const endH = Math.max(startH + 1, Math.min(maxHours.value, Math.round(composer.endHour || startH + 4)));
  const val = normalizeRuleValue(composer.action, composer.value);
  const rule: DispatchRule = {
    id: `crule-${Date.now().toString(36)}-${++localRuleSeq}`,
    asset: composer.asset,
    assetName: ASSET_DISPLAY[composer.asset],
    action: composer.action,
    value: val,
    unit: ACTION_META[composer.action].unit,
    startHour: startH,
    endHour: endH,
    note: "",
    enabled: true,
    source: "manual",
  };
  syncRuleNote(rule);
  draftRules.value.push(rule);
}

function toggleRuleEnabled(rule: DispatchRule, e: Event) {
  rule.enabled = (e.target as HTMLInputElement).checked;
}

function onRuleAssetChange(rule: DispatchRule, e: Event) {
  const nextAsset = (e.target as HTMLSelectElement).value as DispatchAssetKey;
  rule.asset = nextAsset;
  const allowed = allowedActionsFor(nextAsset);
  if (!allowed.includes(rule.action)) {
    rule.action = allowed[0];
    rule.value = normalizeRuleValue(rule.action, ACTION_META[rule.action].defaultVal);
  }
  syncRuleNote(rule);
}

function onRuleActionChange(rule: DispatchRule, e: Event) {
  const nextAct = (e.target as HTMLSelectElement).value as DispatchRuleAction;
  rule.action = nextAct;
  rule.value = normalizeRuleValue(nextAct, ACTION_META[nextAct].defaultVal);
  syncRuleNote(rule);
}

function onRuleValueInput(rule: DispatchRule, e: Event) {
  const raw = Number((e.target as HTMLInputElement).value);
  if (!Number.isFinite(raw)) return;
  rule.value = normalizeRuleValue(rule.action, raw);
  syncRuleNote(rule);
}

function onRuleStartInput(rule: DispatchRule, e: Event) {
  const v = Math.max(0, Math.min(maxHours.value - 1, Math.round(Number((e.target as HTMLInputElement).value) || 0)));
  rule.startHour = v;
  if (rule.endHour <= v) rule.endHour = Math.min(maxHours.value, v + 1);
  syncRuleNote(rule);
}

function onRuleEndInput(rule: DispatchRule, e: Event) {
  const v = Math.max(rule.startHour + 1, Math.min(maxHours.value, Math.round(Number((e.target as HTMLInputElement).value) || 1)));
  rule.endHour = v;
  syncRuleNote(rule);
}

function moveRule(idx: number, dir: -1 | 1) {
  const target = idx + dir;
  if (target < 0 || target >= draftRules.value.length) return;
  const [item] = draftRules.value.splice(idx, 1);
  draftRules.value.splice(target, 0, item);
}

function duplicateRule(idx: number) {
  const src = draftRules.value[idx];
  if (!src) return;
  const span = Math.max(1, src.endHour - src.startHour);
  const nextStart = Math.min(maxHours.value - 1, src.endHour);
  const nextEnd = Math.min(maxHours.value, nextStart + span);
  const copy: DispatchRule = {
    ...src,
    id: `crule-${Date.now().toString(36)}-${++localRuleSeq}`,
    startHour: nextStart < nextEnd ? nextStart : src.startHour,
    endHour: nextStart < nextEnd ? nextEnd : src.endHour,
  };
  syncRuleNote(copy);
  draftRules.value.splice(idx + 1, 0, copy);
}

function removeRule(idx: number) {
  draftRules.value.splice(idx, 1);
}

// 规则拖拽排序
const dragIdx = ref<number | null>(null);
const dropIdx = ref<number | null>(null);

function onDragStart(idx: number, e: DragEvent) {
  dragIdx.value = idx;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(idx));
  }
}
function onDragOver(idx: number) {
  dropIdx.value = idx;
}
function onDragLeave(idx: number) {
  if (dropIdx.value === idx) dropIdx.value = null;
}
function onDrop(targetIdx: number) {
  if (dragIdx.value != null && dragIdx.value !== targetIdx) {
    const [moved] = draftRules.value.splice(dragIdx.value, 1);
    draftRules.value.splice(targetIdx, 0, moved);
  }
  dragIdx.value = null;
  dropIdx.value = null;
}
function onDragEnd() {
  dragIdx.value = null;
  dropIdx.value = null;
}

// 可视化时间轴拖动调整起止时段
const trackRefs = new Map<string, HTMLElement>();
function setTrackRef(id: string, el: HTMLElement | null) {
  if (el) trackRefs.set(id, el);
  else trackRefs.delete(id);
}

function barStyle(rule: DispatchRule) {
  const H = maxHours.value;
  const left = (Math.max(0, rule.startHour) / H) * 100;
  const width = (Math.max(1, rule.endHour - rule.startHour) / H) * 100;
  return { left: `${left}%`, width: `${Math.min(100 - left, width)}%` };
}

let activeBarDrag: {
  rule: DispatchRule;
  mode: "move" | "start" | "end";
  startX: number;
  origStart: number;
  origEnd: number;
  trackWidth: number;
} | null = null;

function onPointerMove(e: PointerEvent) {
  if (!activeBarDrag) return;
  const { rule, mode, startX, origStart, origEnd, trackWidth } = activeBarDrag;
  const H = maxHours.value;
  const deltaH = Math.round(((e.clientX - startX) / Math.max(1, trackWidth)) * H);
  if (mode === "move") {
    const span = origEnd - origStart;
    const ns = Math.max(0, Math.min(H - span, origStart + deltaH));
    rule.startHour = ns;
    rule.endHour = ns + span;
  } else if (mode === "start") {
    rule.startHour = Math.max(0, Math.min(origEnd - 1, origStart + deltaH));
  } else {
    rule.endHour = Math.max(origStart + 1, Math.min(H, origEnd + deltaH));
  }
  syncRuleNote(rule);
}

function onPointerUp() {
  activeBarDrag = null;
  window.removeEventListener("pointermove", onPointerMove);
  window.removeEventListener("pointerup", onPointerUp);
}

function startBarDrag(rule: DispatchRule, mode: "move" | "start" | "end", e: PointerEvent) {
  const track = trackRefs.get(rule.id);
  if (!track) return;
  const rect = track.getBoundingClientRect();
  activeBarDrag = {
    rule,
    mode,
    startX: e.clientX,
    origStart: rule.startHour,
    origEnd: rule.endHour,
    trackWidth: rect.width,
  };
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
}

onUnmounted(onPointerUp);

function submitSave(runNow: boolean) {
  if (!draftRules.value.length) return;
  const saved = sim.saveCustomScheme({
    id: editingId.value,
    name: schemeName.value.trim() || sim.nextCustomSchemeName(),
    desc: schemeDesc.value.trim(),
    rules: draftRules.value.map((r) => ({ ...r })),
  });
  emit("saved", { scheme: saved, runNow, engine: runEngine.value });
}
</script>

<style scoped>
.csm-mask {
  position: absolute;
  inset: 0;
  z-index: 80;
  background: rgba(2, 10, 18, 0.72);
  backdrop-filter: blur(5px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.csm-dlg {
  width: 780px;
  max-width: 94%;
  max-height: 88%;
  display: flex;
  flex-direction: column;
  border-color: rgba(58, 224, 255, 0.55);
  box-shadow: 0 22px 60px rgba(0, 0, 0, 0.78), 0 0 28px rgba(23, 195, 207, 0.18);
}
.csm-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid rgba(23, 195, 207, 0.25);
  background: linear-gradient(90deg, rgba(14, 54, 74, 0.65), rgba(6, 28, 42, 0.4));
}
.csm-head .bar {
  width: 3px;
  height: 15px;
  background: linear-gradient(180deg, var(--cyan), var(--aqua));
}
.csm-head h3 {
  font-size: 15px;
  letter-spacing: 0.06em;
  color: #fff;
}
.csm-x {
  margin-left: auto;
  width: 26px;
  height: 26px;
  font-size: 20px;
  line-height: 1;
  color: var(--mut);
  border-radius: 3px;
}
.csm-x:hover {
  color: #fff;
  background: rgba(58, 224, 255, 0.18);
}

.csm-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.csm-meta {
  display: grid;
  grid-template-columns: 0.9fr 1.3fr;
  gap: 10px;
}
.csm-meta label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: var(--mut);
}
.csm-meta input {
  width: 100%;
  font-size: 13px;
}

.csm-composer {
  padding: 10px 12px;
  border-radius: 4px;
  background: rgba(4, 20, 32, 0.78);
  border: 1px solid rgba(58, 224, 255, 0.28);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cc-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--cyan);
}
.cc-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.cc-sel {
  font-size: 12px;
  padding: 4px 7px;
  min-width: 120px;
}
.cc-val-wrap,
.cc-time-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--mut);
}
.cc-num,
.cr-num {
  width: 64px;
  padding: 3px 6px;
  font-size: 12.5px;
  font-family: var(--font-num);
  font-weight: 700;
  color: var(--cyan);
  background: rgba(3, 15, 24, 0.9);
  border: 1px solid var(--line);
  border-radius: 3px;
}
.cc-hr,
.cr-hr {
  width: 44px;
  padding: 3px 5px;
  font-size: 12.5px;
  font-family: var(--font-num);
  font-weight: 700;
  color: var(--ink);
  background: rgba(3, 15, 24, 0.9);
  border: 1px solid var(--line);
  border-radius: 3px;
  text-align: center;
}
.cc-u {
  font-size: 11px;
  color: var(--mut2);
}
.cc-sep {
  color: var(--mut2);
}
.cc-add-btn {
  margin-left: auto;
  padding: 5px 12px;
}

.csm-rules-box {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-height: 180px;
}
.cr-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--ink);
}
.cr-tip {
  font-size: 11px;
  color: var(--mut2);
}
.cr-clear {
  margin-left: auto;
  padding: 2px 8px;
  font-size: 11px;
}
.cr-empty {
  padding: 28px 16px;
  text-align: center;
  font-size: 12px;
  color: var(--mut2);
  border: 1px dashed rgba(23, 195, 207, 0.28);
  border-radius: 4px;
  background: rgba(4, 18, 28, 0.45);
}
.cr-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.cr-card {
  padding: 8px 10px;
  border-radius: 4px;
  border: 1px solid rgba(23, 195, 207, 0.3);
  background: rgba(6, 28, 42, 0.78);
  display: flex;
  flex-direction: column;
  gap: 7px;
  transition: border-color 0.15s, opacity 0.15s, transform 0.15s;
}
.cr-card.disabled {
  opacity: 0.48;
  border-style: dashed;
}
.cr-card.dragging {
  opacity: 0.42;
}
.cr-card.drop-over {
  border-color: var(--cyan);
  box-shadow: 0 -2px 0 var(--cyan);
}
.cr-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
}
.cr-grip {
  cursor: grab;
  color: var(--mut2);
  font-size: 14px;
  letter-spacing: -1px;
  padding: 0 2px;
  user-select: none;
}
.cr-grip:hover {
  color: var(--cyan);
}
.cr-idx {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: rgba(23, 195, 207, 0.18);
  border: 1px solid rgba(58, 224, 255, 0.35);
  color: var(--cyan);
  font-size: 11px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.cr-chk input {
  cursor: pointer;
  accent-color: var(--cyan);
}
.cr-sel {
  font-size: 11.5px;
  padding: 3px 6px;
  min-width: 108px;
}
.cr-sel.act {
  min-width: 96px;
}
.cr-inline-num,
.cr-inline-hr {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.cr-ops {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.cr-op {
  width: 22px;
  height: 22px;
  border-radius: 3px;
  border: 1px solid rgba(18, 69, 90, 0.8);
  background: rgba(4, 18, 28, 0.7);
  color: var(--mut);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.cr-op:hover:not(:disabled) {
  border-color: var(--cyan);
  color: var(--cyan);
}
.cr-op.del:hover {
  border-color: var(--red);
  color: var(--red);
}
.cr-op:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

/* 可视化时间轴拖动条 */
.cr-tl-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-left: 24px;
}
.tl-lbl {
  font-size: 10px;
  color: var(--mut2);
  min-width: 24px;
}
.tl-track {
  position: relative;
  flex: 1;
  height: 18px;
  border-radius: 3px;
  background: rgba(3, 14, 23, 0.88);
  border: 1px solid rgba(18, 69, 90, 0.72);
  overflow: hidden;
  user-select: none;
}
.tl-bar {
  position: absolute;
  top: 1px;
  bottom: 1px;
  border-radius: 2px;
  background: linear-gradient(90deg, rgba(23, 195, 207, 0.45), rgba(58, 224, 255, 0.7));
  border: 1px solid var(--cyan);
  cursor: grab;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 14px;
}
.tl-bar:active {
  cursor: grabbing;
}
.tl-txt {
  font-size: 10px;
  color: #02141e;
  font-weight: 700;
  pointer-events: none;
  white-space: nowrap;
  overflow: hidden;
  padding: 0 6px;
}
.tl-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 7px;
  cursor: ew-resize;
  background: rgba(255, 255, 255, 0.22);
}
.tl-handle.left {
  left: 0;
}
.tl-handle.right {
  right: 0;
}
.tl-handle:hover {
  background: rgba(255, 255, 255, 0.65);
}

.csm-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-top: 1px solid var(--line);
  background: rgba(4, 18, 28, 0.85);
}
.cf-eng {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cf-seg button {
  padding: 3px 10px;
  font-size: 11.5px;
}
.cf-btns {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
