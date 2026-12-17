# -*- coding: utf-8 -*-
"""V4 统一数据服务核心逻辑（供 FastAPI 与内置 HTTP 回退服务共用）。

注意：按确认原则，不启用任何后台定时爬虫任务；仅提供按需手动刷新接口。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import datetime, timezone, timedelta
from typing import Any

from .scripts.build_v4_data import (
    SUBBASIN_ORDER,
    hyetograph,
    summarize_grid_rainfall,
    synthesize_grid_from_subbasin_hourly,
)

HERE = os.path.dirname(os.path.abspath(__file__))
WEB_V4_DIR = os.path.dirname(HERE)
V4_DATA_DIR = os.path.join(WEB_V4_DIR, "public", "data", "v4")
CST = timezone(timedelta(hours=8))

MECH_SERVICE_URL = os.environ.get("DTX_MECH_MODEL_URL", "http://urbanhydro952.7766.org:10005")
AI_SERVICE_URL = os.environ.get("DTX_AI_MODEL_URL", "http://urbanhydro952.7766.org:10004")


class V4DataService:
    def __init__(self, data_dir: str = V4_DATA_DIR) -> None:
        self.data_dir = data_dir
        self._grid_meta_cache: dict[str, Any] | None = None
        self._registry_cache: dict[str, Any] | None = None

    def _read_json(self, rel_path: str) -> Any:
        full = os.path.join(self.data_dir, rel_path)
        if not os.path.exists(full):
            raise FileNotFoundError(f"V4 数据文件不存在: {rel_path}")
        with open(full, encoding="utf-8") as f:
            return json.load(f)

    def clear_cache(self) -> None:
        self._grid_meta_cache = None
        self._registry_cache = None

    # --- 健康检查与契约信息 ---
    def get_health(self, runtime_engine: str = "fastapi") -> dict[str, Any]:
        rt_exists = os.path.exists(os.path.join(self.data_dir, "realtime_snapshot.json"))
        observed_at = None
        provider = None
        if rt_exists:
            rt = self._read_json("realtime_snapshot.json")
            observed_at = rt.get("observedAt")
            provider = rt.get("provider")
        return {
            "status": "ok",
            "schemaVersion": "4.0.0",
            "runtimeEngine": runtime_engine,
            "serverTime": datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S"),
            "refreshPolicy": "manual-only (no background scheduled crawling)",
            "realtimeSnapshot": {
                "ready": rt_exists,
                "observedAt": observed_at,
                "provider": provider,
            },
            "upstreamModels": {
                "mechanisticUrl": MECH_SERVICE_URL,
                "aiUrl": AI_SERVICE_URL,
            },
        }

    # --- 域 1：静态数字底座 ---
    def get_station_registry(self) -> dict[str, Any]:
        if self._registry_cache is None:
            self._registry_cache = self._read_json("station_registry.json")
        return self._registry_cache

    def resolve_station(self, code_or_name: str) -> dict[str, Any] | None:
        reg = self.get_station_registry()
        sid = reg.get("aliasLookup", {}).get(str(code_or_name).strip())
        if not sid:
            return None
        for st in reg.get("stations", []):
            if st["stationId"] == sid:
                return st
        return None

    def get_rain_grid_meta(self) -> dict[str, Any]:
        if self._grid_meta_cache is None:
            self._grid_meta_cache = self._read_json("rain_grid_meta.json")
        return self._grid_meta_cache

    def get_rain_stations(self) -> dict[str, Any]:
        return self._read_json("rain_stations.json")

    # --- 域 2：实时监测流 ---
    def get_realtime(self) -> dict[str, Any]:
        return self._read_json("realtime_snapshot.json")

    def refresh_realtime_once(self) -> dict[str, Any]:
        """仅在用户显式调用 POST /api/v4/realtime/refresh 时执行一次抓取与清洗。"""
        crawler_script = os.path.join(HERE, "scripts", "crawl_zj_slt_once.py")
        builder_script = os.path.join(HERE, "scripts", "build_v4_data.py")
        crawl_res = subprocess.run(
            [sys.executable, crawler_script],
            capture_output=True,
            text=True,
            timeout=90,
        )
        build_res = subprocess.run(
            [sys.executable, builder_script],
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.clear_cache()
        snap = self.get_realtime()
        return {
            "crawlSucceeded": crawl_res.returncode == 0,
            "buildSucceeded": build_res.returncode == 0,
            "crawlLog": (crawl_res.stdout or crawl_res.stderr)[-800:],
            "observedAt": snap.get("observedAt"),
            "provider": snap.get("provider"),
            "snapshot": snap,
        }

    # --- 域 3：未来气象预报流 ---
    def list_forecasts(self) -> dict[str, Any]:
        return self._read_json(os.path.join("forecasts", "index.json"))

    def get_forecast(self, forecast_id: str, include_grid: bool = True) -> dict[str, Any]:
        safe_id = os.path.basename(forecast_id)
        data = self._read_json(os.path.join("forecasts", f"{safe_id}.json"))
        if include_grid and "gridRainfall" not in data and data.get("subbasinHourly"):
            data["gridRainfall"] = synthesize_grid_from_subbasin_hourly(data["subbasinHourly"])
        elif not include_grid and "gridRainfall" in data:
            data = {k: v for k, v in data.items() if k != "gridRainfall"}
        return data

    def build_custom_forecast(self, payload: dict[str, Any]) -> dict[str, Any]:
        name = str(payload.get("name") or "自定义分区暴雨预报")
        hours = max(6, min(120, int(payload.get("horizonHours") or 24)))
        peak_at = max(0.15, min(0.90, float(payload.get("peakAtRatio") or 0.55)))
        double_peak = bool(payload.get("doublePeak", False))
        include_grid = bool(payload.get("includeGrid", False))
        raw_totals = payload.get("totals") or {}
        totals_in = {
            sb: max(0.0, min(1000.0, float(raw_totals.get(sb, 50.0))))
            for sb in SUBBASIN_ORDER
        }
        issued_at = str(payload.get("issuedAt") or datetime.now(CST).strftime("%Y-%m-%d %H:00:00"))

        sb_hourly = {
            sb: hyetograph(hours, totals_in[sb], peak_at, sb == "PL", double_peak)
            for sb in SUBBASIN_ORDER
        }
        grid = synthesize_grid_from_subbasin_hourly(sb_hourly)
        stats = summarize_grid_rainfall(grid, self.get_rain_grid_meta())
        fid = f"FC-CUSTOM-{int(datetime.now(CST).timestamp())}"

        result: dict[str, Any] = {
            "schemaVersion": "4.0.0",
            "forecastId": fid,
            "name": name,
            "category": "custom-forecast",
            "isDefaultStartup": False,
            "source": "custom-interp",
            "sourceNote": "由四分区雨量目标经反距离加权（IDW）生成标准 H×5508 格点预报流",
            "issuedAt": issued_at,
            "horizonHours": hours,
            "gridId": "dongtiaoxi_001deg_v1",
            **stats,
            "defaultReservoirRelease": {
                "qingshan": [15.0] * hours,
                "siling": [5.0] * hours,
                "shuitaozhuang": [5.0] * hours,
            },
            "overlays": {"cloudFrames": [], "typhoonTrack": None},
        }
        if include_grid:
            result["gridRainfall"] = grid
        else:
            result["gridSynthesisMode"] = "idw-on-demand"
        return result

    # --- 域 4：历史典型事件库 ---
    def list_historical(self) -> dict[str, Any]:
        return self._read_json(os.path.join("historical", "index.json"))

    def get_historical_event(self, event_id: str) -> dict[str, Any]:
        safe_id = os.path.basename(event_id)
        return self._read_json(os.path.join("historical", f"{safe_id}.json"))

    # --- 域 5：模型任务与方案包契约元数据（#4 / #5 实算通道预留） ---
    def get_model_contract_summary(self) -> dict[str, Any]:
        return {
            "schemaVersion": "4.0.0",
            "gridId": "dongtiaoxi_001deg_v1",
            "gridShape": [81, 68],
            "gridCells": 5508,
            "anugaMeshTriangles": 322176,
            "anugaMeshVertices": 163688,
            "anugaCrs": "EPSG:4549",
            "provenanceTags": [
                "observed",
                "zq-derived",
                "routine-default",
                "real-mech",
                "real-ai",
                "mesh-derived",
                "local-derived",
            ],
            "services": {
                "mechanistic": {
                    "baseUrl": MECH_SERVICE_URL,
                    "modes": [1, 2, 3, 4],
                    "controllableGates": ["BH", "NH", "ZC", "30400169", "30400170"],
                    "lightweightDepthSource": "files.inundation (ZIP JSON frames)",
                },
                "ai": {
                    "baseUrl": AI_SERVICE_URL,
                    "modes": [1, 2, 3],
                    "supportedForecastHours": [24, 48, 72],
                    "depthSource": "files.surface_depth (NetCDF-4/HDF5 UGRID)",
                },
            },
        }
