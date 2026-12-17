# -*- coding: utf-8 -*-
"""322,176 二维三角网格水深高速光栅化、常年河槽扣除、滞洪区蓄洪积分与空间探针服务（待办 #5）。

核心能力：
1. 读取一次预构建的静态查找表 `server/assets/anuga_lut_v4.bin.zlib`（约 4.4 MB，内存常驻单例）；
2. 同时支持两套真实模型二维水深输入源：
   - 机理模型（:10005 M1/M4）：`inundation.zip`（逐小时 `output_json/*.json` + `2D_Hmax_OUT.txt`）
   - AI 模型（:10004 Mode 1/3）：`surface_depth.nc`（零第三方依赖 `hdf5_lite` 解码 `depth (H × 322176)`）
3. 默认扣除常年河槽底水掩膜（`deduct_channel=True`，排除枯水期固有 `7,791` 个河湖湿单元，仅渲染漫滩淹没与滞洪区进水）；
4. 输出标准 5 级水深规范色阶（内含 32 阶平滑渐变透明索引 PNG，按过程湿区裁剪）：
   - 逐时演进帧 `f000.png` ~ `f{H-1:03d}.png`
   - 全过程最大包络帧 `hmax.png`
   - 零延迟前端鼠标悬浮/点击探针包 `probe.json`（像素索引与单元水深过程，单位 cm）
   - 精确投影面积积分的逐时统计清单 `manifest.json`（漫滩面积 km²、峰值水深 m、南湖/北湖蓄洪量 万m³）
"""
from __future__ import annotations

import array
import io
import json
import math
import os
import re
import struct
import threading
import zipfile
import zlib
from typing import Any

from PIL import Image

from ..core import HERE, V4_DATA_DIR
from .hdf5_lite import read_hdf5_datasets

SAFE_SEG_RE = re.compile(r"^[a-zA-Z0-9_.-]{1,96}$")

# 权威 5 级洪水淹没水深分级（供前端图例与风险定级统一引用）
DEPTH_COLOR_STOPS: list[dict[str, Any]] = [
    {"minDepthM": 0.05, "maxDepthM": 0.30, "label": "0.05–0.3m 浅积水", "shortLabel": "0.05–0.3m", "color": "#38bdf8", "rgba": [56, 189, 248, 150]},
    {"minDepthM": 0.30, "maxDepthM": 0.80, "label": "0.3–0.8m 轻度淹没", "shortLabel": "0.3–0.8m", "color": "#0ea5e9", "rgba": [14, 165, 233, 182]},
    {"minDepthM": 0.80, "maxDepthM": 1.50, "label": "0.8–1.5m 中度淹没", "shortLabel": "0.8–1.5m", "color": "#2563eb", "rgba": [37, 99, 235, 208]},
    {"minDepthM": 1.50, "maxDepthM": 2.50, "label": "1.5–2.5m 深度淹没", "shortLabel": "1.5–2.5m", "color": "#6366f1", "rgba": [99, 102, 241, 228]},
    {"minDepthM": 2.50, "maxDepthM": 99.0, "label": ">2.5m 极深淹没", "shortLabel": ">2.5m", "color": "#c026d3", "rgba": [192, 38, 211, 244]},
]

ANUGA_MESH_BBOX_WGS84: list[float] = [119.777417, 30.244209, 120.123692, 30.865787]
MIN_FLOOD_DEPTH_M = 0.05
RASTER_VERSION = 2

ASSETS_DIR = os.path.join(HERE, "assets")
LUT_FILE_PATH = os.path.join(ASSETS_DIR, "anuga_lut_v4.bin.zlib")
CACHE_FRAMES_ROOT = os.path.join(HERE, "cache", "inundation_frames")
STATIC_INUND_ROOT = os.path.join(V4_DATA_DIR, "inundation")


