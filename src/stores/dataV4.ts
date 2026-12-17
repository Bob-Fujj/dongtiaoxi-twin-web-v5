/**
 * V4 统一数据底座 Pinia Store（供待办 #3~#8 驾驶舱与智能体工作台直接消费）
 *
 * 默认初始化加载：
 * - 域 1：站点权威注册表（StationRegistry）
 * - 域 2：最新实时水雨工情监测流（RealtimeFeedSnapshot）
 * - 域 3：未来气象预报目录 + 默认启动实时预报（FC-NORMAL-24H，彻底告别默认加载历史白海豚）
 * - 域 4（历史复盘）：按需懒加载，不混入首屏实时态势
 */
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type {
  CustomForecastInput,
  ForecastCatalog,
  ForecastFeedPackage,
  HistoricalArchiveIndex,
  HistoricalEventDetail,
  RainGridMeta,
  RealtimeFeedSnapshot,
  StationMasterRecord,
  StationRegistry,
} from "../schemas/v4";
import {
  createCustomForecastFeed,
  getV4TransportMode,
  loadForecastCatalog,
  loadForecastPackage,
  loadHistoricalCatalog,
  loadHistoricalEventDetail,
  loadRainGridMeta,
  loadRealtimeFeed,
  loadStationRegistry,
  triggerManualRealtimeRefresh,
  type V4TransportMode,
} from "../adapters";

export const useDataV4 = defineStore("dataV4", () => {
  const ready = ref(false);
  const loading = ref(false);
  const transportMode = ref<V4TransportMode>("unknown");
  const error = ref<string | null>(null);

  const registry = ref<StationRegistry | null>(null);
  const rainGridMeta = ref<RainGridMeta | null>(null);
  const realtime = ref<RealtimeFeedSnapshot | null>(null);

  const forecastCatalog = ref<ForecastCatalog | null>(null);
  const activeForecastId = ref<string>("FC-NORMAL-24H");
  const activeForecast = ref<ForecastFeedPackage | null>(null);

  const historicalCatalog = ref<HistoricalArchiveIndex | null>(null);
  const activeHistoricalEvent = ref<HistoricalEventDetail | null>(null);

  const stationMap = computed(() => {
    const map = new Map<string, StationMasterRecord>();
    for (const s of registry.value?.stations ?? []) {
      map.set(s.stationId, s);
    }
    return map;
  });

  /** 按任意编码（旧码/省厅码/模型键/中文站名）同步查询标准站点记录 */
  function resolveStation(codeOrName: string): StationMasterRecord | null {
    if (!registry.value) return null;
    const sid = registry.value.aliasLookup[String(codeOrName || "").trim()];
    return sid ? stationMap.value.get(sid) ?? null : null;
  }

  /** 启动初始化：加载站点主表 + 实时态势 + 默认未来24h常态预报 */
  async function bootV4Data(): Promise<void> {
    if (ready.value || loading.value) return;
    loading.value = true;
    error.value = null;
    try {
      const [reg, rtRes, fcCat] = await Promise.all([
        loadStationRegistry(),
        loadRealtimeFeed(),
        loadForecastCatalog(),
      ]);
      registry.value = reg;
      realtime.value = rtRes.snapshot;
      forecastCatalog.value = fcCat;
      transportMode.value = getV4TransportMode();

      const defaultFid = fcCat.defaultForecastId || "FC-NORMAL-24H";
      activeForecastId.value = defaultFid;
      activeForecast.value = await loadForecastPackage(defaultFid, { includeGrid: false });
      ready.value = true;
    } catch (err: any) {
      error.value = err?.message || String(err);
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function selectForecast(forecastId: string, includeGrid = false): Promise<ForecastFeedPackage> {
    const pkg = await loadForecastPackage(forecastId, { includeGrid });
    activeForecastId.value = pkg.forecastId;
    activeForecast.value = pkg;
    transportMode.value = getV4TransportMode();
    return pkg;
  }

  async function applyCustomForecast(input: CustomForecastInput, includeGrid = false): Promise<ForecastFeedPackage> {
    const pkg = await createCustomForecastFeed(input, includeGrid);
    activeForecastId.value = pkg.forecastId;
    activeForecast.value = pkg;
    return pkg;
  }

  /** 手动单次触发省厅实时数据刷新（仅用户显式点击时调用） */
  async function manualRefreshRealtime(): Promise<RealtimeFeedSnapshot> {
    const res = await triggerManualRealtimeRefresh();
    realtime.value = res.snapshot;
    transportMode.value = getV4TransportMode();
    return res.snapshot;
  }

  /** 按需懒加载历史典型洪水归档（仅在进入「历史复盘」时调用） */
  async function openHistoricalReview(eventId?: string): Promise<HistoricalArchiveIndex> {
    if (!historicalCatalog.value) {
      historicalCatalog.value = await loadHistoricalCatalog();
    }
    const targetId = eventId || historicalCatalog.value.items[0]?.eventId;
    if (targetId) {
      activeHistoricalEvent.value = await loadHistoricalEventDetail(targetId);
    }
    transportMode.value = getV4TransportMode();
    return historicalCatalog.value;
  }

  async function ensureRainGridMeta(): Promise<RainGridMeta> {
    if (!rainGridMeta.value) {
      rainGridMeta.value = await loadRainGridMeta();
    }
    return rainGridMeta.value;
  }

  return {
    ready,
    loading,
    transportMode,
    error,
    registry,
    rainGridMeta,
    realtime,
    forecastCatalog,
    activeForecastId,
    activeForecast,
    historicalCatalog,
    activeHistoricalEvent,
    stationMap,
    resolveStation,
    bootV4Data,
    selectForecast,
    applyCustomForecast,
    manualRefreshRealtime,
    openHistoricalReview,
    ensureRainGridMeta,
  };
});
