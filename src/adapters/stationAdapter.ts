/**
 * 域 1 适配器：静态数字底座与权威站点注册表（多源站码归一化 + 统一 Z-Q 换算）
 */
import type {
  RainGridMeta,
  RainStationRecord,
  StationMasterRecord,
  StationRegistry,
} from "../schemas/v4";
import { fetchV4WithFallback } from "./client";

let registryPromise: Promise<StationRegistry> | null = null;
let rainGridPromise: Promise<RainGridMeta> | null = null;
let rainStationsPromise: Promise<RainStationRecord[]> | null = null;
let stationByIdMap: Map<string, StationMasterRecord> | null = null;

export async function loadStationRegistry(force = false): Promise<StationRegistry> {
  if (!registryPromise || force) {
    registryPromise = fetchV4WithFallback<StationRegistry>(
      "api/v4/basin/registry",
      "station_registry.json",
    ).then(({ data }) => {
      stationByIdMap = new Map(data.stations.map((s) => [s.stationId, s]));
      return data;
    });
  }
  return registryPromise;
}

export async function loadRainGridMeta(force = false): Promise<RainGridMeta> {
  if (!rainGridPromise || force) {
    rainGridPromise = fetchV4WithFallback<RainGridMeta>(
      "api/v4/basin/rain-grid",
      "rain_grid_meta.json",
    ).then(({ data }) => data);
  }
  return rainGridPromise;
}

export async function loadRainStations(force = false): Promise<RainStationRecord[]> {
  if (!rainStationsPromise || force) {
    rainStationsPromise = fetchV4WithFallback<{ schemaVersion: string; items: RainStationRecord[] }>(
      "api/v4/basin/rain-stations",
      "rain_stations.json",
    ).then(({ data }) => data.items);
  }
  return rainStationsPromise;
}

/**
 * 将任意历史站码 / 省厅站码 / 机理或AI模型键名 / 中文站名统一归一化为标准 stationId。
 * 例如："QS_RSV" | "qingshan" | "63000600" | "青山水库" -> "QS"
 *      "30400169" | "63302300" | "DQ_SLU" | "德清大闸" -> "DQ"
 */
export async function resolveStationId(codeOrName: string): Promise<string | null> {
  const reg = await loadStationRegistry();
  const key = String(codeOrName || "").trim();
  return reg.aliasLookup[key] ?? null;
}

export async function getStationByCodeOrName(codeOrName: string): Promise<StationMasterRecord | null> {
  const sid = await resolveStationId(codeOrName);
  if (!sid || !stationByIdMap) return null;
  return stationByIdMap.get(sid) ?? null;
}

/** 根据站点注册表中的统一 Z-Q 参数将流量 (m³/s) 换算为水位 (m) */
export function convertFlowToLevel(station: StationMasterRecord, flowM3s: number): number | null {
  const zq = station.zqCurve;
  if (!zq) return null;
  const q = Math.max(0, flowM3s);
  const baseQ = zq.baseflowM3s ?? 3.5;
  if (q <= baseQ) {
    return Math.round((zq.z0 * Math.max(0.75, q / Math.max(1, baseQ))) * 1000) / 1000;
  }
  const z = zq.z0 + zq.a * Math.pow(q - baseQ, zq.b);
  return Math.round((z + 0) * 1000) / 1000;
}

/** 根据站点注册表中的统一 Z-Q 参数将水位 (m) 反算为流量 (m³/s) */
export function convertLevelToFlow(station: StationMasterRecord, levelM: number): number | null {
  const zq = station.zqCurve;
  if (!zq) return null;
  const baseQ = zq.baseflowM3s ?? 3.5;
  if (levelM <= zq.z0) {
    const ratio = Math.max(0.25, Math.min(1.0, levelM / Math.max(0.5, zq.z0)));
    return Math.round(baseQ * ratio * 100) / 100;
  }
  const q = baseQ + Math.pow((levelM - zq.z0) / zq.a, 1 / zq.b);
  return Math.round(Math.max(baseQ, q) * 100) / 100;
}
