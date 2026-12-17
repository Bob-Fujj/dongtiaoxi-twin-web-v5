#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""一次性构建东苕溪 322,176 二维三角网格静态像素查找表（LUT）与常年河槽底水掩膜（待办 #5）。

输入源：
1. AI 模型 `surface_depth.nc`（含 `163,688` 顶点 EPSG:4549 坐标 `x, y`、`322,176 × 3` 单元拓扑 `volumes` 及常态水深）
2. 机理模型 `FC-NORMAL-24H` 预跑缓存 `inundation.zip`（含常态枯水期 24h 水深序列）
3. `public/data/detention.geojson`（南湖滞洪区精确边界 + 北湖草荡分洪闸-庄村闸实测滞洪区范围）

输出静态底座：
- `server/assets/anuga_lut_v4.bin.zlib`：压缩二进制底座（含栅格 CSR 像素映射、单元精确面积与河槽/滞洪区标志位）
- `server/assets/anuga_lut_meta.json`：空间边界、尺寸、网格面积与常年河槽统计元数据
"""
from __future__ import annotations

import argparse
import array
import io
import json
import math
import os
import struct
import sys
import time
import zipfile
import zlib

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SERVER_DIR = os.path.dirname(SCRIPT_DIR)
WEB_V4_DIR = os.path.dirname(SERVER_DIR)
if WEB_V4_DIR not in sys.path:
    sys.path.insert(0, WEB_V4_DIR)

from server.services.hdf5_lite import read_hdf5_datasets  # noqa: E402

# 约 15 × 17 米/像素，细化窄河道和小三角形；仅在离线构建时投影一次。
LUT_WIDTH = 2240
LUT_HEIGHT = 4096

# 北湖草荡滞洪区（北湖分洪闸 119.9144,30.3483 至 庄村分洪闸 119.9378,30.3726 之间的真实蓄滞洪圩区，面积 ~5.2 km²）
BEIHU_REAL_RING: list[tuple[float, float]] = [
    (119.9110, 30.3478),
    (119.9265, 30.3475),
    (119.9405, 30.3595),
    (119.9388, 30.3732),
    (119.9215, 30.3730),
    (119.9085, 30.3595),
    (119.9110, 30.3478),
]


def epsg4549_to_wgs84(easting: float, northing: float) -> tuple[float, float]:
    """CGCS2000 / 3-degree Gauss-Kruger CM 120E (EPSG:4549) -> WGS84 (lon, lat)."""
    a = 6378137.0
    f = 1.0 / 298.257222101
    e2 = 2.0 * f - f * f
    ep2 = e2 / (1.0 - e2)
    lon0 = math.radians(120.0)
    x = easting - 500000.0
    y = northing

    mu = y / (a * (1.0 - e2 / 4.0 - 3.0 * e2 * e2 / 64.0 - 5.0 * (e2 ** 3) / 256.0))
    e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))
    phi1 = (
        mu
        + (3.0 * e1 / 2.0 - 27.0 * (e1 ** 3) / 32.0) * math.sin(2.0 * mu)
        + (21.0 * e1 * e1 / 16.0 - 55.0 * (e1 ** 4) / 32.0) * math.sin(4.0 * mu)
        + (151.0 * (e1 ** 3) / 96.0) * math.sin(6.0 * mu)
        + (1097.0 * (e1 ** 4) / 512.0) * math.sin(8.0 * mu)
    )
    sin_p = math.sin(phi1)
    cos_p = math.cos(phi1)
    tan_p = sin_p / cos_p
    t1 = tan_p * tan_p
    c1 = ep2 * cos_p * cos_p
    n1 = a / math.sqrt(1.0 - e2 * sin_p * sin_p)
    r1 = a * (1.0 - e2) / ((1.0 - e2 * sin_p * sin_p) ** 1.5)
    d = x / n1

    lat = phi1 - (n1 * tan_p / r1) * (
        d * d / 2.0
        - (5.0 + 3.0 * t1 + 10.0 * c1 - 4.0 * c1 * c1 - 9.0 * ep2) * (d ** 4) / 24.0
        + (61.0 + 90.0 * t1 + 298.0 * c1 + 45.0 * t1 * t1 - 252.0 * ep2 - 3.0 * c1 * c1) * (d ** 6) / 720.0
    )
    lon = lon0 + (
        d
        - (1.0 + 2.0 * t1 + c1) * (d ** 3) / 6.0
        + (5.0 - 2.0 * c1 + 28.0 * t1 - 3.0 * c1 * c1 + 8.0 * ep2 + 24.0 * t1 * t1) * (d ** 5) / 120.0
    ) / cos_p
    return math.degrees(lon), math.degrees(lat)


def pt_in_ring(lon: float, lat: float, ring: list[Any]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > lat) != (yj > lat)) and (lon < (xj - xi) * (lat - yi) / (yj - yi + 1e-15) + xi):
            inside = not inside
        j = i
    return inside


def pt_in_geojson_geom(lon: float, lat: float, geom: dict[str, Any]) -> bool:
    gtype = geom.get("type")
    coords = geom.get("coordinates") or []
    if gtype == "Polygon":
        if not pt_in_ring(lon, lat, coords[0]):
            return False
        return not any(pt_in_ring(lon, lat, h) for h in coords[1:])
    if gtype == "MultiPolygon":
        for poly in coords:
            if pt_in_ring(lon, lat, poly[0]) and not any(pt_in_ring(lon, lat, h) for h in poly[1:]):
                return True
    return False


def build_lut(nc_path: str, mech_zip_path: str | None = None) -> None:
    t0 = time.monotonic()
    with open(nc_path, "rb") as f:
        nc_bytes = f.read()

    ds = read_hdf5_datasets(nc_bytes, wanted={"x", "y", "volumes", "depth"})
    _, x_arr = ds["x"]
    _, y_arr = ds["y"]
    (n_cells, n_verts_per), vol_arr = ds["volumes"]
    (ai_hours, _), ai_depth = ds["depth"]
    assert n_verts_per == 3, f"Expected triangular mesh, got {n_verts_per}"
    n_pts = len(x_arr)
    print(f"[1/4] 已解码 NetCDF 网格: {n_pts} 顶点, {n_cells} 三角单元, AI 常态帧 {ai_hours}h")

    vx = [0.0] * n_pts
    vy = [0.0] * n_pts
    for i in range(n_pts):
        vx[i], vy[i] = epsg4549_to_wgs84(x_arr[i], y_arr[i])

    west, east = min(vx), max(vx)
    south, north = min(vy), max(vy)
    span_lon = east - west
    # MapLibre 的四角贴图沿 Web Mercator Y 线性插值，不能直接按纬度等分。
    merc_y = [math.asinh(math.tan(math.radians(lat))) for lat in vy]
    top = max(merc_y)
    span_y = top - min(merc_y)
    bbox = [round(west, 6), round(south, 6), round(east, 6), round(north, 6)]

    # 1. 计算精确单元面积、质心与南北湖归属
    det_path = os.path.join(WEB_V4_DIR, "public", "data", "detention.geojson")
    nh_geom = None
    nh_bbox = (999.0, 999.0, -999.0, -999.0)
    if os.path.exists(det_path):
        with open(det_path, encoding="utf-8") as f:
            det_fc = json.load(f)
        for feat in det_fc.get("features", []):
            if "南湖" in str((feat.get("properties") or {}).get("name", "")):
                nh_geom = feat["geometry"]
                lons, lats = [], []

                def _col(c: Any) -> None:
                    if isinstance(c[0], (int, float)):
                        lons.append(c[0])
                        lats.append(c[1])
                    else:
                        for sub in c:
                            _col(sub)

                _col(nh_geom["coordinates"])
                nh_bbox = (min(lons), min(lats), max(lons), max(lats))

    bh_bbox = (
        min(p[0] for p in BEIHU_REAL_RING),
        min(p[1] for p in BEIHU_REAL_RING),
        max(p[0] for p in BEIHU_REAL_RING),
        max(p[1] for p in BEIHU_REAL_RING),
    )

    cell_area_m2 = array.array("f", [0.0] * n_cells)
    cell_flags = bytearray(n_cells)  # bit0: channel, bit1: NH, bit2: BH
    nh_cells = 0
    bh_cells = 0

    # 同时完成栅格重心坐标光栅化 pixel_to_cell: int32[W * H]
    pixel_to_cell = array.array("i", [-1] * (LUT_WIDTH * LUT_HEIGHT))
    scale_x = LUT_WIDTH / span_lon
    scale_y = LUT_HEIGHT / span_y

    for c in range(n_cells):
        i0 = vol_arr[3 * c]
        i1 = vol_arr[3 * c + 1]
        i2 = vol_arr[3 * c + 2]

        # 精确投影平面面积 (m²)
        x0, y0 = x_arr[i0], y_arr[i0]
        x1, y1 = x_arr[i1], y_arr[i1]
        x2, y2 = x_arr[i2], y_arr[i2]
        cell_area_m2[c] = 0.5 * abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0))

        lon0, lat0 = vx[i0], vy[i0]
        lon1, lat1 = vx[i1], vy[i1]
        lon2, lat2 = vx[i2], vy[i2]
        clon = (lon0 + lon1 + lon2) / 3.0
        clat = (lat0 + lat1 + lat2) / 3.0

        flag = 0
        if nh_geom and nh_bbox[0] <= clon <= nh_bbox[2] and nh_bbox[1] <= clat <= nh_bbox[3]:
            if pt_in_geojson_geom(clon, clat, nh_geom):
                flag |= 0x02
                nh_cells += 1
        if bh_bbox[0] <= clon <= bh_bbox[2] and bh_bbox[1] <= clat <= bh_bbox[3]:
            if pt_in_ring(clon, clat, BEIHU_REAL_RING):
                flag |= 0x04
                bh_cells += 1
        cell_flags[c] = flag

        # 映射至 [0..W, 0..H] 浮点像素系并执行包围盒重心光栅化
        px0 = (lon0 - west) * scale_x
        py0 = (top - merc_y[i0]) * scale_y
        px1 = (lon1 - west) * scale_x
        py1 = (top - merc_y[i1]) * scale_y
        px2 = (lon2 - west) * scale_x
        py2 = (top - merc_y[i2]) * scale_y

        ix_min = max(0, int(min(px0, px1, px2)))
        ix_max = min(LUT_WIDTH - 1, int(max(px0, px1, px2)))
        iy_min = max(0, int(min(py0, py1, py2)))
        iy_max = min(LUT_HEIGHT - 1, int(max(py0, py1, py2)))
        if ix_min > ix_max or iy_min > iy_max:
            continue

        denom = (py1 - py2) * (px0 - px2) + (px2 - px1) * (py0 - py2)
        if abs(denom) < 1e-12:
            continue
        inv_d = 1.0 / denom

        for iy in range(iy_min, iy_max + 1):
             sample_y = iy + 0.5
             dy2 = sample_y - py2
             row_off = iy * LUT_WIDTH
             for ix in range(ix_min, ix_max + 1):
                 sample_x = ix + 0.5
                 dx2 = sample_x - px2
                 w0 = ((py1 - py2) * dx2 + (px2 - px1) * dy2) * inv_d
                 if w0 < -1e-6:
                     continue
                 w1 = ((py2 - py0) * dx2 + (px0 - px2) * dy2) * inv_d
                 if w1 < -1e-6:
                     continue
                 if w0 + w1 <= 1.000001:
                     pixel_to_cell[row_off + ix] = c

    covered_pixels = sum(1 for v in pixel_to_cell if v >= 0)
    print(
        f"[2/4] 完成 {LUT_WIDTH}×{LUT_HEIGHT} 光栅映射: 有效网格像素 {covered_pixels} "
        f"(南湖 {nh_cells} 格={sum(cell_area_m2[c] for c in range(n_cells) if cell_flags[c] & 2)/1e6:.2f}km², "
        f"北湖 {bh_cells} 格={sum(cell_area_m2[c] for c in range(n_cells) if cell_flags[c] & 4)/1e6:.2f}km²)"
    )

    # 2. 提取常年河槽底水掩膜（FC-NORMAL-24H AI + 机理双通道常态湿单元并集）
    base_depth = array.array("f", [0.0] * n_cells)
    for h in range(ai_hours):
        off = h * n_cells
        for c in range(n_cells):
            v = ai_depth[off + c]
            if v > base_depth[c]:
                base_depth[c] = v

    if mech_zip_path and os.path.exists(mech_zip_path):
        with zipfile.ZipFile(mech_zip_path, "r") as zf:
            jnames = sorted(
                n for n in zf.namelist()
                if n.endswith(".json") and "hmax" not in n.lower() and not os.path.basename(n).startswith(".")
            )
            for name in jnames:
                arr = json.loads(zf.read(name).decode("utf-8"))
                if isinstance(arr, list) and len(arr) == n_cells:
                    for c, v in enumerate(arr):
                        if v > base_depth[c]:
                            base_depth[c] = float(v)

    channel_cells = 0
    for c in range(n_cells):
        if base_depth[c] > 0.05:
            cell_flags[c] |= 0x01
            channel_cells += 1

    channel_area_km2 = sum(cell_area_m2[c] for c in range(n_cells) if cell_flags[c] & 1) / 1e6
    print(f"[3/4] 已标定常年河湖底水掩膜: {channel_cells} 单元 ({channel_area_km2:.2f} km²)")

    # 3. 倒排构建 CSR 快速前向涂色索引 (cell -> pixels)
    buckets: list[list[int]] = [[] for _ in range(n_cells)]
    for pidx, cid in enumerate(pixel_to_cell):
        if cid >= 0:
            buckets[cid].append(pidx)

    cell_pix_offsets = array.array("I", [0] * (n_cells + 1))
    flat_pixels: list[int] = []
    running = 0
    for c in range(n_cells):
        cell_pix_offsets[c] = running
        b = buckets[c]
        if b:
            flat_pixels.extend(b)
            running += len(b)
    cell_pix_offsets[n_cells] = running
    cell_pix_indices = array.array("I", flat_pixels)

    # 4. 打包写入 server/assets/anuga_lut_v4.bin.zlib 与 anuga_lut_meta.json
    assets_dir = os.path.join(SERVER_DIR, "assets")
    os.makedirs(assets_dir, exist_ok=True)

    meta = {
        "schemaVersion": "4.0.0",
        "width": LUT_WIDTH,
        "height": LUT_HEIGHT,
        "projection": "mercator",
        "nCells": n_cells,
        "nVertices": n_pts,
        "coveredPixels": covered_pixels,
        "bbox": bbox,
        "totalMeshAreaKm2": round(sum(cell_area_m2) / 1e6, 2),
        "perennialChannelCells": channel_cells,
        "perennialChannelAreaKm2": round(channel_area_km2, 2),
        "nhCells": nh_cells,
        "nhAreaKm2": round(sum(cell_area_m2[c] for c in range(n_cells) if cell_flags[c] & 2) / 1e6, 2),
        "bhCells": bh_cells,
        "bhAreaKm2": round(sum(cell_area_m2[c] for c in range(n_cells) if cell_flags[c] & 4) / 1e6, 2),
    }

    meta_bytes = json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    out_buf = io.BytesIO()
    out_buf.write(b"DTXLUT05")
    out_buf.write(struct.pack("<I", len(meta_bytes)))
    out_buf.write(meta_bytes)
    # 保证 4 字节对齐
    pad = (4 - (out_buf.tell() % 4)) % 4
    if pad:
        out_buf.write(b"\x00" * pad)

    out_buf.write(cell_area_m2.tobytes())       # float32 * n_cells
    out_buf.write(bytes(cell_flags))            # uint8 * n_cells (322176 is divisible by 4!)
    out_buf.write(base_depth.tobytes())         # float32 * n_cells
    out_buf.write(cell_pix_offsets.tobytes())   # uint32 * (n_cells + 1)
    out_buf.write(cell_pix_indices.tobytes())   # uint32 * covered_pixels

    raw_blob = out_buf.getvalue()
    comp_blob = zlib.compress(raw_blob, level=6)

    lut_path = os.path.join(assets_dir, "anuga_lut_v4.bin.zlib")
    meta_path = os.path.join(assets_dir, "anuga_lut_meta.json")
    with open(lut_path, "wb") as f:
        f.write(comp_blob)
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    dt = time.monotonic() - t0
    print(
        f"[4/4] 静态底座构建完成 ({dt:.1f}s): {lut_path} "
        f"(原始 {len(raw_blob)/1024/1024:.2f} MB -> 压缩 {len(comp_blob)/1024/1024:.2f} MB)"
    )


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--nc", default="/tmp/sample_surface_depth.nc", help="AI surface_depth.nc 样本文件路径")
    ap.add_argument(
        "--mech-zip",
        default=os.path.join(SERVER_DIR, "cache", "inundation_zips", "cc3f711cfca042d9b5d8f643b8f79710.zip"),
        help="机理常态 inundation.zip 路径",
    )
    args = ap.parse_args()
    build_lut(args.nc, args.mech_zip)