def _build_32step_palette() -> tuple[list[int], bytes]:
    """构建 256 色 PNG 索引调色板（0=全透明，1..32=锚定 5 级水深规范的平滑渐变色）。"""
    anchors: list[tuple[float, tuple[int, int, int, int]]] = [
        (0.05, (56, 189, 248, 138)),
        (0.30, (14, 165, 233, 178)),
        (0.80, (37, 99, 235, 206)),
        (1.50, (99, 102, 241, 226)),
        (2.50, (168, 85, 247, 240)),
        (3.80, (217, 70, 239, 250)),
    ]
    rgb_flat = [0] * (256 * 3)
    alpha_arr = bytearray(256)
    alpha_arr[0] = 0

    for idx in range(1, 33):
        # 映射 idx ∈ [1..32] -> 水深 d ∈ [0.05 .. 3.80] m（非线性前密后疏以突出浅中水深层次）
        t = (idx - 1) / 31.0
        d = 0.05 + (t ** 1.35) * 3.75
        seg = len(anchors) - 2
        for k in range(len(anchors) - 1):
            if anchors[k][0] <= d <= anchors[k + 1][0]:
                seg = k
                break
        d0, c0 = anchors[seg]
        d1, c1 = anchors[seg + 1]
        u = max(0.0, min(1.0, (d - d0) / max(1e-6, d1 - d0)))
        r = round(c0[0] + (c1[0] - c0[0]) * u)
        g = round(c0[1] + (c1[1] - c0[1]) * u)
        b = round(c0[2] + (c1[2] - c0[2]) * u)
        a = round(c0[3] + (c1[3] - c0[3]) * u)
        rgb_flat[idx * 3] = r
        rgb_flat[idx * 3 + 1] = g
        rgb_flat[idx * 3 + 2] = b
        alpha_arr[idx] = a

    return rgb_flat, bytes(alpha_arr[:33])


PALETTE_RGB, PALETTE_ALPHA = _build_32step_palette()


def _depth_to_palette_idx(d: float) -> int:
    if d < MIN_FLOOD_DEPTH_M:
        return 0
    norm = min(1.0, max(0.0, (d - 0.05) / 3.75)) ** (1.0 / 1.35)
    return max(1, min(32, 1 + int(norm * 31.99)))


class _AnugaLutSingleton:
    def __init__(self) -> None:
        self.meta: dict[str, Any] = {}
        self.width = self.height = 0
        self.n_cells = 322176
        self.bbox = ANUGA_MESH_BBOX_WGS84
        self.cell_area_m2: array.array[float] = array.array("f")
        self.cell_flags: bytes = b""
        self.base_depth: array.array[float] = array.array("f")
        self.cell_pix_offsets: array.array[int] = array.array("I")
        self.cell_pix_indices: array.array[int] = array.array("I")
        self.loaded = False


_LUT = _AnugaLutSingleton()
_LUT_LOCK = threading.Lock()


def get_anuga_lut() -> _AnugaLutSingleton:
    if _LUT.loaded:
        return _LUT
    with _LUT_LOCK:
        if _LUT.loaded:
            return _LUT
        if not os.path.exists(LUT_FILE_PATH):
            raise FileNotFoundError(f"缺少 ANUGA 静态查找表: {LUT_FILE_PATH}，请先运行 build_anuga_lut.py")
        with open(LUT_FILE_PATH, "rb") as f:
            raw = zlib.decompress(f.read())
        if raw[:8] != b"DTXLUT05":
            raise ValueError("ANUGA 静态查找表版本头不匹配")
        meta_len = struct.unpack_from("<I", raw, 8)[0]
        meta = json.loads(raw[12 : 12 + meta_len].decode("utf-8"))
        pos = 12 + meta_len
        pad = (4 - (pos % 4)) % 4
        pos += pad

        n_cells = int(meta["nCells"])
        covered = int(meta["coveredPixels"])

        area_arr = array.array("f")
        area_arr.frombytes(raw[pos : pos + n_cells * 4])
        pos += n_cells * 4

        flags_bytes = raw[pos : pos + n_cells]
        pos += n_cells

        base_arr = array.array("f")
        base_arr.frombytes(raw[pos : pos + n_cells * 4])
        pos += n_cells * 4

        off_arr = array.array("I")
        off_arr.frombytes(raw[pos : pos + (n_cells + 1) * 4])
        pos += (n_cells + 1) * 4

        pix_arr = array.array("I")
        pix_arr.frombytes(raw[pos : pos + covered * 4])

        _LUT.meta = meta
        _LUT.width = int(meta["width"])
        _LUT.height = int(meta["height"])
        _LUT.n_cells = n_cells
        _LUT.bbox = list(meta["bbox"])
        _LUT.cell_area_m2 = area_arr
        _LUT.cell_flags = flags_bytes
        _LUT.base_depth = base_arr
        _LUT.cell_pix_offsets = off_arr
        _LUT.cell_pix_indices = pix_arr
        _LUT.loaded = True
        return _LUT


