<template>
  <div class="so">
    <!-- 统一左栏：紧凑签发审核与导出面板 -->
    <aside class="panel so-act">
      <div class="panel-h">
        <span class="bar"></span>
        <h3>签发审核与导出</h3>
        <span class="tag cyan num" style="margin-left:auto">{{ docModel.orderNoText }}</span>
      </div>

      <div class="sa-body">
        <div class="sa-brief">
          <div class="sb-row"><span>降雨情景</span><b>{{ sim.scenario.name }}</b></div>
          <div class="sb-row"><span>采纳方案</span><b style="color:var(--green)">{{ sim.schemeName }}</b></div>
          <div class="sb-row">
            <span>瓶窑洪峰</span>
            <b class="num" style="color:var(--cyan)">
              {{ m.pyPeak.toFixed(2) }} m
              <small v-if="m.levelDropM >= 0.01" style="color:var(--green)">（▼{{ m.levelDropM.toFixed(2) }}m）</small>
            </b>
          </div>
        </div>

        <div class="sa-form">
          <label>值班调度员<input v-model="meta.operator" type="text" /></label>
          <label>技术审核人<input v-model="meta.reviewer" type="text" /></label>
          <label>防汛签发人<input v-model="meta.issuer" type="text" /></label>
          <label>
            执行补充说明
            <textarea v-model="meta.remark" rows="3" placeholder="可填写现场巡塘与闸门核验要求"></textarea>
          </label>
        </div>

        <div class="sa-btns">
          <button type="button" class="btn primary big" @click="exportOrder">
            生成并下载正式调令 (.docx)
          </button>
          <div class="sa-sub-btns">
            <button type="button" class="btn ghost sm" @click="wf.setStep('dispatch')">
              ← 返回调度推演
            </button>
            <button type="button" class="btn ghost sm" @click="wf.setStep('live')">
              返回实时态势
            </button>
          </div>
        </div>

        <div class="sa-hist">
          <div class="lab">已签发调令记录</div>
          <div v-if="!app.orders.length" class="empty">本班次尚无已导出调令</div>
          <div v-for="o in app.orders" :key="o.no" class="hist-row">
            <span class="num" style="color:var(--cyan)">{{ o.no }}</span>
            <span class="hr-nm">{{ o.name }}</span>
            <span class="lab">{{ o.tm }}</span>
          </div>
        </div>
      </div>
    </aside>

    <!-- 统一右栏：1:1 A4 红头 Word 公文真实预览器 -->
    <section class="so-preview">
      <OrderDocPreview :doc="docModel" @export="exportOrder" />
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive } from "vue";
import OrderDocPreview from "../components/OrderDocPreview.vue";
import { useSim } from "../stores/sim";
import { useApp } from "../stores/app";
import { useWorkflow } from "../stores/workflow";
import { buildOrderDocModel, generateOrderDocx, type OrderDocOptions } from "../lib/docxOrder";

const sim = useSim();
const app = useApp();
const wf = useWorkflow();

const meta = reactive({
  operator: "防汛值班员",
  reviewer: "流域总工",
  issuer: "防指指挥长",
  remark: "各水库、闸站按时段严格执行，逐小时报送实测水位与下泄流量。",
});

const m = computed(
  () =>
    sim.result?.metrics ?? {
      pyPeak: 0,
      basePyPeak: 0,
      peakCutPct: 0,
      levelDropM: 0,
      inundKm2: 0,
      baseInundKm2: 0,
      depthM: 0,
      baseDepthM: 0,
      depthReduceM: 0,
      bhVolWm3: 0,
      nhVolWm3: 0,
      rsvMax: { QS: 0, STZ: 0, SL: 0, DHK: 0 },
    },
);

const docOptions = computed<OrderDocOptions>(() => {
  void sim.resultsTick;
  return {
    scenarioName: sim.scenario.name,
    scenarioDesc: sim.scenario.desc,
    schemes: sim.schemes(),
    chosen: sim.schemeKey,
    orderNo: app.orderCount,
    model: sim.model,
    activeResult: sim.result ?? undefined,
    params: sim.params,
    dispatchRules: sim.dispatchRules,
    schemeName: sim.schemeName,
    savedCustomSchemes: sim.savedCustomSchemes,
    meta: { ...meta },
  };
});

const docModel = computed(() => buildOrderDocModel(docOptions.value));

async function exportOrder() {
  if (!sim.result) return;
  const no = docModel.value.orderNoText;
  const fname = await generateOrderDocx({
    ...docOptions.value,
    orderNo: app.orderCount++,
  });
  app.orders.unshift({ no, name: fname, tm: new Date().toTimeString().slice(0, 5) });
  app.toast(`正式调令已签发下载：${fname}`, "ok");
}
</script>

<style scoped>
.so {
  display: grid;
  grid-template-columns: var(--ws-left-w, 388px) 1fr;
  gap: 10px;
  height: 100%;
  min-height: 0;
}
.so-act,
.so-preview {
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.sa-body {
  flex: 1;
  min-height: 0;
  padding: 10px 11px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
}
.sa-brief {
  padding: 8px 10px;
  border-radius: 4px;
  background: rgba(5, 25, 38, 0.72);
  border: 1px solid rgba(23, 195, 207, 0.25);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.sb-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--mut);
}
.sb-row b {
  color: var(--ink);
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sa-form {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.sa-form label {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11.5px;
  color: var(--mut);
}
.sa-form textarea {
  resize: vertical;
  font-size: 12px;
  line-height: 1.45;
}
.sa-btns {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.sa-sub-btns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
}
.sa-sub-btns button {
  justify-content: center;
}
.btn.big {
  width: 100%;
  justify-content: center;
  padding: 9px 12px;
  font-size: 13.5px;
}
.sa-hist {
  flex: 1;
  min-height: 70px;
  border-top: 1px solid var(--line);
  padding-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  overflow-y: auto;
}
.hist-row {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--mut);
}
.hr-nm {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.empty {
  font-size: 11.5px;
  color: var(--mut2);
}
</style>
