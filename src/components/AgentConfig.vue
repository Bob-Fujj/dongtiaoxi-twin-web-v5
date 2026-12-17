<template>
  <div class="cfg-mask" @click.self="$emit('close')">
    <div class="cfg panel">
      <div class="panel-h">
        <span class="bar"></span><h3>大模型接入配置</h3><span class="lab">LLM API</span>
        <button class="btn ghost sm" style="margin-left:auto" @click="$emit('close')">✕</button>
      </div>
      <div class="panel-b cfg-b">
        <label>候选基座</label>
        <select v-model="agent.provider" @change="agent.saveCfg()">
          <option v-for="p in PROVIDERS" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <label>Base URL（可覆盖）</label>
        <input type="text" v-model="agent.cfg.baseUrl" :placeholder="basePlaceholder" />
        <label>API Key</label>
        <input type="password" v-model="agent.cfg.key" placeholder="sk-…（仅存本机 localStorage）" />
        <label>Model</label>
        <input type="text" v-model="agent.cfg.model" :placeholder="modelPlaceholder" />
        <div class="ct-row">
          <button class="btn sm primary" @click="agent.saveCfg(); app.toast('配置已保存到本机', 'ok')">保存</button>
          <button class="btn sm" :disabled="testing" @click="testApi">{{ testing ? "测试中…" : "连通测试" }}</button>
        </div>
        <div class="lab" style="line-height:1.7">支持在 <b style="color:var(--cyan)">web-v4/public/llm-config.json</b> 中配置默认参数（优先级更高），或直接在此填写并保存至本机；未配置 Key 时自动回退本地推演引擎。</div>
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, ref } from "vue";
import { useAgent, PROVIDERS } from "../stores/agent";
import { useApp } from "../stores/app";
import { postChatCompletions } from "../lib/llm";

defineEmits<{ (e: "close"): void }>();
const agent = useAgent();
const app = useApp();
const testing = ref(false);
const basePlaceholder = computed(() => PROVIDERS.find((p) => p.id === agent.provider)?.base || "本地引擎无需 URL");
const modelPlaceholder = computed(() => PROVIDERS.find((p) => p.id === agent.provider)?.model || "rule+twin");
async function testApi() {
  const pv = PROVIDERS.find((p) => p.id === agent.provider)!;
  if (agent.provider === "local") { app.toast("本地推演引擎始终可用", "ok"); return; }
  if (!agent.cfg.key) { app.toast("请先填写 API Key", "warn"); return; }
  testing.value = true;
  try {
    const base = (agent.cfg.baseUrl || pv.base).replace(/\/$/, "");
    const model = agent.cfg.model || pv.model;
    await postChatCompletions(
      { baseUrl: base, key: agent.cfg.key, model },
      { model, messages: [{ role: "user", content: "ping" }], max_tokens: 8 },
      20000,
    );
    app.toast(`${pv.name} 连通成功`, "ok");
  } catch (e: any) {
    app.toast(`${pv.name} 连通失败：${e?.message ?? "network"}（将自主回退本地）`, "err");
  }
  testing.value = false;
}
</script>
<style scoped>
.cfg-mask { position: absolute; inset: 0; z-index: 95; background: rgba(3, 15, 24, 0.7); backdrop-filter: blur(3px); display: grid; place-items: center; }
.cfg { width: 440px; }
.cfg-b { display: flex; flex-direction: column; gap: 6px; }
.cfg-b label { font-size: 11px; color: var(--mut2); letter-spacing: 0.08em; }
.ct-row { display: flex; gap: 8px; margin-top: 6px; }
</style>