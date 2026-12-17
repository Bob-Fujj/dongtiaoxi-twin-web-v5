#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""东苕溪流域数字孪生平台 V4 · 轻量后端服务入口（端口 8183）。

双引擎自适应设计：
1. 若运行环境已安装 FastAPI + Uvicorn（推荐生产/Conda环境），自动暴露标准 FastAPI `app`（带 `/docs` OpenAPI 文档）；
2. 若在仅含系统标准库的 Python3 环境直接运行 `python3 -m server.app`，自动无缝降级为内置多线程 HTTP 服务，
   对外提供 100% 相同路径与 JSON 结构的 `/api/v4/*` 接口，确保开发联调零依赖阻塞。
"""
from __future__ import annotations

import json
import os
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from .core import V4DataService
from .services.native_depth import native_response
from .services.mesh_rasterizer import read_inundation_asset
from .services.model_proxy import (
    build_upstream_bundle,
    fetch_upstream_file,
    get_precomputed_bundle,
    list_precomputed_index,
    lookup_server_run_cache,
    probe_upstream_models,
    query_or_start_inundation_job,
    query_upstream_progress,
    query_upstream_result,
    store_server_run_cache,
    submit_upstream_job,
)

service = V4DataService()

# ---------------------------------------------------------------------------
# Engine A: FastAPI 应用定义（当环境具备 fastapi 时自动启用）
# ---------------------------------------------------------------------------
try:
    from fastapi import Body, FastAPI, HTTPException, Query, Response
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import JSONResponse

    HAS_FASTAPI = True
    app = FastAPI(
        title="东苕溪流域大模型 V5 数据适配与模型中间层 API",
        version="5.0.0",
        description="统一承接五大标准数据域：静态底座、实时监测、未来气象预报、历史典型事件归档、真实模型任务代理与缓存。",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/v4/health")
    def api_health() -> dict[str, Any]:
        return service.get_health(runtime_engine="fastapi")

    @app.get("/api/v4/basin/registry")
    def api_station_registry() -> dict[str, Any]:
        return service.get_station_registry()

    @app.get("/api/v4/basin/resolve/{code_or_name}")
    def api_resolve_station(code_or_name: str) -> dict[str, Any]:
        st = service.resolve_station(code_or_name)
        if not st:
            raise HTTPException(status_code=404, detail=f"未找到匹配站点: {code_or_name}")
        return st

    @app.get("/api/v4/basin/rain-grid")
    def api_rain_grid() -> dict[str, Any]:
        return service.get_rain_grid_meta()

    @app.get("/api/v4/basin/rain-stations")
    def api_rain_stations() -> dict[str, Any]:
        return service.get_rain_stations()

    @app.get("/api/v4/realtime")
    def api_realtime() -> dict[str, Any]:
        return service.get_realtime()

    @app.post("/api/v4/realtime/refresh")
    def api_realtime_refresh() -> dict[str, Any]:
        return service.refresh_realtime_once()

    @app.get("/api/v4/forecasts")
    def api_list_forecasts() -> dict[str, Any]:
        return service.list_forecasts()

    @app.post("/api/v4/forecasts/custom")
    def api_custom_forecast(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
        return service.build_custom_forecast(payload)

    @app.get("/api/v4/forecasts/{forecast_id}")
    def api_get_forecast(
        forecast_id: str,
        include_grid: bool = Query(True, description="是否包含 H×5508 格点降雨矩阵"),
    ) -> dict[str, Any]:
        try:
            return service.get_forecast(forecast_id, include_grid=include_grid)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/api/v4/historical")
    def api_list_historical() -> dict[str, Any]:
        return service.list_historical()

    @app.get("/api/v4/historical/{event_id}")
    def api_get_historical(event_id: str) -> dict[str, Any]:
        try:
            return service.get_historical_event(event_id)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    # --- 域 5：真实模型契约、探活、预存读取、任务代理与服务端缓存 ---
    @app.get("/api/v4/model/contracts")
    def api_model_contracts() -> dict[str, Any]:
        return service.get_model_contract_summary()

    @app.get("/api/v4/model/probe")
    def api_model_probe() -> dict[str, Any]:
        return probe_upstream_models()

    @app.get("/api/v4/model/precomputed")
    def api_list_precomputed() -> dict[str, Any]:
        return list_precomputed_index()

    @app.get("/api/v4/model/precomputed/{scenario_id}/{engine}")
    def api_get_precomputed(scenario_id: str, engine: str) -> dict[str, Any]:
        try:
            return get_precomputed_bundle(scenario_id, engine)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/v4/model/cache/{signature}")
    def api_lookup_cache(signature: str) -> dict[str, Any]:
        try:
            return lookup_server_run_cache(signature)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/v4/model/cache/{signature}")
    def api_store_cache(signature: str, payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
        try:
            return store_server_run_cache(signature, payload)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/v4/model/upstream/{kind}/run")
    def api_upstream_run(kind: str, payload: dict[str, Any] = Body(...)) -> JSONResponse:
        if kind not in ("mechanistic", "ai"):
            raise HTTPException(status_code=404, detail=f"未知模型类型: {kind}")
        status, body = submit_upstream_job(kind, payload)
        return JSONResponse(status_code=status, content=body)

    @app.get("/api/v4/model/upstream/{kind}/progress/{task_id}")
    def api_upstream_progress(kind: str, task_id: str) -> JSONResponse:
        if kind not in ("mechanistic", "ai"):
            raise HTTPException(status_code=404, detail=f"未知模型类型: {kind}")
        try:
            status, body = query_upstream_progress(kind, task_id)
            return JSONResponse(status_code=status, content=body)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/v4/model/upstream/{kind}/result/{task_id}")
    def api_upstream_result(kind: str, task_id: str) -> JSONResponse:
        if kind not in ("mechanistic", "ai"):
            raise HTTPException(status_code=404, detail=f"未知模型类型: {kind}")
        try:
            status, body = query_upstream_result(kind, task_id)
            return JSONResponse(status_code=status, content=body)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/v4/model/upstream/{kind}/bundle/{task_id}")
    def api_upstream_bundle(kind: str, task_id: str) -> dict[str, Any]:
        if kind not in ("mechanistic", "ai"):
            raise HTTPException(status_code=404, detail=f"未知模型类型: {kind}")
        try:
            return build_upstream_bundle(kind, task_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.get("/api/v4/model/depth/{task_id}/{part}")
    def api_native_depth(task_id: str, part: str) -> Response:
        status, payload, headers = native_response(task_id, part)
        return Response(content=payload, status_code=status, headers=headers,
                        media_type="application/octet-stream")

    @app.get("/api/v4/model/inundation/job/{kind}/{task_id}")
    def api_inundation_job(kind: str, task_id: str) -> dict[str, Any]:
        try:
            return query_or_start_inundation_job(kind, task_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/v4/model/inundation/{task_id}/{filename}")
    def api_inundation_asset(task_id: str, filename: str) -> Response:
        try:
            raw, ctype = read_inundation_asset(task_id, filename)
            headers = {"Cache-Control": "public, max-age=86400"}
            return Response(content=raw, status_code=200, media_type=ctype, headers=headers)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/v4/model/upstream/{kind}/files/{task_id}/{file_key}")
    def api_upstream_file(
        kind: str,
        task_id: str,
        file_key: str,
        allow_heavy: bool = Query(False),
    ) -> Response:
        if kind not in ("mechanistic", "ai"):
            raise HTTPException(status_code=404, detail=f"未知模型类型: {kind}")
        try:
            status, hdrs, raw = fetch_upstream_file(kind, task_id, file_key, allow_heavy=allow_heavy)
            media_type = hdrs.get("content-type", "application/octet-stream")
            return Response(content=raw, status_code=status, media_type=media_type)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

except ImportError:
    HAS_FASTAPI = False
    app = None  # type: ignore[assignment]


# ---------------------------------------------------------------------------
# Engine B: 标准库零依赖多线程 HTTP 服务（路由与返回结构与 FastAPI 完全一致）
# ---------------------------------------------------------------------------
class StdlibV4Handler(BaseHTTPRequestHandler):
    server_version = "DongtiaoxiV4Adapter/4.0"

    def _send_bytes(self, status: int, raw: bytes, content_type: str = "application/octet-stream") -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.end_headers()
        self.wfile.write(raw)

    def _send_json(self, status: int, body: Any) -> None:
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self._send_bytes(status, raw, "application/json; charset=utf-8")

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        qs = parse_qs(parsed.query)
        try:
            if path == "/api/v4/health":
                self._send_json(200, service.get_health(runtime_engine="stdlib-http"))
            elif path == "/api/v4/basin/registry":
                self._send_json(200, service.get_station_registry())
            elif path.startswith("/api/v4/basin/resolve/"):
                key = unquote(path.split("/api/v4/basin/resolve/", 1)[1])
                st = service.resolve_station(key)
                if not st:
                    self._send_json(404, {"detail": f"未找到匹配站点: {key}"})
                else:
                    self._send_json(200, st)
            elif path == "/api/v4/basin/rain-grid":
                self._send_json(200, service.get_rain_grid_meta())
            elif path == "/api/v4/basin/rain-stations":
                self._send_json(200, service.get_rain_stations())
            elif path == "/api/v4/realtime":
                self._send_json(200, service.get_realtime())
            elif path == "/api/v4/forecasts":
                self._send_json(200, service.list_forecasts())
            elif path.startswith("/api/v4/forecasts/"):
                fid = unquote(path.split("/api/v4/forecasts/", 1)[1])
                inc_raw = qs.get("include_grid", ["true"])[0].lower()
                inc = inc_raw not in ("false", "0", "no")
                self._send_json(200, service.get_forecast(fid, include_grid=inc))
            elif path == "/api/v4/historical":
                self._send_json(200, service.list_historical())
            elif path.startswith("/api/v4/historical/"):
                eid = unquote(path.split("/api/v4/historical/", 1)[1])
                self._send_json(200, service.get_historical_event(eid))
            elif path == "/api/v4/model/contracts":
                self._send_json(200, service.get_model_contract_summary())
            elif path == "/api/v4/model/probe":
                self._send_json(200, probe_upstream_models())
            elif path == "/api/v4/model/precomputed":
                self._send_json(200, list_precomputed_index())
            elif path.startswith("/api/v4/model/precomputed/"):
                segs = [unquote(x) for x in path.split("/api/v4/model/precomputed/", 1)[1].split("/") if x]
                if len(segs) != 2:
                    self._send_json(400, {"detail": "路径格式应为 /api/v4/model/precomputed/{scenarioId}/{engine}"})
                else:
                    self._send_json(200, get_precomputed_bundle(segs[0], segs[1]))
            elif path.startswith("/api/v4/model/cache/"):
                sig = unquote(path.split("/api/v4/model/cache/", 1)[1])
                self._send_json(200, lookup_server_run_cache(sig))
            elif path.startswith("/api/v4/model/depth/"):
                tid, _, part = path.removeprefix("/api/v4/model/depth/").partition("/")
                status, payload, headers = native_response(tid, part)
                self.send_response(status)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(len(payload)))
                self.send_header("Access-Control-Allow-Origin", "*")
                for k, v in headers.items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(payload)
            elif path.startswith("/api/v4/model/inundation/job/"):
                segs = [unquote(x) for x in path.split("/api/v4/model/inundation/job/", 1)[1].split("/") if x]
                if len(segs) != 2:
                    self._send_json(400, {"detail": "路径格式应为 /api/v4/model/inundation/job/{kind}/{taskId}"})
                else:
                    self._send_json(200, query_or_start_inundation_job(segs[0], segs[1]))
            elif path.startswith("/api/v4/model/inundation/"):
                segs = [unquote(x) for x in path.split("/api/v4/model/inundation/", 1)[1].split("/") if x]
                if len(segs) != 2:
                    self._send_json(400, {"detail": "路径格式应为 /api/v4/model/inundation/{taskId}/{filename}"})
                else:
                    raw, ctype = read_inundation_asset(segs[0], segs[1])
                    self._send_bytes(200, raw, ctype)
            elif path.startswith("/api/v4/model/upstream/"):
                segs = [unquote(x) for x in path.split("/api/v4/model/upstream/", 1)[1].split("/") if x]
                if len(segs) >= 3 and segs[0] in ("mechanistic", "ai"):
                    kind, op, tid = segs[0], segs[1], segs[2]
                    if op == "progress" and len(segs) == 3:
                        st, body = query_upstream_progress(kind, tid)
                        self._send_json(st, body)
                        return
                    if op == "result" and len(segs) == 3:
                        st, body = query_upstream_result(kind, tid)
                        self._send_json(st, body)
                        return
                    if op == "bundle" and len(segs) == 3:
                        self._send_json(200, build_upstream_bundle(kind, tid))
                        return
                    if op == "files" and len(segs) == 4:
                        allow_h = qs.get("allow_heavy", ["false"])[0].lower() in ("true", "1", "yes")
                        st, hdrs, raw = fetch_upstream_file(kind, tid, segs[3], allow_heavy=allow_h)
                        self._send_bytes(st, raw, hdrs.get("content-type", "application/octet-stream"))
                        return
                self._send_json(404, {"detail": f"Unknown model upstream route: {path}"})
            else:
                self._send_json(404, {"detail": f"Not Found: {path}"})
        except FileNotFoundError as exc:
            self._send_json(404, {"detail": str(exc)})
        except ValueError as exc:
            self._send_json(400, {"detail": str(exc)})
        except RuntimeError as exc:
            self._send_json(502, {"detail": str(exc)})
        except Exception as exc:
            traceback.print_exc()
            self._send_json(500, {"detail": str(exc)})

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        length = int(self.headers.get("Content-Length") or "0")
        raw_body = self.rfile.read(length) if length > 0 else b"{}"
        try:
            payload = json.loads(raw_body.decode("utf-8") or "{}")
            if path == "/api/v4/realtime/refresh":
                self._send_json(200, service.refresh_realtime_once())
            elif path == "/api/v4/forecasts/custom":
                self._send_json(200, service.build_custom_forecast(payload))
            elif path.startswith("/api/v4/model/cache/"):
                sig = unquote(path.split("/api/v4/model/cache/", 1)[1])
                self._send_json(200, store_server_run_cache(sig, payload))
            elif path in ("/api/v4/model/upstream/mechanistic/run", "/api/v4/model/upstream/ai/run"):
                kind = "mechanistic" if "mechanistic" in path else "ai"
                st, body = submit_upstream_job(kind, payload)
                self._send_json(st, body)
            else:
                self._send_json(404, {"detail": f"Not Found: {path}"})
        except ValueError as exc:
            self._send_json(400, {"detail": str(exc)})
        except Exception as exc:
            traceback.print_exc()
            self._send_json(500, {"detail": str(exc)})

    def log_message(self, fmt: str, *args: Any) -> None:
        print(f"[V4-Server] {self.address_string()} - {fmt % args}")


def main() -> None:
    host = os.environ.get("DTX_V4_HOST", "0.0.0.0")
    port = int(os.environ.get("DTX_V4_PORT", "8183"))
    if HAS_FASTAPI:
        try:
            import uvicorn

            print(f"[V4-Server] 启动 FastAPI + Uvicorn -> http://{host}:{port}")
            uvicorn.run("server.app:app", host=host, port=port, reload=False)
            return
        except ImportError:
            pass

    httpd = ThreadingHTTPServer((host, port), StdlibV4Handler)
    print(f"[V4-Server] 启动内置多线程 REST 服务 (stdlib-http) -> http://{host}:{port}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[V4-Server] 已停止。")
        httpd.server_close()


if __name__ == "__main__":
    main()
