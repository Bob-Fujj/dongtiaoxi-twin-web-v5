<template>
  <transition name="fade">
    <div v-if="wf.dataDrawerOpen" class="dd-mask" @click.self="wf.openDataDrawer(false)">
      <div class="dd-modal panel">
        <div class="panel-h">
          <span class="bar"></span>
          <h3>数字底座与流域知识图谱</h3>
          <div class="seg dd-seg">
            <button :class="{ on: tab === 'catalog' }" @click="tab = 'catalog'">数据目录</button>
            <button :class="{ on: tab === 'graph' }" @click="tab = 'graph'">流域知识图谱</button>
          </div>
          <button class="btn ghost sm" @click="wf.openDataDrawer(false)">关闭 ✕</button>
        </div>
        <div class="dd-body">
          <CatalogModule v-if="tab === 'catalog'" />
          <GraphModule v-else />
        </div>
      </div>
    </div>
  </transition>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { useWorkflow } from "../stores/workflow";
import CatalogModule from "../modules/CatalogModule.vue";
import GraphModule from "../modules/GraphModule.vue";

const wf = useWorkflow();
const tab = ref<"catalog" | "graph">("catalog");
</script>

<style scoped>
.dd-mask {
  position: absolute; inset: 0; z-index: 95;
  background: rgba(2, 10, 18, 0.72); backdrop-filter: blur(5px);
  display: flex; align-items: center; justify-content: center; padding: 36px;
}
.dd-modal {
  width: 1520px; height: 880px; max-width: 100%; max-height: 100%;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.75);
}
.dd-seg { margin-left: auto; margin-right: 12px; }
.dd-body { flex: 1; min-height: 0; padding: 12px; overflow: hidden; }
.dd-body > :deep(*) { height: 100%; }
</style>