def _encode_indexed_png(buf: bytearray, width: int, height: int) -> bytes:
    img = Image.frombytes("P", (width, height), bytes(buf))
    img.putpalette(PALETTE_RGB)
    out = io.BytesIO()
    img.save(out, format="PNG", transparency=PALETTE_ALPHA, optimize=False, compress_level=4)
    return out.getvalue()


def _validate_seg(val: str, label: str = "id") -> str:
    s = str(val or "").strip()
    if not SAFE_SEG_RE.match(s):
        raise ValueError(f"非法 {label}: {val!r}")
    return s


def rasterize_hourly_depth_matrix(
    task_id: str,
    hourly_depths: list[Any],
    engine_source: str = "real-mech",
    deduct_channel: bool = True,
    out_dir: str | None = None,
    url_prefix: str | None = None,
) -> dict[str, Any]:
    """将 H × 322,176 逐时水深序列光栅化为透明 PNG 帧、Hmax 包络帧、空间探针 JSON 与逐时积分摘要。"""
    tid = _validate_seg(task_id, "task_id")
    lut = get_anuga_lut()
    n_cells = lut.n_cells
    flags = lut.cell_flags
    areas = lut.cell_area_m2
    offsets = lut.cell_pix_offsets
    pix_indices = lut.cell_pix_indices

    target_dir = out_dir or os.path.join(CACHE_FRAMES_ROOT, tid)
    os.makedirs(target_dir, exist_ok=True)
    base_url = (url_prefix or f"/api/v4/model/inundation/{tid}").rstrip("/")

    hours = len(hourly_depths)
    # AI 与机理文件均为小时末水深，f000 对应 T+1，不是初始时刻。
    hmax_cells: dict[int, float] = {}
    peak_hour_cells: dict[int, int] = {}
    wet_by_hour: list[array.array[int]] = []

    hourly_frames: list[dict[str, Any]] = []
    global_peak_area_m2 = 0.0
    global_max_depth_m = 0.0
    global_max_wet_cells = 0
    peak_area_hour = 1 if hours else 0

    for hr, frame_arr in enumerate(hourly_depths, start=1):
        if len(frame_arr) != n_cells:
            raise ValueError("水深数据与三角网单元数不一致")
        wet = array.array("I")
        wet_by_hour.append(wet)
        area_m2_sum = 0.0
        frame_max_d = 0.0
        nh_vol_m3 = 0.0
        bh_vol_m3 = 0.0

        for c, d in enumerate(frame_arr):
            if not (MIN_FLOOD_DEPTH_M <= d < math.inf):
                continue
            fg = flags[c]
            if deduct_channel and (fg & 0x01):
                continue
            wet.append(c)
            a_m2 = areas[c]
            area_m2_sum += a_m2
            if d > frame_max_d:
                frame_max_d = d
            if d > hmax_cells.get(c, 0.0):
                hmax_cells[c] = d
                peak_hour_cells[c] = hr

            if fg & 0x02:
                nh_vol_m3 += d * a_m2
            elif fg & 0x04:
                bh_vol_m3 += d * a_m2

        fname = f"f{hr - 1:03d}.png"
        area_km2 = round(area_m2_sum / 1e6, 2)
        if area_m2_sum > global_peak_area_m2:
            global_peak_area_m2 = area_m2_sum
            peak_area_hour = hr
        if frame_max_d > global_max_depth_m:
            global_max_depth_m = frame_max_d
        wet_cells = len(wet)
        if wet_cells > global_max_wet_cells:
            global_max_wet_cells = wet_cells

        hourly_frames.append({
            "hour": hr,
            "frameFile": fname,
            "imageUrl": f"{base_url}/{fname}",
            "wetCells": wet_cells,
            "inundatedAreaKm2": area_km2,
            "maxDepthM": round(frame_max_d, 3),
            "nhVolumeWm3": round(nh_vol_m3 / 1e4, 2),
            "bhVolumeWm3": round(bh_vol_m3 / 1e4, 2),
        })

    # 只缩小纹理的空白边缘。所有时刻使用同一范围，面积仍按原始三角形积分。
    left, top, right, bottom = lut.width, lut.height, 0, 0
    for c in hmax_cells:
        for pos in range(offsets[c], offsets[c + 1]):
            y, x = divmod(pix_indices[pos], lut.width)
            left, top = min(left, x), min(top, y)
            right, bottom = max(right, x + 1), max(bottom, y + 1)
    if right == 0:
        w, h_px, bbox = 1, 1, lut.bbox
    else:
        # 留一圈透明像素，防止贴图边界的水色被拉伸。
        left, top = max(0, left - 1), max(0, top - 1)
        right, bottom = min(lut.width, right + 1), min(lut.height, bottom + 1)
        w, h_px = right - left, bottom - top
        west, south, east, north = lut.bbox
        ymax = math.asinh(math.tan(math.radians(north)))
        ymin = math.asinh(math.tan(math.radians(south)))

        def latitude(row: int) -> float:
            return math.degrees(math.atan(math.sinh(ymax - (ymax - ymin) * row / lut.height)))

        bbox = [west + (east - west) * left / lut.width, latitude(bottom),
                west + (east - west) * right / lut.width, latitude(top)]

    # 每个着色像素与探针共用同一三角形。每个单元的过程只存一份。
    cell_pixels: dict[int, list[int]] = {}
    pixel_cells: dict[int, int] = {}
    probe_cells_out: dict[int, list[int]] = {}
    for c, depth in hmax_cells.items():
        pixels = cell_pixels[c] = []
        for pos in range(offsets[c], offsets[c + 1]):
            y, x = divmod(pix_indices[pos], lut.width)
            pixel = (y - top) * w + x - left
            pixels.append(pixel)
            pixel_cells[pixel] = c
        if pixels:
            series = [min(65535, round(d * 100)) if MIN_FLOOD_DEPTH_M <= d < math.inf else 0
                      for d in (frame[c] for frame in hourly_depths)]
            probe_cells_out[c] = [round(depth * 100), peak_hour_cells[c], *series]

    def write_frame(filename: str, cells: Any, depths: Any) -> None:
        buf = bytearray(w * h_px)
        for c in cells:
            color = _depth_to_palette_idx(depths[c])
            for pixel in cell_pixels[c]:
                buf[pixel] = color
        with open(os.path.join(target_dir, filename), "wb") as fp:
            fp.write(_encode_indexed_png(buf, w, h_px))

    for stat, cells, frame in zip(hourly_frames, wet_by_hour, hourly_depths):
        write_frame(stat["frameFile"], cells, frame)
    write_frame("hmax.png", hmax_cells, hmax_cells)
    env_wet_cells = len(hmax_cells)
    env_area_m2 = sum(areas[c] for c in hmax_cells)
    env_nh_vol_m3 = sum(d * areas[c] for c, d in hmax_cells.items() if flags[c] & 2)
    env_bh_vol_m3 = sum(d * areas[c] for c, d in hmax_cells.items() if flags[c] & 4 and not flags[c] & 2)

    probe_payload = {
        "schemaVersion": "4.0.0",
        "taskId": tid,
        "cols": w,
        "rows": h_px,
        "projection": "mercator",
        "pixelCells": pixel_cells,
        "bbox": bbox,
        "hours": hours,
        "deductedChannel": deduct_channel,
        "wetProbeCount": len(probe_cells_out),
        "cells": probe_cells_out,
    }
    with open(os.path.join(target_dir, "probe.json"), "w", encoding="utf-8") as fp:
        fp.write(json.dumps(probe_payload, ensure_ascii=False, separators=(",", ":")))

    manifest = {
        "rasterVersion": RASTER_VERSION,
        "schemaVersion": "4.0.0",
        "taskId": tid,
        "source": engine_source,
        "totalCells": n_cells,
        "totalMeshAreaKm2": lut.meta.get("totalMeshAreaKm2", 392.55),
        "perennialChannelCells": lut.meta.get("perennialChannelCells", 7791),
        "deductedChannel": deduct_channel,
        "width": w,
        "height": h_px,
        "bbox": bbox,
        "colorStops": DEPTH_COLOR_STOPS,
        "wetCells": env_wet_cells,
        "peakWetCells": global_max_wet_cells,
        "estAreaKm2": round(env_area_m2 / 1e6, 2),
        "peakAreaKm2": round(global_peak_area_m2 / 1e6, 2),
        "peakAreaHour": peak_area_hour,
        "maxDepthM": round(global_max_depth_m, 3),
        "maxNhVolumeWm3": round(env_nh_vol_m3 / 1e4, 2),
        "maxBhVolumeWm3": round(env_bh_vol_m3 / 1e4, 2),
        "hmaxImageUrl": f"{base_url}/hmax.png",
        "probeUrl": f"{base_url}/probe.json",
        "manifestUrl": f"{base_url}/manifest.json",
        "hourlyFrames": hourly_frames,
    }
    with open(os.path.join(target_dir, "manifest.json"), "w", encoding="utf-8") as fp:
        json.dump(manifest, fp, ensure_ascii=False, separators=(",", ":"))

    return manifest


