/**
 * V4 双模数据通信客户端（Backend API 优先 + 同构静态快照无缝自动降级）
 *
 * - 在线态：请求 `/api/v4/*`（由 Vite 代理或 Nginx 转发至 Python FastAPI 后端 8183）
 * - 离线/纯静态演示态：当后端未启动或连接超时，自动回退读取 `public/data/v4/*.json`，
 *   保证任何环境下前端页面零报错运行。
 */

export type V4TransportMode = "unknown" | "backend-api" | "static-fallback";

let currentTransportMode: V4TransportMode = "unknown";
let lastBackendFailAt = 0;
const BACKEND_RETRY_COOLDOWN_MS = 15_000;

export function getV4TransportMode(): V4TransportMode {
  return currentTransportMode;
}

export function resetV4TransportProbe(): void {
  currentTransportMode = "unknown";
  lastBackendFailAt = 0;
}

function basePrefix(): string {
  return import.meta.env.BASE_URL || "/";
}

export async function fetchStaticV4Json<T>(staticRelPath: string): Promise<T> {
  const clean = staticRelPath.replace(/^\/+/, "");
  const url = `${basePrefix()}data/v4/${clean}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`静态数据包读取失败: data/v4/${clean} (HTTP ${res.status})`);
  }
  return res.json() as Promise<T>;
}

export async function fetchV4WithFallback<T>(
  apiPath: string,
  staticRelPath: string,
  options?: { forceApi?: boolean; timeoutMs?: number },
): Promise<{ data: T; mode: "backend-api" | "static-fallback" }> {
  const now = Date.now();
  const shouldTryApi =
    options?.forceApi ||
    currentTransportMode !== "static-fallback" ||
    now - lastBackendFailAt > BACKEND_RETRY_COOLDOWN_MS;

  if (shouldTryApi) {
    try {
      const cleanApi = apiPath.replace(/^\/+/, "");
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), options?.timeoutMs ?? 2500);
      try {
        const res = await fetch(`${basePrefix()}${cleanApi}`, {
          signal: ctrl.signal,
          headers: { Accept: "application/json" },
        });
        const ctype = res.headers.get("content-type") || "";
        if (res.ok && ctype.includes("application/json")) {
          const data = (await res.json()) as T;
          currentTransportMode = "backend-api";
          return { data, mode: "backend-api" };
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      /* 后端未启动或网络超时，静默切换至同构静态数据包 */
    }
    lastBackendFailAt = Date.now();
    currentTransportMode = "static-fallback";
  }

  const data = await fetchStaticV4Json<T>(staticRelPath);
  return { data, mode: "static-fallback" };
}

export async function postV4Api<T>(apiPath: string, body: unknown, timeoutMs = 60_000): Promise<T> {
  const cleanApi = apiPath.replace(/^\/+/, "");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${basePrefix()}${cleanApi}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`API 请求失败 ${cleanApi}: HTTP ${res.status} ${text.slice(0, 120)}`);
    }
    currentTransportMode = "backend-api";
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}
