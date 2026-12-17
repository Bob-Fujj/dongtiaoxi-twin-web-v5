<template>
  <div class="mapm">
    <MapCanvas
      source="cockpit"
      :inund="false"
      :rain-cloud="true"
      :typhoon-overlay="hasTyphoon"
      :initial-view="hasTyphoon ? 'typhoon' : 'basin'"
    >
      <template #overlay>
        <div class="map-bottom"><PlaybackBar source="cockpit" /></div>
      </template>
    </MapCanvas>
  </div>
</template>
<script setup lang="ts">
import { computed, watch } from "vue";
import MapCanvas from "../components/MapCanvas.vue";
import PlaybackBar from "../components/PlaybackBar.vue";
import { useCockpit } from "../stores/cockpit";
import { useDataV4 } from "../stores/dataV4";
import { useMet } from "../stores/met";

const cockpit = useCockpit();
const dataV4 = useDataV4();
const met = useMet();

/** 自动检测台风接口数据：存在实时/预报台风路径时自动开启省域宏观视角与台风路径图层，无台风时聚焦流域 */
const activeTyphoonId = computed(() => {
  const fcItem = dataV4.forecastCatalog?.items.find((f) => f.forecastId === cockpit.forecastId);
  return fcItem?.overlays?.typhoonTrack?.typhoonId || cockpit.scenario.typhoonId || "";
});

const hasTyphoon = computed(() => Boolean(activeTyphoonId.value));

watch(
  activeTyphoonId,
  (tid) => {
    if (tid) met.typhoon = tid;
  },
  { immediate: true },
);
</script>
<style scoped>
.mapm { position: relative; height: 100%; min-height: 0; border: 1px solid var(--line); border-radius: 4px; overflow: hidden; }
.map-bottom { position: absolute; left: 10px; right: 10px; bottom: 34px; z-index: 10; }
</style>
