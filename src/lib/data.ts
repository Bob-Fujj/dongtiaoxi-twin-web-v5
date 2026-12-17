import { loadRainStations, loadRealtimeFeed, loadStationRegistry } from "../adapters";

const cache = new Map<string, Promise<any>>();

export function load<T = any>(name: string): Promise<T> {
  if (!cache.has(name)) {
    cache.set(
      name,
      fetch(`${import.meta.env.BASE_URL}data/${name}`).then((r) => {
        if (!r.ok) throw new Error(`data/${name} ${r.status}`);
        return r.json();
      }),
    );
  }
  return cache.get(name)!;
}

/**
 * 将 V4 统一实时监测流（RealtimeFeedSnapshot）桥接为旧版组件兼容结构，
 * 确保在待办 #3 页面重构前，现有地图测站浮窗、智能体摘要与雨情面板也直接消费最新 V4 适配层数据，
 * 彻底杜绝绕过 DataAdapter 直读旧 `realtime.json / water_now.json / rain_now.json`。
 */
async function loadLegacyBridgedRealtime(): Promise<{
  tm: string;
  stations: Record<string, any>;
  rain: Record<string, number>;
}> {
  if (!cache.has("__v4_bridged_realtime__")) {
    cache.set(
      "__v4_bridged_realtime__",
      Promise.all([loadStationRegistry(), loadRealtimeFeed(), loadRainStations()]).then(
        ([reg, { snapshot }, rainSts]) => {
          const stations: Record<string, any> = {};
          for (const st of reg.stations) {
            const sid = st.stationId;
            const rsv = snapshot.reservoirs[sid];
            const sec = snapshot.sections[sid];
            const gt = snapshot.gates[sid];
            const sw = rsv?.waterLevelM ?? sec?.waterLevelM ?? gt?.waterLevelM ?? null;
            const q = sec?.flowM3s ?? rsv?.outflowM3s ?? gt?.dischargeM3s ?? null;
            const kr = rsv?.storageWm3 != null ? Math.round((rsv.storageWm3 / 100) * 100) / 100 : null;
            const entry = {
              stationId: sid,
              name: st.name,
              zl: st.category === "reservoir" ? "RR" : st.category === "section" ? "ZQ" : "ZZ",
              platform_code: st.aliases.platformCode ?? sid,
              sw,
              q,
              kr,
              xxsw: st.thresholds.floodLimit ?? null,
              jjsw: st.thresholds.warn ?? null,
              bzsw: st.thresholds.guar ?? null,
              sbsj: rsv?.reportedAt ?? sec?.reportedAt ?? gt?.reportedAt ?? snapshot.observedAt,
              levelSource: rsv?.levelSource ?? sec?.levelSource ?? gt?.levelSource ?? "routine-default",
              flowSource: sec?.flowSource ?? rsv?.outflowSource ?? gt?.gateSource ?? "routine-default",
            };
            // 同时注册标准 stationId 与旧 stations.json code / 省厅站码，确保旧组件零改动命中最新实测
            stations[sid] = entry;
            if (st.aliases.legacyCode) stations[st.aliases.legacyCode] = entry;
            if (st.aliases.hydroLegacyCode) stations[st.aliases.hydroLegacyCode] = entry;
            if (st.aliases.platformCode) stations[st.aliases.platformCode] = entry;
          }

          const rain: Record<string, number> = {};
          for (const rs of rainSts) {
            const mm = snapshot.rainfall.stationValues[rs.stationId] ?? 0;
            rain[rs.platformCode] = mm;
            rain[rs.stationId] = mm;
          }
          return { tm: snapshot.observedAt, stations, rain };
        },
      ),
    );
  }
  return cache.get("__v4_bridged_realtime__")!;
}

async function loadLegacyBridgedRainNow(): Promise<Record<string, number>> {
  const rt = await loadLegacyBridgedRealtime();
  return rt.rain;
}

async function loadLegacyBridgedWaterNow(): Promise<
  Record<string, { tm: string; level: number; flow: number; storage: number }>
> {
  const [{ snapshot }, reg] = await Promise.all([loadRealtimeFeed(), loadStationRegistry()]);
  const out: Record<string, { tm: string; level: number; flow: number; storage: number }> = {};
  for (const st of reg.stations) {
    const sid = st.stationId;
    const rsv = snapshot.reservoirs[sid];
    const sec = snapshot.sections[sid];
    const gt = snapshot.gates[sid];
    const rec = {
      tm: rsv?.reportedAt ?? sec?.reportedAt ?? gt?.reportedAt ?? snapshot.observedAt,
      level: rsv?.waterLevelM ?? sec?.waterLevelM ?? gt?.waterLevelM ?? 0,
      flow: sec?.flowM3s ?? rsv?.outflowM3s ?? gt?.dischargeM3s ?? 0,
      storage: rsv?.storageWm3 ?? 0,
    };
    out[sid] = rec;
    if (st.aliases.waterNowKey) out[st.aliases.waterNowKey] = rec;
  }
  return out;
}

export const D = {
  basin: () => load("basin.geojson"),
  eastChina: () => load("east_china.geojson"),
  counties: () => load("counties.geojson"),
  surface: () => load("rivers_surface.geojson"),
  lines: () => load("rivers_lines.geojson"),
  named: () => load("named_deqing.geojson"),
  reservoirs: () => load("reservoirs.geojson"),
  mainstem: () =>
    load<{
      main: [number, number][];
      south: [number, number][];
      north: [number, number][];
      middle: [number, number][];
      middle_kind: string;
    }>("mainstem.json"),
  flowLines: () => load<{ c: [number, number][]; n: string; f: string; t: boolean; L: number }[]>("flow_lines.json"),
  rasters: () => load<{ bounds: [number, number, number, number]; hillshade: string; terrain: string }>("rasters.json"),
  demGrid: () =>
    load<{ bounds: [number, number, number, number]; cols: number; rows: number; data: (number | null)[] }>(
      "dem_grid.json",
    ),
  inundation: () => load("inundation.geojson"),
  detention: () => load("detention.geojson"),
  stations: () => load<{ features: { properties: import("./types").StationProps }[] }>("stations.json"),
  rainHistory: () => load<Record<string, [string, number][]>>("rain_history.json"),
  rainNow: () => loadLegacyBridgedRainNow(),
  waterNow: () => loadLegacyBridgedWaterNow(),
  realtime: () => loadLegacyBridgedRealtime(),
  meta: () => load<any>("meta.json"),
};

export async function bootData(): Promise<void> {
  await Promise.all([
    D.basin(),
    D.eastChina(),
    D.counties(),
    D.lines(),
    D.reservoirs(),
    D.mainstem(),
    D.rasters(),
    D.inundation(),
    D.detention(),
    D.stations(),
    D.rainNow(),
    D.waterNow(),
    D.meta(),
    D.realtime(),
  ]);
}

let warmed = false;
export function prewarmData(): void {
  if (warmed) return;
  warmed = true;
  const run = () => {
    void D.demGrid().catch(() => {});
    void D.surface().catch(() => {});
    void D.named().catch(() => {});
    void D.rainHistory().catch(() => {});
  };
  const ric = (window as any).requestIdleCallback as
    | ((cb: () => void, opts?: { timeout: number }) => void)
    | undefined;
  if (ric) ric(run, { timeout: 1500 });
  else setTimeout(run, 800);
}