def rasterize_mech_inundation_zip(
    task_id: str,
    zip_bytes: bytes,
    deduct_channel: bool = True,
    out_dir: str | None = None,
    url_prefix: str | None = None,
) -> dict[str, Any] | None:
    """解析机理模型轻量 inundation.zip 并输出全套逐帧透明 PNG + 探针 + 统计清单。"""
    if not zip_bytes:
        return None
    lut = get_anuga_lut()
    n_cells = lut.n_cells
    frames_raw: list[Any] = []
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        names = sorted(
            n for n in zf.namelist()
            if n.endswith(".json") and "hmax" not in n.lower() and not os.path.basename(n).startswith(".")
        )
        for name in names:
            arr = json.loads(zf.read(name).decode("utf-8"))
            if isinstance(arr, dict):
                arr = arr.get("depth") or arr.get("height_c") or arr.get("values") or []
            if isinstance(arr, list) and len(arr) == n_cells:
                frames_raw.append(arr)
    if not frames_raw:
        return None
    return rasterize_hourly_depth_matrix(
        task_id=task_id,
        hourly_depths=frames_raw,
        engine_source="real-mech",
        deduct_channel=deduct_channel,
        out_dir=out_dir,
        url_prefix=url_prefix,
    )


def rasterize_ai_surface_depth_nc(
    task_id: str,
    nc_bytes: bytes,
    deduct_channel: bool = True,
    out_dir: str | None = None,
    url_prefix: str | None = None,
) -> dict[str, Any] | None:
    """解析 AI 模型压缩 surface_depth.nc 并输出全套逐帧透明 PNG + 探针 + 统计清单。"""
    if not nc_bytes:
        return None
    ds = read_hdf5_datasets(nc_bytes, wanted={"depth"})
    if "depth" not in ds:
        return None
    shape, flat_depth = ds["depth"]
    if len(shape) != 2:
        return None
    hours, n_cells = shape
    lut = get_anuga_lut()
    if n_cells != lut.n_cells:
        return None
    mv = memoryview(flat_depth)
    frames_views = [mv[hr * n_cells : (hr + 1) * n_cells] for hr in range(hours)]
    return rasterize_hourly_depth_matrix(
        task_id=task_id,
        hourly_depths=frames_views,
        engine_source="real-ai",
        deduct_channel=deduct_channel,
        out_dir=out_dir,
        url_prefix=url_prefix,
    )


