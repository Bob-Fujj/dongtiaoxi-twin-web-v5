# -*- coding: utf-8 -*-
"""外部真实水文/AI模型（:10005 机理 / :10004 AI）代理、轻量成果解包与缓存服务（待办 #4）。

核心职责：
1. 单次手动探活（GET /health，无任何后台定时轮询）；
2. 同源转发任务提交（POST /run_model、/run_AI_model）、进度轮询与文件拉取；
3. 服务端轻量聚合解包（bundle）：
   - 机理模型（M1~M4）：自动拉取解析 section_flows、reservoir_flows、hydraulic_control、
     culvert_gate_summary、max_depth 及轻量 inundation.zip（~1MB，缓存至磁盘供待办 #5 光栅化），
     默认跳过 55~220MB 的未压缩 water_depth.nc；
   - AI 模型（Mode 1~3）：提取 flood_forecast 5 站流量与 surface_forecast 元数据；
4. 服务端磁盘缓存（server/cache/model_runs/）与 A 类后台预跑静态成果读取（public/data/v4/precomputed/）。
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timedelta, timezone
from typing import Any

from ..core import AI_SERVICE_URL, HERE, MECH_SERVICE_URL, V4_DATA_DIR
from .mesh_rasterizer import (
    CACHE_FRAMES_ROOT,
    RASTER_VERSION,
    STATIC_INUND_ROOT,
    rasterize_ai_surface_depth_nc,
    rasterize_mech_inundation_zip,
)

CST = timezone(timedelta(hours=8))
SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_.-]{1,96}$")
TOTAL_ANUGA_CELLS = 322176
BASIN_AREA_KM2 = 392.55

CACHE_ROOT = os.path.join(HERE, "cache")
RUN_CACHE_DIR = os.path.join(CACHE_ROOT, "model_runs")
INUND_ZIP_CACHE_DIR = os.path.join(CACHE_ROOT, "inundation_zips")
SURFACE_NC_CACHE_DIR = os.path.join(CACHE_ROOT, "surface_depth_ncs")
PRECOMPUTED_DIR = os.path.join(V4_DATA_DIR, "precomputed")


def _now_iso() -> str:
    return datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S")


def _build_opener() -> urllib.request.OpenerDirector:
    # 显式绕过系统环境变量代理，直连公网模型服务
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _http_request(
    url: str,
    method: str = "GET",
    json_body: Any | None = None,
    timeout: float = 30.0,
    retries: int = 2,
) -> tuple[int, dict[str, str], bytes]:
    data = None
    headers = {"Accept": "*/*"}
    if json_body is not None:
        data = json.dumps(json_body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    last_exc: Exception | None = None
    for attempt in range(max(1, retries)):
        req = urllib.request.Request(url=url, data=data, headers=headers, method=method)
        opener = _build_opener()
        try:
            with opener.open(req, timeout=timeout) as resp:
                status = int(resp.getcode() or 200)
                resp_headers = {k.lower(): v for k, v in resp.headers.items()}
                raw = resp.read()
                return status, resp_headers, raw
        except urllib.error.HTTPError as exc:
            raw = exc.read() if exc.fp else b""
            resp_headers = {k.lower(): v for k, v in (exc.headers.items() if exc.headers else [])}
            return int(exc.code), resp_headers, raw
        except Exception as exc:
            last_exc = exc
            if attempt < retries - 1 and (method == "GET" or isinstance(exc, (ConnectionResetError, TimeoutError))):
                time.sleep(1.5)
                continue
            raise
    assert last_exc is not None
    raise last_exc


def _upstream_base(kind: str) -> tuple[str, str]:
    if kind == "mechanistic":
        return MECH_SERVICE_URL.rstrip("/"), ""
    if kind == "ai":
        return AI_SERVICE_URL.rstrip("/"), "/ai"
    raise ValueError(f"未知模型服务类型: {kind}")


def validate_segment(seg: str, label: str = "id") -> str:
    val = str(seg or "").strip()
    if not SAFE_ID_RE.match(val):
        raise ValueError(f"非法 {label}: {seg!r}")
    return val


# ---------------------------------------------------------------------------
# 1. 单次按需探活
# ---------------------------------------------------------------------------
def probe_upstream_models(timeout: float = 6.0) -> dict[str, Any]:
    """单次手动探活公网 :10005 机理与 :10004 AI 模型服务（Flask /health 端点）。"""
    out: dict[str, Any] = {"checkedAt": _now_iso()}
    for key, base in (("mechanistic", MECH_SERVICE_URL.rstrip("/")), ("ai", AI_SERVICE_URL.rstrip("/"))):
        t0 = time.monotonic()
        try:
            status, _, raw = _http_request(f"{base}/health", method="GET", timeout=timeout)
            latency_ms = round((time.monotonic() - t0) * 1000)
            parsed: Any = None
            try:
                parsed = json.loads(raw.decode("utf-8", errors="replace"))
            except Exception:
                parsed = raw.decode("utf-8", errors="replace")[:160]
            ok = status == 200 and isinstance(parsed, dict) and parsed.get("status") == "ok"
            out[key] = {
                "reachable": bool(ok or status == 200),
                "ok": bool(ok),
                "httpStatus": status,
                "latencyMs": latency_ms,
                "baseUrl": base,
                "data": parsed,
            }
        except Exception as exc:
            latency_ms = round((time.monotonic() - t0) * 1000)
            out[key] = {
                "reachable": False,
                "ok": False,
                "httpStatus": None,
                "latencyMs": latency_ms,
                "baseUrl": base,
                "error": str(exc)[:180],
            }
    return out


# ---------------------------------------------------------------------------
# 2. 任务提交、轮询进度、结果与文件转发
# ---------------------------------------------------------------------------
def _align_whole_hour_str(val: Any) -> Any:
    if not isinstance(val, str):
        return val
    m = re.match(r"^(\d{4}-\d{2}-\d{2})[T\s](\d{1,2}):\d{2}(?::\d{2})?", val.strip())
    if not m:
        return val
    return f"{m.group(1)} {int(m.group(2)):02d}:00:00"


def submit_upstream_job(kind: str, payload: dict[str, Any], timeout: float = 40.0) -> tuple[int, dict[str, Any]]:
    base, _ = _upstream_base(kind)
    endpoint = f"{base}/run_model" if kind == "mechanistic" else f"{base}/run_AI_model"
    clean_payload = dict(payload)
    if "start_time" in clean_payload:
        clean_payload["start_time"] = _align_whole_hour_str(clean_payload["start_time"])
    if "end_time" in clean_payload:
        clean_payload["end_time"] = _align_whole_hour_str(clean_payload["end_time"])
    status, _, raw = _http_request(endpoint, method="POST", json_body=clean_payload, timeout=timeout)
    try:
        body = json.loads(raw.decode("utf-8", errors="replace"))
    except Exception:
        body = {"error": raw.decode("utf-8", errors="replace")[:300] or f"HTTP {status}"}
    return status, body


def query_upstream_progress(kind: str, task_id: str, timeout: float = 15.0) -> tuple[int, dict[str, Any]]:
    tid = validate_segment(task_id, "task_id")
    base, prefix = _upstream_base(kind)
    status, _, raw = _http_request(f"{base}{prefix}/progress/{tid}", method="GET", timeout=timeout)
    try:
        body = json.loads(raw.decode("utf-8", errors="replace"))
    except Exception:
        body = {"error": raw.decode("utf-8", errors="replace")[:240] or f"HTTP {status}"}
    return status, body


def query_upstream_result(kind: str, task_id: str, timeout: float = 25.0, retries: int = 6) -> tuple[int, dict[str, Any]]:
    tid = validate_segment(task_id, "task_id")
    base, prefix = _upstream_base(kind)
    url = f"{base}{prefix}/result/{tid}"
    last_status = 502
    last_body: dict[str, Any] = {"error": "未获取到结果"}
    for attempt in range(max(1, retries)):
        status, _, raw = _http_request(url, method="GET", timeout=timeout)
        last_status = status
        try:
            last_body = json.loads(raw.decode("utf-8", errors="replace"))
        except Exception:
            last_body = {"error": raw.decode("utf-8", errors="replace")[:240] or f"HTTP {status}"}
        if status == 202 and attempt < retries - 1:
            time.sleep(1.5)
            continue
        return status, last_body
    return last_status, last_body


def fetch_upstream_file(
    kind: str,
    task_id: str,
    file_key: str,
    allow_heavy: bool = False,
    timeout: float = 120.0,
) -> tuple[int, dict[str, str], bytes]:
    tid = validate_segment(task_id, "task_id")
    fkey = validate_segment(file_key, "file_key")
    if fkey == "water_depth" and not allow_heavy:
        msg = {
            "error": "按 V4 轻量化契约默认拦截 55~220MB 未压缩 water_depth.nc，请改用 inundation 压缩包或显式传 allow_heavy=true"
        }
        return 403, {"content-type": "application/json; charset=utf-8"}, json.dumps(msg, ensure_ascii=False).encode("utf-8")
    base, prefix = _upstream_base(kind)
    return _http_request(f"{base}{prefix}/files/{tid}/{fkey}", method="GET", timeout=timeout)


# ---------------------------------------------------------------------------
# 3. CSV / JSON / 轻量淹没包解析器
# ---------------------------------------------------------------------------
def _parse_csv_rows(text: str) -> tuple[list[str], list[list[str]]]:
    clean = text.lstrip("\ufeff").strip()
    if not clean:
        return [], []
    reader = csv.reader(io.StringIO(clean))
    rows = [[cell.strip() for cell in r] for r in reader if any(cell.strip() for cell in r)]
    if not rows:
        return [], []
    return rows[0], rows[1:]


def parse_section_flows_csv(text: str) -> tuple[dict[str, list[float]], bool]:
    headers, rows = _parse_csv_rows(text)
    if not headers or not rows:
        return {}, False
    low_headers = [h.lower() for h in headers]

    def find_col(patterns: list[str]) -> int:
        for idx, h in enumerate(low_headers):
            if any(p in h for p in patterns):
                return idx
        return -1

    col_map = {
        "CL": find_col(["changle", "长乐"]),
        "PB": find_col(["panban", "潘板"]),
        "YH": find_col(["yuhang", "余杭"]),
        "PY": find_col(["pingyao", "瓶窑"]),
        "HJ": find_col(["xiadoumen", "hejiadoumen", "何家陡门"]),
    }
    had_negative = False
    flows: dict[str, list[float]] = {}
    for node, cidx in col_map.items():
        if cidx < 0:
            continue
        vals: list[float] = []
        for r in rows:
            if cidx >= len(r):
                vals.append(vals[-1] if vals else 0.0)
                continue
            try:
                v = float(r[cidx])
                if v < 0:
                    had_negative = True
                vals.append(round(abs(v), 2))
            except ValueError:
                vals.append(vals[-1] if vals else 0.0)
        if vals:
            flows[node] = vals
    return flows, had_negative


def parse_reservoir_flows_csv(text: str) -> dict[str, dict[str, list[float]]]:
    headers, rows = _parse_csv_rows(text)
    if not headers or not rows:
        return {}
    out: dict[str, dict[str, list[float]]] = {}
    specs = [
        ("QS", ("qingshan", "青山")),
        ("SL", ("siling", "四岭")),
        ("STZ", ("shuitaozhuang", "水涛庄")),
    ]
    for rk, tokens in specs:
        flow_idx = -1
        inflow_idx = -1
        level_idx = -1
        for idx, raw_h in enumerate(headers):
            h = raw_h.lower()
            if not any(t in h for t in tokens):
                continue
            if any(k in h for k in ("inflow", "入库", "入流")):
                inflow_idx = idx
            elif any(k in h for k in ("level", "stage", "water", "水位")) or h.startswith("z_"):
                level_idx = idx
            elif any(k in h for k in ("release", "outflow", "out", "flow", "下泄", "出库", "流量")):
                if flow_idx < 0:
                    flow_idx = idx
        entry: dict[str, list[float]] = {}
        for field, cidx, non_neg in (("flow", flow_idx, True), ("inflow", inflow_idx, True), ("level", level_idx, False)):
            if cidx < 0:
                continue
            arr: list[float] = []
            for r in rows:
                try:
                    v = float(r[cidx]) if cidx < len(r) else 0.0
                    if non_neg:
                        v = max(0.0, v)
                    arr.append(round(v, 3))
                except ValueError:
                    arr.append(arr[-1] if arr else 0.0)
            if arr:
                entry[field] = arr
        if entry:
            out[rk] = entry
    return out


def parse_max_depth_txt(text: str) -> dict[str, Any] | None:
    clean = text.lstrip("\ufeff").strip()
    if not clean:
        return None
    wet_cells = 0
    max_depth = 0.0
    for idx, line in enumerate(clean.splitlines()):
        s = line.strip()
        if not s:
            continue
        parts = re.split(r"[,\t\s]+", s)
        try:
            val = float(parts[-1])
        except ValueError:
            if idx == 0:
                continue
            continue
        if val > 0.01:
            wet_cells += 1
            if val > max_depth:
                max_depth = val
    est_area = round((wet_cells / TOTAL_ANUGA_CELLS) * BASIN_AREA_KM2, 2) if wet_cells else 0.0
    return {
        "wetCells": wet_cells,
        "totalCells": TOTAL_ANUGA_CELLS,
        "maxDepthM": round(max_depth, 3),
        "estAreaKm2": est_area,
    }


def parse_hydraulic_control_json(raw_obj: Any) -> dict[str, Any]:
    """解析机理 M1/M4 输出的 BH/NH/ZC 逐 5 分钟闸门开度与过闸流量，提炼逐时与汇总工况。"""
    if not isinstance(raw_obj, dict):
        return {}
    out: dict[str, Any] = {}
    items_src = raw_obj.get("gates") if isinstance(raw_obj.get("gates"), dict) else raw_obj
    for gid in ("BH", "NH", "ZC"):
        g = items_src.get(gid)
        if not isinstance(g, dict):
            continue
        records = g.get("records") or g.get("timeseries") or g.get("series")
        openings: list[float] = []
        discharges: list[float] = []
        step_min = int(g.get("step_minutes") or 5)
        if isinstance(records, list) and records:
            for rec in records:
                if isinstance(rec, dict):
                    op = float(rec.get("opening_m") or rec.get("opening") or 0.0)
                    q = float(rec.get("discharge_m3_s") or rec.get("discharge") or rec.get("flow") or 0.0)
                    openings.append(round(op, 3))
                    discharges.append(round(abs(q), 2))
        else:
            raw_op = g.get("opening_m") or g.get("opening") or []
            raw_q = g.get("discharge_m3_s") or g.get("discharge") or []
            if isinstance(raw_op, list):
                openings = [round(float(x or 0.0), 3) for x in raw_op]
            if isinstance(raw_q, list):
                discharges = [round(abs(float(x or 0.0)), 2) for x in raw_q]
        total_wm3 = round(sum(discharges) * (step_min * 60.0) / 1e4, 2) if discharges else 0.0
        # 抽稀为逐小时序列（每 12 个 5min 步取均值）减小前端传输体积，同时保留峰值
        per_hour = max(1, round(60 / max(1, step_min)))
        hourly_q = [
            round(sum(discharges[i : i + per_hour]) / len(discharges[i : i + per_hour]), 2)
            for i in range(0, len(discharges), per_hour)
        ] if discharges else []
        hourly_op = [
            round(max(openings[i : i + per_hour]), 3)
            for i in range(0, len(openings), per_hour)
        ] if openings else []
        out[gid] = {
            "gateId": gid,
            "stepMinutes": step_min,
            "hourlyOpeningM": hourly_op,
            "hourlyDischargeM3s": hourly_q,
            "peakDischargeM3s": max(discharges) if discharges else 0.0,
            "maxOpeningM": max(openings) if openings else 0.0,
            "totalTransferredWm3": total_wm3,
            "source": "real-mech",
        }
    return out


def parse_culvert_summary_json(raw_obj: Any) -> dict[str, Any]:
    """解析德清大闸 (30400169) 与洛舍大闸 (30400170) 过水量摘要。"""
    if not isinstance(raw_obj, dict):
        return {}
    out: dict[str, Any] = {}
    code_map = {"30400169": "DQ", "30400170": "LS", "DQ": "DQ", "LS": "LS"}
    src = raw_obj.get("culverts") if isinstance(raw_obj.get("culverts"), dict) else raw_obj
    for raw_key, gid in code_map.items():
        item = src.get(raw_key)
        if not isinstance(item, dict):
            continue
        vol_m3 = float(item.get("transferred_m3") or item.get("total_volume_m3") or 0.0)
        out[gid] = {
            "gateId": gid,
            "mechCode": raw_key,
            "transferredWm3": round(abs(vol_m3) / 1e4, 2),
            "maxFlowM3s": round(abs(float(item.get("max_flow_m3_s") or item.get("peak_flow") or 0.0)), 2),
            "status": item.get("status") or ("open" if abs(vol_m3) > 100 else "closed"),
            "source": "real-mech",
        }
    return out


def summarize_inundation_zip(zip_bytes: bytes, task_id: str) -> dict[str, Any] | None:
    """缓存机理轻量 inundation.zip (~1MB) 至本地磁盘，并调用 322,176 网格光栅化引擎生成扣除常年河槽后的逐时 PNG 帧、探针与面积统计。"""
    if not zip_bytes:
        return None
    tid = validate_segment(task_id, "task_id")
    os.makedirs(INUND_ZIP_CACHE_DIR, exist_ok=True)
    zip_path = os.path.join(INUND_ZIP_CACHE_DIR, f"{tid}.zip")
    try:
        with open(zip_path, "wb") as f:
            f.write(zip_bytes)
    except OSError:
        pass

    try:
        manifest = rasterize_mech_inundation_zip(
            task_id=tid,
            zip_bytes=zip_bytes,
            deduct_channel=True,
        )
        if manifest:
            manifest["cachedZipFile"] = os.path.basename(zip_path)
            manifest["zipBytes"] = len(zip_bytes)
            return manifest
    except Exception:
        pass

    hourly_frames: list[dict[str, Any]] = []
    global_max_depth = 0.0
    global_max_wet = 0
    try:
        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            names = sorted(
                n for n in zf.namelist()
                if n.endswith(".json") and "hmax" not in n.lower() and not os.path.basename(n).startswith(".")
            )
            for h_idx, name in enumerate(names):
                arr = json.loads(zf.read(name).decode("utf-8"))
                if isinstance(arr, dict):
                    arr = arr.get("depth") or arr.get("height_c") or arr.get("values") or []
                if not isinstance(arr, list) or not arr:
                    continue
                wet = 0
                h_max = 0.0
                for v in arr:
                    if isinstance(v, (int, float)) and v > 0.05:
                        wet += 1
                        if v > h_max:
                            h_max = float(v)
                area_km2 = round((wet / TOTAL_ANUGA_CELLS) * BASIN_AREA_KM2, 2)
                if h_max > global_max_depth:
                    global_max_depth = h_max
                if wet > global_max_wet:
                    global_max_wet = wet
                hourly_frames.append({
                    "hour": h_idx,
                    "frameFile": os.path.basename(name),
                    "wetCells": wet,
                    "inundatedAreaKm2": area_km2,
                    "maxDepthM": round(h_max, 3),
                })
    except Exception:
        return None

    return {
        "cachedZipFile": os.path.basename(zip_path),
        "zipBytes": len(zip_bytes),
        "totalCells": TOTAL_ANUGA_CELLS,
        "wetCells": global_max_wet,
        "maxDepthM": round(global_max_depth, 3),
        "estAreaKm2": round((global_max_wet / TOTAL_ANUGA_CELLS) * BASIN_AREA_KM2, 2),
        "hourlyFrames": hourly_frames,
    }


_INUND_JOBS_LOCK = threading.Lock()
_INUND_JOBS: dict[str, dict[str, Any]] = {}


def _load_existing_inundation_manifest(task_id: str) -> dict[str, Any] | None:
    tid = validate_segment(task_id, "task_id")
    for root in (STATIC_INUND_ROOT, CACHE_FRAMES_ROOT):
        mpath = os.path.join(root, tid, "manifest.json")
        if os.path.isfile(mpath):
            try:
                with open(mpath, encoding="utf-8") as fp:
                    manifest = json.load(fp)
                if manifest.get("taskId") == tid and (root == STATIC_INUND_ROOT or manifest.get("rasterVersion") == RASTER_VERSION):
                    return manifest
            except Exception:
                continue
    return None


def _backfill_run_cache_inundation(task_id: str, manifest: dict[str, Any]) -> None:
    if not os.path.isdir(RUN_CACHE_DIR):
        return
    for fn in os.listdir(RUN_CACHE_DIR):
        if not fn.endswith(".json"):
            continue
        fpath = os.path.join(RUN_CACHE_DIR, fn)
        try:
            with open(fpath, encoding="utf-8") as fp:
                doc = json.load(fp)
            if isinstance(doc, dict) and doc.get("taskId") == task_id:
                doc["inundationStats"] = manifest
                doc["inundationPending"] = False
                with open(fpath, "w", encoding="utf-8") as wfp:
                    json.dump(doc, wfp, ensure_ascii=False, separators=(",", ":"))
        except Exception:
            continue


def _stream_download_upstream_file(
    kind: str,
    task_id: str,
    file_key: str,
    on_chunk: Any = None,
    timeout: float = 90.0,
) -> bytes:
    base, prefix = _upstream_base(kind)
    url = f"{base}{prefix}/files/{task_id}/{file_key}"
    req = urllib.request.Request(url=url, headers={"Accept": "*/*"}, method="GET")
    opener = _build_opener()
    with opener.open(req, timeout=timeout) as resp:
        total = int(resp.headers.get("Content-Length") or "0")
        chunks: list[bytes] = []
        recvd = 0
        while True:
            blk = resp.read(65536)
            if not blk:
                break
            chunks.append(blk)
            recvd += len(blk)
            if on_chunk:
                on_chunk(recvd, total)
        return b"".join(chunks)


def _run_async_inundation_worker(kind: str, tid: str) -> None:
    try:
        if kind == "ai":
            cached_nc = os.path.join(SURFACE_NC_CACHE_DIR, f"{tid}.nc")
            if os.path.isfile(cached_nc):
                with open(cached_nc, "rb") as fp:
                    nc_bytes = fp.read()
            else:
                def _on_prog(recvd: int, total: int) -> None:
                    est_total = total if total > 0 else 4_200_000
                    pct = min(86, max(4, round((recvd / est_total) * 86)))
                    with _INUND_JOBS_LOCK:
                        job = _INUND_JOBS.get(tid)
                        if job:
                            job["progress"] = pct
                            job["downloadedBytes"] = recvd
                            job["totalBytes"] = total

                nc_bytes = _stream_download_upstream_file("ai", tid, "surface_depth", on_chunk=_on_prog)

            with _INUND_JOBS_LOCK:
                if tid in _INUND_JOBS:
                    _INUND_JOBS[tid]["state"] = "rasterizing"
                    _INUND_JOBS[tid]["progress"] = 92

            manifest = summarize_ai_surface_depth(nc_bytes, tid)
        else:
            cached_zip = os.path.join(INUND_ZIP_CACHE_DIR, f"{tid}.zip")
            if os.path.isfile(cached_zip):
                with open(cached_zip, "rb") as fp:
                    zip_bytes = fp.read()
            else:
                def _on_zprog(recvd: int, total: int) -> None:
                    est_total = total if total > 0 else 1_500_000
                    pct = min(86, max(5, round((recvd / est_total) * 86)))
                    with _INUND_JOBS_LOCK:
                        job = _INUND_JOBS.get(tid)
                        if job:
                            job["progress"] = pct
                            job["downloadedBytes"] = recvd
                            job["totalBytes"] = total

                zip_bytes = _stream_download_upstream_file("mechanistic", tid, "inundation", on_chunk=_on_zprog)

            with _INUND_JOBS_LOCK:
                if tid in _INUND_JOBS:
                    _INUND_JOBS[tid]["state"] = "rasterizing"
                    _INUND_JOBS[tid]["progress"] = 92

            manifest = summarize_inundation_zip(zip_bytes, tid)

        if not manifest:
            raise RuntimeError("光栅化未生成有效的淹没帧清单")

        _backfill_run_cache_inundation(tid, manifest)
        with _INUND_JOBS_LOCK:
            _INUND_JOBS[tid] = {
                "state": "ready",
                "kind": kind,
                "taskId": tid,
                "progress": 100,
                "inundationStats": manifest,
            }
    except Exception as exc:
        with _INUND_JOBS_LOCK:
            _INUND_JOBS[tid] = {
                "state": "error",
                "kind": kind,
                "taskId": tid,
                "progress": 0,
                "error": str(exc)[:220],
            }


def query_or_start_inundation_job(kind: str, task_id: str) -> dict[str, Any]:
    """非阻塞查询或启动远端任务二维水深文件的后台流式下载与 322,176 网格光栅化任务。"""
    if kind not in ("ai", "mechanistic"):
        raise ValueError(f"未知模型类型: {kind}")
    tid = validate_segment(task_id, "task_id")

    existing = _load_existing_inundation_manifest(tid)
    if existing:
        return {
            "state": "ready",
            "kind": kind,
            "taskId": tid,
            "progress": 100,
            "inundationStats": existing,
        }

    with _INUND_JOBS_LOCK:
        cur = _INUND_JOBS.get(tid)
        if cur and cur.get("state") in ("downloading", "rasterizing", "ready"):
            return dict(cur)
        job_init = {
            "state": "downloading",
            "kind": kind,
            "taskId": tid,
            "progress": 3,
            "downloadedBytes": 0,
            "totalBytes": 0,
        }
        _INUND_JOBS[tid] = job_init

    th = threading.Thread(target=_run_async_inundation_worker, args=(kind, tid), daemon=True)
    th.start()
    return dict(job_init)


def summarize_ai_surface_depth(nc_bytes: bytes, task_id: str) -> dict[str, Any] | None:
    """缓存 AI 模型压缩 surface_depth.nc (~3.7MB) 并光栅化为扣除常年河槽后的逐时透明 PNG 帧、探针与面积统计。"""
    if not nc_bytes:
        return None
    tid = validate_segment(task_id, "task_id")
    os.makedirs(SURFACE_NC_CACHE_DIR, exist_ok=True)
    nc_path = os.path.join(SURFACE_NC_CACHE_DIR, f"{tid}.nc")
    try:
        with open(nc_path, "wb") as f:
            f.write(nc_bytes)
    except OSError:
        pass
    try:
        manifest = rasterize_ai_surface_depth_nc(
            task_id=tid,
            nc_bytes=nc_bytes,
            deduct_channel=True,
        )
        if manifest:
            manifest["cachedNcFile"] = os.path.basename(nc_path)
            manifest["ncBytes"] = len(nc_bytes)
            return manifest
    except Exception:
        return None
    return None


# ---------------------------------------------------------------------------
# 4. 聚合拉取单次远端任务完整轻量成果包（Bundle）
# ---------------------------------------------------------------------------
def build_upstream_bundle(kind: str, task_id: str) -> dict[str, Any]:
    """一次调用完成远端结果拉取、CSV/JSON 解析与轻量淹没摘要提取。"""
    tid = validate_segment(task_id, "task_id")
    status, res_json = query_upstream_result(kind, tid)
    if status != 200:
        raise RuntimeError(res_json.get("error") or f"获取远端任务结果失败 HTTP {status}")

    files = res_json.get("files") if isinstance(res_json.get("files"), dict) else {}

    if kind == "ai":
        records = (res_json.get("flood_forecast") or {}).get("records") or []
        sec_flows: dict[str, list[float]] = {"CL": [], "PB": [], "YH": [], "PY": [], "HJ": []}
        for rec in records:
            fl = (rec or {}).get("flow") or {}
            for code, key in (("CL", "changle"), ("PB", "panban"), ("YH", "yuhang"), ("PY", "pingyao"), ("HJ", "xiadoumen")):
                if fl.get(key) is not None:
                    sec_flows[code].append(round(abs(float(fl[key])), 2))
        sec_flows = {k: v for k, v in sec_flows.items() if v}

        if not sec_flows and files.get("station_flow"):
            f_st, _, raw = fetch_upstream_file("ai", tid, "station_flow", timeout=30.0)
            if f_st == 200:
                sec_flows, _ = parse_section_flows_csv(raw.decode("utf-8", errors="replace"))

        ai_inund_stats = _load_existing_inundation_manifest(tid)
        inund_pending = False
        if not ai_inund_stats and files.get("surface_depth"):
            # 即使已有 NC，也不要在返回断面曲线前同步重建高清栅格。
            job = query_or_start_inundation_job("ai", tid)
            ai_inund_stats = job.get("inundationStats")
            inund_pending = not ai_inund_stats

        return {
            "schemaVersion": "4.0.0",
            "kind": "ai",
            "taskId": tid,
            "serviceUrl": AI_SERVICE_URL,
            "fetchedAt": _now_iso(),
            "sectionFlows": sec_flows,
            "hadNegativeFlow": False,
            "reservoirFlows": {},
            "gateOperations": {},
            "culvertSummary": {},
            "surfaceForecast": res_json.get("surface_forecast"),
            "inundationStats": ai_inund_stats,
            "inundationPending": inund_pending,
            "availableFiles": list(files.keys()),
        }

    # Mechanistic M1 / M2 / M3 / M4
    def _pull_text(fkey: str, timeout: float = 45.0) -> str:
        if not files.get(fkey):
            return ""
        st, _, raw = fetch_upstream_file("mechanistic", tid, fkey, timeout=timeout)
        return raw.decode("utf-8", errors="replace") if st == 200 else ""

    sec_flows_m: dict[str, list[float]] = {}
    had_neg = False
    if files.get("section_flows"):
        sec_flows_m, had_neg = parse_section_flows_csv(_pull_text("section_flows"))

    rsv_flows = parse_reservoir_flows_csv(_pull_text("reservoir_flows")) if files.get("reservoir_flows") else {}
    max_depth_stats = parse_max_depth_txt(_pull_text("max_depth")) if files.get("max_depth") else None

    gate_ops: dict[str, Any] = {}
    if files.get("hydraulic_control"):
        try:
            gate_ops = parse_hydraulic_control_json(json.loads(_pull_text("hydraulic_control")))
        except Exception:
            gate_ops = {}

    culvert_sum: dict[str, Any] = {}
    if files.get("culvert_gate_summary"):
        try:
            culvert_sum = parse_culvert_summary_json(json.loads(_pull_text("culvert_gate_summary")))
        except Exception:
            culvert_sum = {}

    inund_zip_summary = None
    if files.get("inundation"):
        st_zip, _, zip_bytes = fetch_upstream_file("mechanistic", tid, "inundation", timeout=90.0)
        if st_zip == 200 and zip_bytes:
            inund_zip_summary = summarize_inundation_zip(zip_bytes, tid)

    # M2 水文专用列（如有）
    hydrology_cols: dict[str, list[float]] = {}
    for m2_key in ("subbasin_flows", "xaj_local_outlets"):
        if files.get(m2_key):
            hdrs, rws = _parse_csv_rows(_pull_text(m2_key))
            for ci, hname in enumerate(hdrs):
                if hname.lower() in ("time", "datetime", "date"):
                    continue
                hydrology_cols[f"{m2_key}/{hname}"] = [
                    round(float(r[ci]), 2) if ci < len(r) and re.match(r"^-?\d+(\.\d+)?([eE][-+]?\d+)?$", r[ci]) else 0.0
                    for r in rws
                ]

    # M3 优化调度 JSON（如有）
    dispatch_json: Any = None
    if files.get("reservoir_dispatch"):
        try:
            dispatch_json = json.loads(_pull_text("reservoir_dispatch"))
        except Exception:
            dispatch_json = None

    inund_final = inund_zip_summary or max_depth_stats

    return {
        "schemaVersion": "4.0.0",
        "kind": "mechanistic",
        "taskId": tid,
        "serviceUrl": MECH_SERVICE_URL,
        "fetchedAt": _now_iso(),
        "sectionFlows": sec_flows_m,
        "hadNegativeFlow": had_neg,
        "reservoirFlows": rsv_flows,
        "gateOperations": gate_ops,
        "culvertSummary": culvert_sum,
        "inundationStats": inund_final,
        "hydrologyColumns": hydrology_cols or None,
        "dispatchPlan": dispatch_json,
        "availableFiles": list(files.keys()),
    }


# ---------------------------------------------------------------------------
# 5. A 类后台预存包读取 & B 类服务端运行磁盘缓存
# ---------------------------------------------------------------------------
def list_precomputed_index() -> dict[str, Any]:
    idx_path = os.path.join(PRECOMPUTED_DIR, "index.json")
    if os.path.exists(idx_path):
        with open(idx_path, encoding="utf-8") as f:
            return json.load(f)
    return {
        "schemaVersion": "4.0.0",
        "updatedAt": _now_iso(),
        "scenarios": {},
    }


def get_precomputed_bundle(scenario_id: str, engine: str) -> dict[str, Any]:
    sid = validate_segment(scenario_id, "scenario_id")
    eng = "ai" if engine == "ai" else "mech"
    target = os.path.join(PRECOMPUTED_DIR, sid, f"{eng}.json")
    if not os.path.exists(target):
        raise FileNotFoundError(f"未找到预跑成果: {sid}/{eng}.json")
    with open(target, encoding="utf-8") as f:
        return json.load(f)


def compute_signature(payload: dict[str, Any]) -> str:
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:24]


def lookup_server_run_cache(signature: str) -> dict[str, Any]:
    sig = validate_segment(signature, "signature")
    path = os.path.join(RUN_CACHE_DIR, f"{sig}.json")
    if not os.path.exists(path):
        return {"hit": False, "signature": sig}
    with open(path, encoding="utf-8") as f:
        bundle = json.load(f)
    # 保留已计算的断面和方案；旧版图片与新网格不能混用，按原 taskId 补齐。
    old = bundle.get("inundationStats") or {}
    if bundle.get("taskId") and (bundle.get("inundationPending") or old.get("hmaxImageUrl")):
        manifest = _load_existing_inundation_manifest(bundle["taskId"])
        bundle["inundationStats"] = manifest
        bundle["inundationPending"] = not manifest
    return {"hit": True, "signature": sig, "bundle": bundle}


def store_server_run_cache(signature: str, bundle: dict[str, Any]) -> dict[str, Any]:
    sig = validate_segment(signature, "signature")
    os.makedirs(RUN_CACHE_DIR, exist_ok=True)
    path = os.path.join(RUN_CACHE_DIR, f"{sig}.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(bundle, f, ensure_ascii=False, separators=(",", ":"))
    return {"stored": True, "signature": sig}
