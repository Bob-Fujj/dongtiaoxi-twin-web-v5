<template>
  <div class="odp">
    <!-- 顶部文档预览工具栏 -->
    <div class="odp-bar">
      <div class="odp-file">
        <span class="doc-ico">W</span>
        <b class="odp-fn">{{ doc.fileName }}</b>
        <span class="tag green">实时同步</span>
      </div>

      <div class="odp-tools">
        <div class="seg odp-zoom">
          <button type="button" :class="{ on: zoom === 0.78 }" @click="zoom = 0.78">78%</button>
          <button type="button" :class="{ on: zoom === 0.9 }" @click="zoom = 0.9">90%</button>
          <button type="button" :class="{ on: zoom === 1 }" @click="zoom = 1">100%</button>
        </div>
        <button type="button" class="btn ghost sm" @click="printPreview">打印 / PDF</button>
        <button type="button" class="btn primary sm" @click="emit('export')">下载 .docx</button>
      </div>
    </div>

    <!-- A4 白色公文纸张仿真预览区 -->
    <div class="odp-canvas">
      <div class="odp-scale-wrap" :style="wrapStyle">
        <article ref="paperRef" class="a4-paper">
          <!-- 红头文件抬头 -->
          <header class="red-header">
            <h1 class="rh-title">{{ doc.title }}</h1>
            <div class="rh-no">{{ doc.orderNoText }}</div>
            <div class="rh-rule">
              <i class="thick"></i>
              <i class="thin"></i>
            </div>
          </header>

          <!-- 签发单位与日期 -->
          <section class="doc-meta">
            <div><span>签发单位：</span>{{ doc.issuerOrg }}</div>
            <div><span>签发日期：</span>{{ doc.dateStr }}</div>
          </section>

          <!-- 一、汛情与情景概述 -->
          <section class="doc-sec">
            <h2>一、汛情与情景概述</h2>
            <p v-for="(line, i) in doc.overviewParagraphs" :key="i" class="indent">{{ line }}</p>
          </section>

          <!-- 二、调度方案比选总结 -->
          <section class="doc-sec">
            <h2>二、调度方案比选总结</h2>
            <table class="doc-tb">
              <thead>
                <tr>
                  <th v-for="th in doc.compareTableHead" :key="th">{{ th }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(r, idx) in doc.compareTableRows" :key="idx" :class="{ chosen: r.chosen }">
                  <td v-for="(c, cIdx) in r.cells" :key="cIdx">{{ c }}</td>
                </tr>
              </tbody>
            </table>
            <p class="indent bold-p">{{ doc.compareConclusion }}</p>
          </section>

          <!-- 三、量化调度成效 -->
          <section class="doc-sec">
            <h2>三、量化调度成效</h2>
            <p v-for="(line, i) in doc.effectItems" :key="i" class="indent">{{ line }}</p>
          </section>

          <!-- 四、分工程调度指令表 -->
          <section class="doc-sec">
            <h2>四、分工程调度指令表</h2>
            <table class="doc-tb">
              <thead>
                <tr>
                  <th v-for="th in doc.instructionHead" :key="th">{{ th }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(r, idx) in doc.instructionRows" :key="idx" :class="{ custom: r.highlight }">
                  <td v-for="(c, cIdx) in r.cells" :key="cIdx">{{ c }}</td>
                </tr>
              </tbody>
            </table>
          </section>

          <!-- 五、执行要求 -->
          <section class="doc-sec">
            <h2>五、执行要求</h2>
            <p v-for="(line, i) in doc.executionItems" :key="i" class="indent">{{ line }}</p>
          </section>

          <!-- 签字栏与红章落款 -->
          <footer class="doc-sign">
            <div class="sign-row">
              <span>值班调度员：<u>{{ doc.operator }}</u></span>
              <span>技术审核：<u>{{ doc.reviewer }}</u></span>
              <span>防汛签发：<u>{{ doc.issuer }}</u></span>
            </div>

            <div class="stamp-block">
              <div class="org-date">
                <div>东苕溪流域防汛指挥中心</div>
                <div>{{ doc.dateStr }}</div>
              </div>
              <svg class="red-seal" viewBox="0 0 120 120" aria-hidden="true">
                <circle cx="60" cy="60" r="54" fill="none" stroke="#c82323" stroke-width="3.2" />
                <circle cx="60" cy="60" r="49" fill="none" stroke="#c82323" stroke-width="1" />
                <polygon
                  points="60,36 65,51 81,51 68,60 73,75 60,66 47,75 52,60 39,51 55,51"
                  fill="#c82323"
                />
                <defs>
                  <path id="sealArc" d="M 18,60 A 42,42 0 1,1 102,60" />
                </defs>
                <text fill="#c82323" font-size="11.5" font-weight="700" letter-spacing="2.2">
                  <textPath href="#sealArc" startOffset="50%" text-anchor="middle">东苕溪流域防洪调度专用章</textPath>
                </text>
                <text x="60" y="96" text-anchor="middle" fill="#c82323" font-size="9.5" font-weight="700">
                  电子签发预览
                </text>
              </svg>
            </div>
          </footer>

          <div class="page-no">— 第 1 页 —</div>
        </article>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import type { OrderDocModel } from "../lib/docxOrder";

const props = defineProps<{
  doc: OrderDocModel;
}>();

const emit = defineEmits<{
  (e: "export"): void;
}>();

const zoom = ref<number>(0.9);
const paperRef = ref<HTMLElement | null>(null);

const wrapStyle = computed(() => ({
  transform: `scale(${zoom.value})`,
  transformOrigin: "top center",
  marginBottom: `${Math.round((zoom.value - 1) * 1120)}px`,
}));

function printPreview() {
  if (!paperRef.value) return;
  const win = window.open("", "_blank", "width=900,height=1050");
  if (!win) return;
  const html = paperRef.value.outerHTML;
  win.document.write(`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${props.doc.fileName}</title><style>
    body { margin: 0; padding: 18px; background: #fff; font-family: "FangSong", "STFangsong", "Songti SC", "SimSun", serif; color: #1a1a1a; }
    .a4-paper { width: 100%; max-width: 794px; margin: 0 auto; padding: 36px 48px; box-sizing: border-box; position: relative; }
    .red-header { text-align: center; margin-bottom: 18px; }
    .rh-title { font-size: 28px; color: #c41e1e; letter-spacing: 0.16em; margin: 0 0 8px; font-family: "SimHei", "Heiti SC", sans-serif; }
    .rh-no { font-size: 14px; color: #333; margin-bottom: 10px; }
    .rh-rule { display: flex; flex-direction: column; gap: 2px; }
    .rh-rule .thick { display: block; height: 3px; background: #c41e1e; }
    .rh-rule .thin { display: block; height: 1px; background: #c41e1e; }
    .doc-meta { display: flex; justify-content: space-between; font-size: 13.5px; margin-bottom: 14px; }
    .doc-sec { margin-bottom: 14px; }
    .doc-sec h2 { font-size: 15.5px; font-family: "SimHei", "Heiti SC", sans-serif; margin: 12px 0 6px; color: #111; }
    .doc-sec p { font-size: 14px; line-height: 1.75; margin: 0 0 6px; }
    .indent { text-indent: 2em; }
    .bold-p { font-weight: 700; margin-top: 6px; }
    .doc-tb { width: 100%; border-collapse: collapse; font-size: 12.5px; margin: 6px 0; font-family: "SimSun", serif; }
    .doc-tb th, .doc-tb td { border: 1px solid #555; padding: 5px 7px; text-align: left; }
    .doc-tb th { background: #eef3f7; font-weight: 700; }
    .doc-tb tr.chosen td, .doc-tb tr.custom td { background: #f6fbff; font-weight: 700; }
    .doc-sign { margin-top: 26px; }
    .sign-row { display: flex; justify-content: space-between; font-size: 14px; margin-bottom: 24px; }
    .sign-row u { text-decoration: none; border-bottom: 1px solid #444; padding: 0 8px; }
    .stamp-block { position: relative; display: flex; justify-content: flex-end; align-items: center; min-height: 86px; }
    .org-date { text-align: center; font-size: 14px; line-height: 1.8; margin-right: 12px; }
    .red-seal { position: absolute; right: 20px; top: -14px; width: 108px; height: 108px; opacity: 0.78; }
    .page-no { text-align: center; font-size: 11px; color: #777; margin-top: 22px; }
    @media print { body { padding: 0; } }
  </style></head><body>${html}</body></html>`);
  win.document.close();
  setTimeout(() => win.print(), 250);
}
</script>

<style scoped>
.odp {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  border: 1px solid var(--line);
  border-radius: 4px;
  overflow: hidden;
  background: #0d1c27;
}
.odp-bar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  background: linear-gradient(90deg, rgba(8, 34, 49, 0.94), rgba(5, 22, 34, 0.94));
  border-bottom: 1px solid var(--line);
}
.odp-file {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.doc-ico {
  width: 22px;
  height: 22px;
  border-radius: 3px;
  background: #1b66c9;
  color: #fff;
  font-weight: 800;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.odp-fn {
  font-size: 12.5px;
  color: #eaf6f9;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.odp-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.odp-zoom button {
  padding: 2px 8px;
  font-size: 11px;
}

.odp-canvas {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 20px 18px 28px;
  background:
    radial-gradient(circle at 50% 0%, rgba(23, 195, 207, 0.08), transparent 60%),
    #10202c;
  display: flex;
  justify-content: center;
  align-items: flex-start;
}
.odp-scale-wrap {
  width: 794px;
  flex-shrink: 0;
  transition: transform 0.16s ease;
}

/* 1:1 仿真 A4 纸张样式 */
.a4-paper {
  width: 794px;
  min-height: 1123px;
  background: #ffffff;
  color: #1c1c1c;
  padding: 54px 64px 44px;
  border-radius: 2px;
  box-shadow: 0 16px 46px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.18);
  font-family: "FangSong", "STFangsong", "Songti SC", "Noto Serif CJK SC", "SimSun", serif;
  position: relative;
  display: flex;
  flex-direction: column;
}

.red-header {
  text-align: center;
  margin-bottom: 18px;
}
.rh-title {
  font-family: "SimHei", "Heiti SC", "Noto Sans CJK SC", sans-serif;
  font-size: 31px;
  font-weight: 800;
  letter-spacing: 0.16em;
  color: #c41e1e;
  margin: 0 0 10px;
}
.rh-no {
  font-size: 15px;
  color: #2f2f2f;
  letter-spacing: 0.06em;
  margin-bottom: 12px;
}
.rh-rule {
  display: flex;
  flex-direction: column;
  gap: 2.5px;
}
.rh-rule .thick {
  display: block;
  height: 3px;
  background: #c41e1e;
}
.rh-rule .thin {
  display: block;
  height: 1px;
  background: #c41e1e;
}

.doc-meta {
  display: flex;
  justify-content: space-between;
  font-size: 13.5px;
  color: #333;
  margin-bottom: 14px;
  padding-bottom: 6px;
}
.doc-meta span {
  font-weight: 700;
  color: #111;
}

.doc-sec {
  margin-bottom: 14px;
}
.doc-sec h2 {
  font-family: "SimHei", "Heiti SC", "Noto Sans CJK SC", sans-serif;
  font-size: 15.5px;
  font-weight: 700;
  color: #111;
  margin: 0 0 7px;
  letter-spacing: 0.04em;
}
.doc-sec p {
  font-size: 14px;
  line-height: 1.78;
  margin: 0 0 5px;
  color: #1f1f1f;
}
.indent {
  text-indent: 2em;
}
.bold-p {
  font-weight: 700;
  margin-top: 7px;
}

.doc-tb {
  width: 100%;
  border-collapse: collapse;
  font-family: "SimSun", "Songti SC", "Noto Serif CJK SC", serif;
  font-size: 12.5px;
  margin: 6px 0;
}
.doc-tb th,
.doc-tb td {
  border: 1px solid #5a5a5a;
  padding: 5.5px 7px;
  text-align: left;
  color: #1f1f1f;
  line-height: 1.45;
}
.doc-tb th {
  background: #eff4f8;
  font-weight: 700;
  color: #111;
  white-space: nowrap;
}
.doc-tb tr.chosen td {
  background: #f2f9ff;
  font-weight: 700;
  color: #0b4c73;
}
.doc-tb tr.custom td {
  background: #fff9f0;
  font-weight: 600;
}

.doc-sign {
  margin-top: auto;
  padding-top: 22px;
}
.sign-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 14px;
  color: #222;
  margin-bottom: 24px;
}
.sign-row u {
  text-decoration: none;
  border-bottom: 1px solid #444;
  padding: 0 8px 1px;
  font-weight: 600;
}

.stamp-block {
  position: relative;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  min-height: 88px;
}
.org-date {
  text-align: center;
  font-size: 14.5px;
  line-height: 1.85;
  color: #1f1f1f;
  margin-right: 14px;
  z-index: 2;
}
.red-seal {
  position: absolute;
  right: 22px;
  top: -12px;
  width: 112px;
  height: 112px;
  opacity: 0.72;
  pointer-events: none;
  transform: rotate(-8deg);
}

.page-no {
  text-align: center;
  font-size: 11.5px;
  color: #777;
  margin-top: 20px;
  padding-top: 8px;
  border-top: 1px solid #e6e6e6;
}
</style>
