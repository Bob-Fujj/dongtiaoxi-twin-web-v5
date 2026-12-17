/**
 * 域 4 适配器：独立历史典型事件归档库（仅在「历史复盘」模式按需加载，不混入默认实时/预报流）
 */
import type { HistoricalArchiveIndex, HistoricalEventDetail } from "../schemas/v4";
import { fetchV4WithFallback } from "./client";

let archiveIndexCache: Promise<HistoricalArchiveIndex> | null = null;
const eventDetailCache = new Map<string, Promise<HistoricalEventDetail>>();

export async function loadHistoricalCatalog(force = false): Promise<HistoricalArchiveIndex> {
  if (!archiveIndexCache || force) {
    archiveIndexCache = fetchV4WithFallback<HistoricalArchiveIndex>(
      "api/v4/historical",
      "historical/index.json",
    ).then(({ data }) => data);
  }
  return archiveIndexCache;
}

export async function loadHistoricalEventDetail(eventId: string): Promise<HistoricalEventDetail> {
  if (!eventDetailCache.has(eventId)) {
    eventDetailCache.set(
      eventId,
      fetchV4WithFallback<HistoricalEventDetail>(
        `api/v4/historical/${encodeURIComponent(eventId)}`,
        `historical/${eventId}.json`,
      ).then(({ data }) => data),
    );
  }
  return eventDetailCache.get(eventId)!;
}