def read_inundation_asset(task_id: str, filename: str) -> tuple[bytes, str]:
    """从动态缓存目录或静态预存目录读取指定任务的淹没图帧 / JSON 清单。"""
    tid = _validate_seg(task_id, "task_id")
    fname = _validate_seg(filename, "filename")
    candidates = [
        os.path.join(STATIC_INUND_ROOT, tid, fname),
        os.path.join(CACHE_FRAMES_ROOT, tid, fname),
    ]
    for path in candidates:
        if os.path.isfile(path):
            ctype = (
                "image/png"
                if fname.endswith(".png")
                else "application/json; charset=utf-8"
                if fname.endswith(".json")
                else "application/octet-stream"
            )
            with open(path, "rb") as fp:
                return fp.read(), ctype
    raise FileNotFoundError(f"未找到淹没图层资产: {tid}/{fname}")


def build_empty_inundation_frame_manifest(hours: int) -> dict[str, Any]:
    """返回符合域 5 InundationPackage 契约的标准空帧清单结构。"""
    return {
        "schemaVersion": "4.0.0",
        "totalCells": 322176,
        "bbox": ANUGA_MESH_BBOX_WGS84,
        "deductedChannel": True,
        "colorStops": DEPTH_COLOR_STOPS,
        "wetCells": 0,
        "estAreaKm2": 0.0,
        "peakAreaKm2": 0.0,
        "maxDepthM": 0.0,
        "hourlyFrames": [
            {
                "hour": h,
                "imageUrl": None,
                "wetCells": 0,
                "inundatedAreaKm2": 0.0,
                "maxDepthM": 0.0,
                "bhVolumeWm3": 0.0,
                "nhVolumeWm3": 0.0,
            }
            for h in range(hours)
        ],
    }
