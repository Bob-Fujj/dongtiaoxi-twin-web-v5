/**
 * 域 2 适配器：实时水雨工情监测流（仅按需读取/手动单次刷新，严禁自动高频爬取）
 */
import type { RealtimeFeedSnapshot } from "../schemas/v4";
import { fetchV4WithFallback, postV4Api } from "./client";

let cachedRealtime: RealtimeFeedSnapshot | null = null;

export async function loadRealtimeFeed(forceReload = false): Promise<{
  snapshot: RealtimeFeedSnapshot;
  mode: "backend-api" | "static-fallback";
}> {
  if (cachedRealtime && !forceReload) {
    return { snapshot: cachedRealtime, mode: "static-fallback" };
  }
  const { data, mode } = await fetchV4WithFallback<RealtimeFeedSnapshot>(
    "api/v4/realtime",
    "realtime_snapshot.json",
    { forceApi: forceReload },
  );
  cachedRealtime = data;
  return { snapshot: data, mode };
}

export interface ManualRefreshResponse {
  crawlSucceeded: boolean;
  buildSucceeded: boolean;
  crawlLog: string;
  observedAt: string;
  provider: string;
  snapshot: RealtimeFeedSnapshot;
}

/**
 * 仅在用户主动点击「刷新省厅实时数据」按钮时单次触发后端爬取与清洗。
 */
export async function triggerManualRealtimeRefresh(): Promise<ManualRefreshResponse> {
  const res = await postV4Api<ManualRefreshResponse>("api/v4/realtime/refresh", {}, 95_000);
  cachedRealtime = res.snapshot;
  return res;
}
