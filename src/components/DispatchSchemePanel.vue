<template>
  <div class="dsp">
    <!-- 对比态：原地切换为多方案综合对比面板 -->
    <SchemeComparePanel
      v-if="sim.compareViewActive && compareEntries.length >= 2"
      mode="dispatch"
      :entries="compareEntries"
      @back="sim.setCompareViewActive(false)"
      @clear="sim.clearCompareSchemes()"
      @remove="sim.removeCompareScheme($event)"
      @focus-scheme="onSwitchExistingView($event)"
    />

    <!-- 默认态：三类核心调度方案池（优化调度 / 调令调度 / 自定义调度） -->
    <template v-else>
      <div v-if="!hideHeader" class="panel-h dsp-lh">
        <span class="bar"></span>
        <h3>调度方案池</h3>
        <button type="button" class="btn primary sm dsp-new-btn" @click="openNewCustomModal">
          + 自定义方案
        </button>
        <slot name="header-extra"></slot>
      </div>

      <div v-else class="dsp-mini-bar">
        <span class="tag green">{{ sim.schemeName }}</span>
        <button type="button" class="btn primary sm dsp-new-btn" @click="openNewCustomModal">
          + 自定义方案
        </button>
      </div>

      <slot name="top-extra"></slot>

      <div class="sch-acc">
        <div
          v-for="item in poolItems"
          :key="item.key"
          class="acc-card"
          :class="{
            expanded: expandedKey === item.key,
            active: activeNormKey === item.key,
            running: sim.isJobRunning && sim.job.schemeKey === item.key,
            compared: isInCompare(item.key),
          }"
        >
          <div class="acc-head-wrap">
            <button type="button" class="acc-head" @click="toggleCard(item.key)">
              <span class="acc-chev">{{ expandedKey === item.key ? "▾" : "▸" }}</span>
              <div class="acc-h-main">
                <div class="acc-h-row1">
                  <b class="acc-title">{{ item.title }}</b>
                  <span class="tag" :class="item.tagTone">{{ item.shortTag }}</span>
                </div>
                <div class="acc-h-row2">
                  <span v-if="getCardCachedResult(item.key)" class="acc-mini-m num">
                    瓶窑 <b>{{ getCardCachedResult(item.key)!.metrics.pyPeak.toFixed(2) }}m</b>
                    <template v-if="item.key !== 'RULE' && getCardCachedResult(item.key)!.metrics.levelDropM >= 0.01">
                      <i class="drop">▼{{ getCardCachedResult(item.key)!.metrics.levelDropM.toFixed(2) }}m</i>
                    </template>
                    · 淹没 {{ getCardCachedResult(item.key)!.metrics.inundKm2.toFixed(1) }}km²
                  </span>
                  <span v-else class="lab-sub">{{ item.goalText }}</span>
                </div>
              </div>

              <div class="acc-badges">
                <span v-if="sim.isJobRunning && sim.job.schemeKey === item.key" class="tag cyan">
                  {{ Math.round(sim.job.progress) }}%
                </span>
                <span v-else-if="activeNormKey === item.key" class="tag green">当前</span>
                <span v-else-if="hasAnyRealResult(item.key)" class="tag cyan">已算</span>
              </div>
            </button>

            <!-- 加入对比按钮（+ / ✓） -->
            <button
              type="button"
              class="cmp-plus"
              :class="{ added: isInCompare(item.key) }"
              :style="compareBtnStyle(item.key)"
              :title="isInCompare(item.key) ? '点击移出对比' : '加入多方案对比'"
              @click.stop="toggleCompare(item.key)"
            >
              {{ isInCompare(item.key) ? "✓" : "+" }}
            </button>
          </div>

          <!-- 展开详情：简洁策略/规则摘要 + 模型切换与计算按钮（不含冗余工程明细表） -->
          <div v-if="expandedKey === item.key" class="acc-body">
            <p class="acc-desc">{{ item.summary }}</p>

            <!-- 已保存的自定义方案：展示精简规则胶囊与编辑/复制/删除按钮 -->
            <div v-if="item.saved" class="cust-summary">
              <div class="cs-rules" v-if="item.saved.rules.length">
                <div
                  v-for="(r, rIdx) in item.saved.rules"
                  :key="r.id"
                  class="cs-rule-row"
                  :class="{ off: r.enabled === false }"
                >
                  <span class="cs-idx num">{{ rIdx + 1 }}</span>
                  <span class="cs-tx">{{ r.note }}</span>
                </div>
              </div>
              <div class="cs-actions">
                <button type="button" class="btn sm" @click="openEditCustomModal(item.saved!)">
                  编辑规则
                </button>
                <button type="button" class="btn ghost sm" @click="onDuplicateCustom(item.saved!.id)">
                  复制
                </button>
                <button type="button" class="btn ghost sm del-btn" @click="onDeleteCustom(item.saved!.id)">
                  删除
                </button>
              </div>
            </div>

            <!-- 模型切换与计算按钮 -->
            <div class="calc-ctrl">
              <div class="cc-eng-row">
                <span class="cc-lab">计算模型</span>
                <div class="cc-seg">
                  <button
                    type="button"
                    :class="{ on: cardEngine === 'ai' }"
                    :disabled="sim.isJobRunning"
                    @click="cardEngine = 'ai'"
                  >
                    <span>AI 模型</span>
                    <small v-if="sim.hasRealSchemeForEngine(item.key, 'ai')" class="done-dot">✓</small>
                  </button>
                  <button
                    type="button"
                    :class="{ on: cardEngine === 'mech' }"
                    :disabled="sim.isJobRunning"
                    @click="cardEngine = 'mech'"
                  >
                    <span>机理模型</span>
                    <small v-if="sim.hasRealSchemeForEngine(item.key, 'mech')" class="done-dot">✓</small>
                  </button>
                </div>
              </div>

              <div class="cc-btns">
                <button
                  v-if="canDirectlySwitchView(item.key)"
                  type="button"
                  class="btn sm"
                  :disabled="sim.isJobRunning"
                  @click="onSwitchExistingView(item.key)"
                >
                  切换展示
                </button>
                <button
                  type="button"
                  class="btn primary sm cc-go"
                  :disabled="sim.isJobRunning"
                  @click="onCalculateScheme(item.key, item.title)"
                >
                  <span v-if="sim.isJobRunning && sim.job.schemeKey === item.key" class="mini-spin"></span>
                  {{
                    sim.isJobRunning && sim.job.schemeKey === item.key
                      ? `计算中 ${Math.round(sim.job.progress)}%`
                      : sim.hasRealSchemeForEngine(item.key, cardEngine)
                        ? "重新计算"
                        : "开始计算"
                  }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- 无已存自定义方案时的轻量引导卡 -->
        <button
          v-if="!sim.savedCustomSchemes.length"
          type="button"
          class="cust-add-card"
          @click="openNewCustomModal"
        >
          <span class="cac-plus">+</span>
          <div class="cac-tx">
            <b>自定义调度</b>
            <span>点击弹出规则编排面板，保存至方案池</span>
          </div>
        </button>
      </div>

      <!-- 多方案对比篮（勾选至少 1 个方案后呈现） -->
      <div v-if="sim.compareSchemeIds.length" class="cmp-tray">
        <div class="ct-chips">
          <span
            v-for="(cid, idx) in sim.compareSchemeIds"
            :key="cid"
            class="ct-chip"
          >
            <i :style="{ background: COMPARE_COLORS[idx % COMPARE_COLORS.length] }"></i>
            {{ schemeTitle(cid) }}
            <button type="button" @click="sim.removeCompareScheme(cid)">×</button>
          </span>
        </div>
        <div class="ct-ops">
          <button type="button" class="btn ghost sm" @click="sim.clearCompareSchemes()">清空</button>
          <button
            type="button"
            class="btn primary sm ct-go"
            :disabled="sim.compareSchemeIds.length < 2"
            @click="sim.setCompareViewActive(true)"
          >
            开始对比 ({{ sim.compareSchemeIds.length }})
          </button>
        </div>
      </div>

      <div v-if="$slots.footer" class="dsp-foot">
        <slot name="footer"></slot>
      </div>
    </template>

    <!-- 自定义调度定义弹窗 -->
    <CustomSchemeModal
      :open="modalOpen"
      :editing-scheme="editingScheme"
      :default-engine="cardEngine"
      @close="modalOpen = false"
      @saved="onCustomSchemeSaved"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import CustomSchemeModal from "./CustomSchemeModal.vue";
import SchemeComparePanel from "./SchemeComparePanel.vue";
import {
  COMPARE_COLORS,
  CORE_DISPATCH_SCHEMES,
  getSchemeProfile,
  normalizeSchemeKey,
  type DispatchSchemeProfile,
} from "../lib/dispatchSchemes";
import { useSim } from "../stores/sim";
import { useWorkflow } from "../stores/workflow";
import { useApp } from "../stores/app";
import type { RealEngineChoice, SavedCustomScheme, SimResult } from "../lib/types";

interface PoolItem extends DispatchSchemeProfile {
  saved?: SavedCustomScheme;
}

const props = withDefaults(
  defineProps<{
    hideHeader?: boolean;
  }>(),
  {
    hideHeader: false,
  },
);

const sim = useSim();
const wf = useWorkflow();
const app = useApp();

const activeNormKey = computed(() => normalizeSchemeKey(sim.schemeKey));
const expandedKey = ref<string>(wf.focusedSchemeKey || "OPT");
const cardEngine = ref<RealEngineChoice>(sim.selectedEngine === "mech" ? "mech" : "ai");

const modalOpen = ref(false);
const editingScheme = ref<SavedCustomScheme | null>(null);

watch(
  () => sim.schemeKey,
  (k) => {
    if (k) {
      expandedKey.value = normalizeSchemeKey(k);
    }
  },
);

watch(
  () => sim.selectedEngine,
  (eng) => {
    cardEngine.value = eng;
  },
);

watch(
  () => wf.focusedSchemeKey,
  (k) => {
    if (k) expandedKey.value = normalizeSchemeKey(k);
  },
);

const poolItems = computed<PoolItem[]>(() => {
  const customs: PoolItem[] = sim.savedCustomSchemes.map((s) => ({
    ...getSchemeProfile(s.id, sim.savedCustomSchemes),
    saved: s,
  }));
  return [...CORE_DISPATCH_SCHEMES, ...customs];
});

const compareEntries = computed(() => {
  void sim.resultsTick;
  return sim.getCompareEntries();
});

function schemeTitle(key: string): string {
  return getSchemeProfile(key, sim.savedCustomSchemes).title;
}

function isInCompare(key: string): boolean {
  return sim.compareSchemeIds.includes(key);
}

function compareBtnStyle(key: string) {
  const idx = sim.compareSchemeIds.indexOf(key);
  if (idx < 0) return {};
  const c = COMPARE_COLORS[idx % COMPARE_COLORS.length];
  return { borderColor: c, background: `${c}28`, color: c };
}

function toggleCompare(key: string) {
  sim.toggleCompareScheme(key);
}

function toggleCard(key: string) {
  expandedKey.value = expandedKey.value === key ? "" : key;
  if (expandedKey.value) {
    wf.focusScheme(key);
    if (sim.hasRealSchemeForEngine(key, sim.selectedEngine)) {
      cardEngine.value = sim.selectedEngine;
    } else if (sim.hasRealSchemeForEngine(key, "ai")) {
      cardEngine.value = "ai";
    } else if (sim.hasRealSchemeForEngine(key, "mech")) {
      cardEngine.value = "mech";
    }
  }
}

function getCardCachedResult(key: string): SimResult | null {
  return (
    sim.getRealSchemeResult(key, sim.selectedEngine) ??
    sim.getRealSchemeResult(key, "ai") ??
    sim.getRealSchemeResult(key, "mech") ??
    (key === "RULE" && sim.isBaselineOnly ? sim.result : null)
  );
}

function hasAnyRealResult(key: string): boolean {
  return sim.hasRealSchemeForEngine(key, "ai") || sim.hasRealSchemeForEngine(key, "mech");
}

function canDirectlySwitchView(key: string): boolean {
  if (activeNormKey.value === key && sim.selectedEngine === cardEngine.value && !sim.pendingRealCalc) {
    return false;
  }
  if (key === "RULE") return activeNormKey.value !== "RULE";
  return Boolean(sim.getRealSchemeResult(key, cardEngine.value));
}

async function onCalculateScheme(key: string, title: string) {
  const eng = cardEngine.value;
  const res = await sim.runSchemeCandidateJob({
    schemeKey: key,
    schemeTitle: title,
    engine: eng,
    force: sim.hasRealSchemeForEngine(key, eng),
  });
  if (res) {
    app.toast(`「${title}」计算完成`, "ok");
  }
}

async function onSwitchExistingView(key: string) {
  const ok = await sim.activateSchemeView(key, cardEngine.value);
  if (ok) {
    app.toast(`已切换至「${schemeTitle(key)}」`, "ok");
  }
}

function openNewCustomModal() {
  editingScheme.value = null;
  modalOpen.value = true;
}

function openEditCustomModal(scheme: SavedCustomScheme) {
  editingScheme.value = scheme;
  modalOpen.value = true;
}

function onDuplicateCustom(id: string) {
  const copy = sim.duplicateCustomScheme(id);
  if (copy) {
    expandedKey.value = copy.id;
    app.toast(`已复制为「${copy.name}」`, "ok");
  }
}

function onDeleteCustom(id: string) {
  const title = schemeTitle(id);
  sim.deleteCustomScheme(id);
  app.toast(`已移除「${title}」`, "warn");
}

async function onCustomSchemeSaved(payload: {
  scheme: SavedCustomScheme;
  runNow: boolean;
  engine: RealEngineChoice;
}) {
  modalOpen.value = false;
  expandedKey.value = payload.scheme.id;
  cardEngine.value = payload.engine;
  wf.focusScheme(payload.scheme.id);
  app.toast(`已保存「${payload.scheme.name}」至方案池`, "ok");
  if (payload.runNow) {
    await onCalculateScheme(payload.scheme.id, payload.scheme.name);
  }
}
</script>

<style scoped>
.dsp {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.dsp-lh {
  gap: 6px;
}
.dsp-mini-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-bottom: 1px solid rgba(18, 69, 90, 0.55);
  flex-shrink: 0;
}
.dsp-new-btn {
  margin-left: auto;
  padding: 3px 9px;
  font-size: 11.5px;
  white-space: nowrap;
}

.sch-acc {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.acc-card {
  border: 1px solid rgba(18, 69, 90, 0.85);
  border-radius: 4px;
  background: rgba(5, 24, 36, 0.62);
  transition: border-color 0.16s, background 0.16s, box-shadow 0.16s;
}
.acc-card:hover {
  border-color: rgba(58, 224, 255, 0.45);
}
.acc-card.active {
  border-left: 3px solid var(--green);
}
.acc-card.expanded {
  border-color: var(--cyan);
  background: rgba(7, 30, 44, 0.88);
  box-shadow: inset 0 0 14px rgba(58, 224, 255, 0.08);
}
.acc-card.running {
  border-color: var(--cyan);
  box-shadow: 0 0 12px rgba(58, 224, 255, 0.22);
}

.acc-head-wrap {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-right: 7px;
}
.acc-head {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 8px 6px 8px 9px;
  text-align: left;
  background: transparent;
  border: none;
  cursor: pointer;
}
.acc-chev {
  color: var(--cyan);
  font-size: 12px;
  line-height: 1.4;
  width: 11px;
  flex-shrink: 0;
}
.acc-h-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.acc-h-row1 {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.acc-title {
  font-size: 12.5px;
  color: #eaf6f9;
}
.acc-h-row2 {
  font-size: 11px;
  color: var(--mut);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lab-sub {
  font-size: 11px;
  color: var(--mut);
}
.acc-mini-m {
  color: var(--mut);
  font-size: 11.5px;
}
.acc-mini-m b {
  color: var(--cyan);
}
.acc-mini-m .drop {
  font-style: normal;
  color: var(--green);
  margin-left: 4px;
  font-weight: 700;
}
.acc-badges {
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.cmp-plus {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 1px solid rgba(58, 224, 255, 0.45);
  background: rgba(6, 28, 42, 0.85);
  color: var(--cyan);
  font-size: 15px;
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: all 0.15s;
}
.cmp-plus:hover {
  background: rgba(58, 224, 255, 0.22);
  transform: scale(1.06);
}
.cmp-plus.added {
  font-size: 12px;
}

.acc-body {
  padding: 0 9px 9px;
  border-top: 1px dashed rgba(18, 69, 90, 0.7);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.acc-desc {
  margin: 7px 0 0;
  font-size: 11.5px;
  color: var(--ink);
  line-height: 1.48;
  opacity: 0.9;
}

/* 自定义方案紧凑规则预览 */
.cust-summary {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cs-rules {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 132px;
  overflow-y: auto;
}
.cs-rule-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 7px;
  border-radius: 3px;
  background: rgba(4, 18, 28, 0.75);
  border: 1px solid rgba(23, 195, 207, 0.22);
  font-size: 11px;
  color: var(--ink);
}
.cs-rule-row.off {
  opacity: 0.45;
  text-decoration: line-through;
}
.cs-idx {
  color: var(--cyan);
  font-size: 10.5px;
  min-width: 14px;
}
.cs-tx {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cs-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.cs-actions .del-btn {
  margin-left: auto;
  color: var(--mut);
}
.cs-actions .del-btn:hover {
  color: var(--red);
  border-color: rgba(255, 77, 94, 0.5);
}

.calc-ctrl {
  padding: 7px 8px;
  border-radius: 3px;
  background: linear-gradient(90deg, rgba(6, 28, 42, 0.92), rgba(9, 38, 56, 0.85));
  border: 1px solid rgba(58, 224, 255, 0.3);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.cc-eng-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.cc-lab {
  font-size: 11px;
  font-weight: 600;
  color: var(--mut);
  white-space: nowrap;
}
.cc-seg {
  display: grid;
  grid-template-columns: 1fr 1fr;
  flex: 1;
  border: 1px solid rgba(58, 224, 255, 0.35);
  border-radius: 3px;
  overflow: hidden;
  background: rgba(3, 15, 24, 0.9);
}
.cc-seg button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 4px 6px;
  font-size: 11.5px;
  color: var(--mut);
  border-right: 1px solid rgba(18, 69, 90, 0.7);
}
.cc-seg button:last-child {
  border-right: none;
}
.cc-seg button.on {
  color: #fff;
  font-weight: 700;
  background: linear-gradient(180deg, rgba(23, 195, 207, 0.36), rgba(14, 118, 146, 0.44));
}
.done-dot {
  color: var(--green);
  font-size: 10px;
}
.cc-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}
.cc-go {
  flex: 1;
  justify-content: center;
  gap: 6px;
  font-weight: 700;
}

.cust-add-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 11px;
  border-radius: 4px;
  border: 1px dashed rgba(58, 224, 255, 0.42);
  background: rgba(5, 24, 36, 0.45);
  text-align: left;
  transition: all 0.16s;
}
.cust-add-card:hover {
  border-color: var(--cyan);
  background: rgba(23, 195, 207, 0.12);
}
.cac-plus {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: rgba(58, 224, 255, 0.18);
  color: var(--cyan);
  font-size: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.cac-tx {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cac-tx b {
  font-size: 12.5px;
  color: var(--cyan);
}
.cac-tx span {
  font-size: 11px;
  color: var(--mut);
}

/* 底部多方案对比篮 */
.cmp-tray {
  padding: 7px 9px;
  border-top: 1px solid rgba(58, 224, 255, 0.35);
  background: rgba(5, 26, 40, 0.94);
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}
.ct-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.ct-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 6px;
  border-radius: 3px;
  background: rgba(8, 36, 52, 0.85);
  border: 1px solid rgba(23, 195, 207, 0.3);
  font-size: 11px;
  color: var(--ink);
}
.ct-chip i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.ct-chip button {
  color: var(--mut2);
  font-size: 13px;
  line-height: 1;
}
.ct-chip button:hover {
  color: var(--red);
}
.ct-ops {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ct-go {
  flex: 1;
  justify-content: center;
}

.dsp-foot {
  padding: 8px;
  border-top: 1px solid var(--line);
  display: flex;
  align-items: center;
  gap: 7px;
  background: rgba(4, 18, 28, 0.75);
  flex-shrink: 0;
}
.mini-spin {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-top-color: #fff;
  animation: dsp-spin 0.75s linear infinite;
}
@keyframes dsp-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
