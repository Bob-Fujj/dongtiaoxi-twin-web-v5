import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";

const PROVIDER_BASES: Record<string, string> = {
  qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  hunyuan: "https://api.hunyuan.cloud.tencent.com/v1",
  gpt: "https://api.openai.com/v1",
  ds: "https://api.deepseek.com/v1",
};
const MAX_BODY_BYTES = 28 * 1024 * 1024;
const V4_BACKEND_TARGET = process.env.DTX_V4_API_TARGET || "http://127.0.0.1:8183";

function jsonReply(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function readRequestBody(req: IncomingMessage, res: ServerResponse): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;

    req.on("data", (chunk: Buffer | string) => {
      if (aborted) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        aborted = true;
        jsonReply(res, 413, { error: "Payload Too Large" });
        req.destroy();
        resolve(null);
        return;
      }
      chunks.push(buf);
    });

    req.on("error", (err: Error) => {
      if (!aborted && !res.headersSent) {
        aborted = true;
        jsonReply(res, 502, { error: err?.message || String(err) });
      }
      resolve(null);
    });

    req.on("end", () => {
      if (aborted) {
        resolve(null);
        return;
      }
      resolve(Buffer.concat(chunks));
    });
  });
}

function attachV4Middlewares(middlewares: { use: Function }, rootDir: string) {
  middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const rawUrl = req.url ?? "";
    const reqPath = rawUrl.split("?")[0];

    // 1. 转发 /api/v4/* 至轻量 Python 后端（8183）；若后端未启动则静默返回 503 JSON 触发前端静态降级
    if (reqPath.startsWith("/api/v4/")) {
      if (req.method === "OPTIONS") {
        res.statusCode = 204;
        res.end();
        return;
      }
      const method = req.method || "GET";
      let bodyBuf: Buffer | undefined;
      if (method !== "GET" && method !== "HEAD") {
        const read = await readRequestBody(req, res);
        if (read === null) return;
        bodyBuf = read;
      }
      try {
        const upstreamUrl = `${V4_BACKEND_TARGET.replace(/\/$/, "")}${rawUrl}`;
        const upstream = await fetch(upstreamUrl, {
          method,
          headers: { "Content-Type": "application/json", Accept: "*/*" },
          body: bodyBuf && bodyBuf.length > 0 ? new Uint8Array(bodyBuf) : undefined,
          signal: AbortSignal.timeout(150_000),
        });
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.statusCode = upstream.status;
        res.setHeader(
          "Content-Type",
          upstream.headers.get("content-type") || "application/json; charset=utf-8",
        );
        res.end(buf);
      } catch {
        if (!res.headersSent) {
          jsonReply(res, 503, {
            status: "offline",
            fallback: "static-data-v4",
            detail: "V4 Python 后端未启动，前端已自动切换至 public/data/v4 静态数据源",
          });
        }
      }
      return;
    }

    // 2. 兼容 /api/llm/chat/completions 大模型代理
    if (reqPath !== "/api/llm/chat/completions") {
      next();
      return;
    }
    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.method !== "POST") {
      jsonReply(res, 405, { error: "Method Not Allowed" });
      return;
    }

    let fileCfg: { provider?: string; baseUrl?: string; key?: string } = {};
    try {
      const cfgPath = path.resolve(rootDir, "public/llm-config.json");
      fileCfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    } catch {
      /* 无配置文件时仅依赖请求头 */
    }

    const hdrBase = typeof req.headers["x-llm-base-url"] === "string" ? req.headers["x-llm-base-url"].trim() : "";
    const rawBase =
      hdrBase ||
      String(fileCfg.baseUrl ?? "").trim() ||
      PROVIDER_BASES[String(fileCfg.provider ?? "")] ||
      "";
    let parsedBase: URL;
    try {
      parsedBase = new URL(rawBase);
      const okProto =
        parsedBase.protocol === "https:" ||
        (parsedBase.protocol === "http:" &&
          (parsedBase.hostname === "localhost" || parsedBase.hostname === "127.0.0.1"));
      if (!okProto) throw new Error("Unsupported protocol");
    } catch {
      jsonReply(res, 400, { error: "Invalid baseUrl" });
      return;
    }

    const hdrAuth = typeof req.headers["authorization"] === "string" ? req.headers["authorization"].trim() : "";
    const hdrToken = hdrAuth.startsWith("Bearer ") ? hdrAuth.slice(7).trim() : "";
    const fileKey = String(fileCfg.key ?? "").trim();
    const authHeader = hdrToken ? `Bearer ${hdrToken}` : fileKey ? `Bearer ${fileKey}` : "";
    if (!authHeader) {
      jsonReply(res, 400, { error: "Missing API Key" });
      return;
    }

    const body = await readRequestBody(req, res);
    if (body === null) return;

    try {
      const target = `${parsedBase.toString().replace(/\/$/, "")}/chat/completions`;
      const upstream = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: authHeader },
        body: new Uint8Array(body),
        signal: AbortSignal.timeout(50_000),
      });
      const text = await upstream.text();
      res.statusCode = upstream.status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(text);
    } catch (err: any) {
      if (!res.headersSent) {
        jsonReply(res, 502, { error: err?.message || String(err) });
      }
    }
  });
}

function dtxV4GatewayPlugin(): Plugin {
  return {
    name: "dtx-v4-gateway",
    configureServer(server) {
      attachV4Middlewares(server.middlewares, server.config.root);
    },
    configurePreviewServer(server) {
      attachV4Middlewares(server.middlewares, server.config.root);
    },
  };
}

export default defineConfig({
  plugins: [vue(), dtxV4GatewayPlugin()],
  cacheDir: ".vite-cache",
  optimizeDeps: { include: ["maplibre-gl", "echarts", "three", "docx", "pinia", "vue-router"] },
  server: { port: 5183, host: true, fs: { allow: [".", "../web-v3/node_modules"] } },
  preview: { port: 5183, host: true },
  build: { chunkSizeWarningLimit: 2600 },
});
