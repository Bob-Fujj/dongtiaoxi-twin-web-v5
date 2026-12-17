#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""构建东苕溪数字孪生平台 V4 五大统一数据域静态标准数据包（public/data/v4/）。

输入源：
1. web-v4/server/cache/zj_slt_raw_latest.json（单次省水利厅抓取缓存；若无则回退读取旧 realtime.json）
2. web-v4/public/data/stations.json & basin.geojson & rain_now.json
3. 真实模型/indexed_forecast.zip（含 grid_centers.shp/.dbf 5508雨格坐标与 24h/48h/72h 官方网格预报）

输出目录（web-v4/public/data/v4/）：
- station_registry.json       域1：权威站点主数据、五源编码映射字典、特征水位、Z-Q 曲线参数
- rain_stations.json          域1：流域内 372 个雨量测站空间坐标与归属分区
- rain_grid_meta.json         域1：dongtiaoxi_001deg_v1 (81×68=5508) 网格空间元数据与流域掩膜
- realtime_snapshot.json      域2：统一编码与带 source 溯源标签的准实时水雨工情监测流
- forecasts/index.json        域3：未来气象预报流目录（默认启动源 FC-NORMAL-24H）
- forecasts/FC-*.json         域3：常态24h外延包 + 官方 24h/48h/72h 5508格点降雨预报包
- historical/index.json       域4：历史典型洪水独立归档目录（彻底脱离默认实时主线）
- historical/HIS-*.json       域4：白海豚/99梅雨/菲特/利奇马/烟花 5 场独立归档包
"""
from __future__ import annotations

import json
import math
import os
import struct
import zipfile
from datetime import datetime, timezone, timedelta
from typing import Any

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER_DIR = os.path.dirname(HERE)
WEB_V4_DIR = os.path.dirname(SERVER_DIR)
ROOT_DIR = os.path.dirname(WEB_V4_DIR)

PUBLIC_DATA = os.path.join(WEB_V4_DIR, "public", "data")
V4_DATA = os.path.join(PUBLIC_DATA, "v4")
CACHE_RAW = os.path.join(SERVER_DIR, "cache", "zj_slt_raw_latest.json")
INDEXED_ZIP = os.path.join(ROOT_DIR, "真实模型", "indexed_forecast.zip")

CST = timezone(timedelta(hours=8))

SUBBASIN_CENTERS: dict[str, tuple[float, float]] = {
    "QS": (119.70, 30.22),   # 南苕溪·青山
    "STZ": (119.68, 30.35),  # 中苕溪·水涛庄
    "SL": (119.74, 30.44),   # 北苕溪·四岭
    "PL": (120.02, 30.52),   # 中下游平原区间
}
SUBBASIN_ORDER = ["QS", "STZ", "SL", "PL"]


def num(val: Any) -> float | None:
    try:
        if val in (None, "", "-"):
            return None
        f = float(val)
        return round(f, 4) if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def dump_json(path: str, obj: Any, pretty: bool = False) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        if pretty:
            json.dump(obj, f, ensure_ascii=False, indent=2)
        else:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    kb = os.path.getsize(path) / 1024.0
    rel = os.path.relpath(path, WEB_V4_DIR)
    print(f"  [写出] {rel:<46s} {kb:8.1f} KB")


def point_in_ring(lon: float, lat: float, ring: list[list[float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > lat) != (yj > lat)) and (lon < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def nearest_subbasin(lon: float, lat: float) -> tuple[str, list[float]]:
    weights: list[float] = []
    for sb in SUBBASIN_ORDER:
        cx, cy = SUBBASIN_CENTERS[sb]
        d2 = (lon - cx) ** 2 + (lat - cy) ** 2 + 0.0025
        weights.append(1.0 / d2)
    s = sum(weights) or 1.0
    norm = [round(w / s, 4) for w in weights]
    best_idx = max(range(len(SUBBASIN_ORDER)), key=lambda i: norm[i])
    return SUBBASIN_ORDER[best_idx], norm


def eval_zq_flow(level: float | None, zq: dict[str, Any] | None) -> float | None:
    if level is None or not zq:
        return None
    z0 = float(zq["z0"])
    a = float(zq["a"])
    b = float(zq["b"])
    min_q = float(zq.get("baseflowM3s", 3.5))
    if a <= 0 or b <= 0:
        return min_q
    if level <= z0:
        # 枯水期低水位平滑过渡至常态生态基流，避免干流出现 0 m³/s 失真
        ratio = max(0.25, min(1.0, level / max(0.5, z0)))
        return round(min_q * ratio, 2)
    q = min_q + ((level - z0) / a) ** (1.0 / b)
    return round(max(min_q, q), 2)


# ---------------------------------------------------------------------------
# 1. 构建统一权威站点注册表 (station_registry.json & rain_stations.json)
# ---------------------------------------------------------------------------
CORE_NODE_SPECS: list[dict[str, Any]] = [
    # 四大水库
    {
        "stationId": "QS", "name": "青山水库", "category": "reservoir", "isCoreNode": True,
        "river": "南苕溪", "subbasin": "QS", "county": "临安区", "lon": 119.7817, "lat": 30.2372,
        "thresholds": {"floodLimit": 25.0, "normal": 23.16, "warn": 30.5, "guar": 32.8},
        "reservoirSpec": {"totalCapacityWm3": 21500, "surfaceAreaM2": 9500000, "maxDischargeM3s": 300},
        "aliases": {
            "nodeKey": "QS", "legacyCode": "qingshan", "platformCode": "63000600",
            "waterNowKey": "QS_RSV", "mechModelKey": "qingshan", "aiModelKey": "qingshan",
        },
        "modelCoverage": {"mech": "input+m3_output", "ai": "input_only"},
    },
    {
        "stationId": "STZ", "name": "水涛庄水库", "category": "reservoir", "isCoreNode": True,
        "river": "中苕溪", "subbasin": "STZ", "county": "临安区", "lon": 119.6710, "lat": 30.3510,
        "thresholds": {"floodLimit": 141.17, "normal": 143.0, "warn": 145.0, "guar": 147.8},
        "reservoirSpec": {"totalCapacityWm3": 3060, "surfaceAreaM2": 900000, "maxDischargeM3s": 120},
        "aliases": {
            "nodeKey": "STZ", "legacyCode": "shuitao", "platformCode": "63002550",
            "mechModelKey": "shuitaozhuang", "aiModelKey": "shuitaozhuang",
        },
        "modelCoverage": {"mech": "input+m3_output", "ai": "input_only"},
    },
    {
        "stationId": "SL", "name": "四岭水库", "category": "reservoir", "isCoreNode": True,
        "river": "北苕溪", "subbasin": "SL", "county": "余杭区", "lon": 119.7760, "lat": 30.4150,
        "thresholds": {"floodLimit": 72.21, "normal": 73.69, "warn": 75.5, "guar": 78.0},
        "reservoirSpec": {"totalCapacityWm3": 2868, "surfaceAreaM2": 800000, "maxDischargeM3s": 150},
        "aliases": {
            "nodeKey": "SL", "legacyCode": "siling", "platformCode": "63003100",
            "waterNowKey": "SL_RSV", "mechModelKey": "siling", "aiModelKey": "siling",
        },
        "modelCoverage": {"mech": "input+m3_output", "ai": "input_only"},
    },
    {
        "stationId": "DHK", "name": "对河口水库", "category": "reservoir", "isCoreNode": True,
        "river": "西险支流/德清区间", "subbasin": "SL", "county": "德清县", "lon": 119.8690, "lat": 30.5780,
        "thresholds": {"floodLimit": 50.2, "normal": 52.0, "warn": 53.5, "guar": 55.8},
        "reservoirSpec": {"totalCapacityWm3": 11600, "surfaceAreaM2": 2800000, "maxDischargeM3s": 160},
        "aliases": {
            "nodeKey": "DHK", "legacyCode": "duihekou", "platformCode": "63003200",
        },
        "modelCoverage": {"mech": "local-derived", "ai": "local-derived"},
    },
    # 控制断面
    {
        "stationId": "PY", "name": "瓶窑站", "category": "section", "isCoreNode": True,
        "river": "东苕溪干流", "subbasin": "PL", "county": "余杭区", "lon": 119.9661, "lat": 30.3980,
        "thresholds": {"warn": 5.66, "guar": 6.66, "histMaxLevel": 7.69, "histMaxFlow": 795.0},
        "zqCurve": {"type": "power", "z0": 1.92, "a": 0.0658, "b": 0.7, "baseflowM3s": 10.5, "calibrated": False},
        "aliases": {
            "nodeKey": "PY", "legacyCode": "63001200", "platformCode": "63001200",
            "waterNowKey": "PY_SEC", "mechModelKey": "瓶窑", "aiModelKey": "瓶窑",
        },
        "modelCoverage": {"mech": "real-mech", "ai": "real-ai"},
    },
    {
        "stationId": "YH", "name": "余杭站", "category": "section", "isCoreNode": True,
        "river": "南苕溪", "subbasin": "QS", "county": "余杭区", "lon": 119.9257, "lat": 30.2759,
        "thresholds": {"warn": 7.16, "guar": 8.66, "histMaxLevel": 9.37},
        "zqCurve": {"type": "power", "z0": 3.20, "a": 0.0860, "b": 0.7, "baseflowM3s": 6.5, "calibrated": False},
        "aliases": {
            "nodeKey": "YH", "legacyCode": "63001000", "platformCode": "63001000",
            "waterNowKey": "YH_STA", "mechModelKey": "余杭", "aiModelKey": "余杭",
        },
        "modelCoverage": {"mech": "real-mech", "ai": "real-ai"},
    },
    {
        "stationId": "CL", "name": "长乐站", "category": "section", "isCoreNode": True,
        "river": "中苕溪", "subbasin": "STZ", "county": "余杭区", "lon": 119.8488, "lat": 30.3365,
        "thresholds": {"warn": 7.00, "guar": 8.00},
        "zqCurve": {"type": "power", "z0": 3.65, "a": 0.0820, "b": 0.7, "calibrated": False},
        "aliases": {
            "nodeKey": "CL", "legacyCode": "63002600", "platformCode": "63002600",
            "mechModelKey": "长乐", "aiModelKey": "长乐",
        },
        "modelCoverage": {"mech": "real-mech", "ai": "real-ai"},
    },
    {
        "stationId": "PB", "name": "潘板站", "category": "section", "isCoreNode": True,
        "river": "北苕溪", "subbasin": "SL", "county": "余杭区", "lon": 119.8724, "lat": 30.3877,
        "thresholds": {"warn": 8.00, "guar": 9.00},
        "zqCurve": {"type": "power", "z0": 3.85, "a": 0.0880, "b": 0.7, "calibrated": False},
        "aliases": {
            "nodeKey": "PB", "legacyCode": "63023990", "platformCode": "63023990",
            "mechModelKey": "潘板", "aiModelKey": "潘板",
        },
        "modelCoverage": {"mech": "real-mech", "ai": "real-ai"},
    },
    {
        "stationId": "HJ", "name": "何家陡门站", "category": "section", "isCoreNode": True,
        "river": "三苕汇口", "subbasin": "PL", "county": "余杭区", "lon": 119.9478, "lat": 30.3435,
        "thresholds": {"warn": 5.80, "guar": 6.80},
        "zqCurve": {"type": "power", "z0": 1.50, "a": 0.0680, "b": 0.7, "calibrated": False},
        "aliases": {
            "nodeKey": "HJ", "legacyCode": "20220113", "platformCode": "63001100",
            "aiModelKey": "何家陡门",
        },
        "modelCoverage": {"mech": "mesh-derived", "ai": "real-ai"},
    },
    {
        "stationId": "WJB", "name": "汪家埠站", "category": "section", "isCoreNode": True,
        "river": "南苕溪上游", "subbasin": "QS", "county": "余杭区", "lon": 119.8765, "lat": 30.2605,
        "thresholds": {"warn": 7.80, "guar": 9.00},
        "zqCurve": {"type": "power", "z0": 3.80, "a": 0.0850, "b": 0.7, "calibrated": False},
        "aliases": {
            "nodeKey": "WJB", "legacyCode": "20191011", "platformCode": "6301AK58",
        },
        "modelCoverage": {"mech": "local-derived", "ai": "local-derived"},
    },
    {
        "stationId": "DQJ", "name": "德清交界口", "category": "section", "isCoreNode": True,
        "river": "东苕溪干流·余德交界", "subbasin": "PL", "county": "德清县", "lon": 120.0607, "lat": 30.4830,
        "thresholds": {"warn": 4.60, "guar": 5.60},
        "zqCurve": {"type": "power", "z0": 1.20, "a": 0.0580, "b": 0.7, "calibrated": False},
        "aliases": {
            "nodeKey": "DQJ", "legacyCode": "3483", "platformCode": "63001300",
        },
        "modelCoverage": {"mech": "mesh-derived", "ai": "mesh-derived"},
    },
    {
        "stationId": "OUT", "name": "杭长桥出口", "category": "section", "isCoreNode": True,
        "river": "导流港·流域出口", "subbasin": "PL", "county": "吴兴区", "lon": 120.0740, "lat": 30.8640,
        "thresholds": {"warn": 2.66, "guar": 3.16},
        "zqCurve": {"type": "power", "z0": 1.10, "a": 0.0520, "b": 0.7, "baseflowM3s": 12.0, "calibrated": False},
        "aliases": {
            "nodeKey": "OUT", "legacyCode": "OUT", "platformCode": "63002400",
        },
        "modelCoverage": {"mech": "mesh-derived", "ai": "mesh-derived"},
    },
    # 五座核心可控闸门与两大滞洪区
    {
        "stationId": "BH", "name": "北湖分洪闸", "category": "gate_detention", "isCoreNode": True,
        "river": "东苕溪·北湖滞洪区", "subbasin": "PL", "county": "余杭区", "lon": 119.9560, "lat": 30.3820,
        "thresholds": {"warn": 6.30, "guar": 6.66},
        "gateSpec": {
            "controllableInMech": True, "holes": 6, "maxOpeningM": 4.5, "maxDischargeM3s": 525,
            "detentionName": "北湖滞洪区", "detentionAreaKm2": 5.30, "detentionCapacityWm3": 2050,
            "triggerPyLevelM": 6.66, "detentionPlatformCode": "63002701",
        },
        "aliases": {
            "nodeKey": "BH", "legacyCode": "BH", "hydroLegacyCode": "63002700",
            "platformCode": "63002700", "mechModelKey": "BH",
        },
        "modelCoverage": {"mech": "real-mech+mesh-derived", "ai": "mesh-derived"},
    },
    {
        "stationId": "NH", "name": "南湖分洪闸", "category": "gate_detention", "isCoreNode": True,
        "river": "南苕溪·南湖滞洪区", "subbasin": "QS", "county": "余杭区", "lon": 119.9040, "lat": 30.2680,
        "thresholds": {"warn": 6.70, "guar": 7.40},
        "gateSpec": {
            "controllableInMech": True, "holes": 3, "maxOpeningM": 3.5, "maxDischargeM3s": 180,
            "detentionName": "南湖滞洪区", "detentionAreaKm2": 4.96, "detentionCapacityWm3": 2413,
            "triggerYhLevelM": 7.40, "detentionPlatformCode": "63002501",
        },
        "aliases": {
            "nodeKey": "NH", "legacyCode": "NH", "platformCode": "63002500", "mechModelKey": "NH",
        },
        "modelCoverage": {"mech": "real-mech+mesh-derived", "ai": "mesh-derived"},
    },
    {
        "stationId": "ZC", "name": "庄村分洪闸", "category": "gate", "isCoreNode": True,
        "river": "北苕溪·北湖西口", "subbasin": "SL", "county": "余杭区", "lon": 119.9369, "lat": 30.3734,
        "thresholds": {"warn": 6.20, "guar": 7.20},
        "zqCurve": {"type": "power", "z0": 2.10, "a": 0.0720, "b": 0.7, "calibrated": False},
        "gateSpec": {"controllableInMech": True, "holes": 3, "maxOpeningM": 3.5, "maxDischargeM3s": 150},
        "aliases": {
            "nodeKey": "ZC", "legacyCode": "ZC", "hydroLegacyCode": "63002705",
            "platformCode": "63002705", "mechModelKey": "ZC",
        },
        "modelCoverage": {"mech": "real-mech", "ai": "local-derived"},
    },
    {
        "stationId": "DQ", "name": "德清大闸", "category": "gate", "isCoreNode": True,
        "river": "导流港·东泄口门", "subbasin": "PL", "county": "德清县", "lon": 120.0781, "lat": 30.5451,
        "thresholds": {"warn": 3.60, "guar": 4.50},
        "zqCurve": {"type": "power", "z0": 1.35, "a": 0.0550, "b": 0.7, "baseflowM3s": 10.0, "calibrated": False},
        "gateSpec": {"controllableInMech": True, "holes": 12, "maxOpeningM": 4.0, "maxDischargeM3s": 420},
        "aliases": {
            "nodeKey": "DQ", "legacyCode": "30400169", "platformCode": "63302300",
            "waterNowKey": "DQ_SLU", "mechModelKey": "30400169",
        },
        "modelCoverage": {"mech": "real-mech+mesh-derived", "ai": "mesh-derived"},
    },
    {
        "stationId": "LS", "name": "洛舍大闸", "category": "gate", "isCoreNode": False,
        "river": "东苕溪中游·洛舍漾口门", "subbasin": "PL", "county": "德清县", "lon": 120.0385, "lat": 30.5920,
        "thresholds": {"warn": 3.50, "guar": 4.30},
        "gateSpec": {"controllableInMech": True, "holes": 5, "maxOpeningM": 3.5, "maxDischargeM3s": 180},
        "aliases": {
            "legacyCode": "30400170", "platformCode": "6331EC03", "mechModelKey": "30400170",
        },
        "modelCoverage": {"mech": "real-mech", "ai": "local-derived"},
    },
]

SECONDARY_GATE_MAP: dict[str, tuple[str, str | None]] = {
    "30400158": ("GT_XX", "6300EC20"),   # 湘溪闸站 -> 湘溪港
    "30400159": ("GT_BZQ", None),        # 八字桥闸
    "30400160": ("GT_WL", "63003185"),   # 五龙闸
    "30400161": ("GT_SB", "6301EC15"),   # 上柏闸 -> 上柏湘溪桥
    "30400164": ("GT_HTQ", None),        # 横塘桥闸
    "30400165": ("GT_XF", "63028100"),   # 新丰闸站 -> 新丰桥（下）
    "30400166": ("GT_WYB", "6301EC09"),  # 万堰坝闸 -> 万堰坝
    "30400171": ("GT_PDS", None),        # 蒲墩山闸
    "30400172": ("GT_SDN", "6301EC30"),  # 山东弄闸
}


def build_station_registry_and_rain_stations() -> tuple[dict[str, Any], list[dict[str, Any]]]:
    with open(os.path.join(PUBLIC_DATA, "stations.json"), encoding="utf-8") as f:
        st_fc = json.load(f)

    # 用 stations.json 的精确经纬度回填
    by_legacy: dict[str, dict[str, Any]] = {}
    rain_stations: list[dict[str, Any]] = []
    for feat in st_fc.get("features", []):
        p = feat.get("properties", {})
        code = str(p.get("code", "")).strip()
        if p.get("type") == "rain":
            lon, lat = float(p["lon"]), float(p["lat"])
            sb, _ = nearest_subbasin(lon, lat)
            rain_stations.append({
                "stationId": f"RN_{code}",
                "platformCode": code,
                "name": p.get("name", code),
                "county": p.get("county", ""),
                "subbasin": sb,
                "lon": round(lon, 5),
                "lat": round(lat, 5),
            })
        else:
            by_legacy[code] = p

    stations: list[dict[str, Any]] = []
    alias_lookup: dict[str, str] = {}

    def reg_alias(key: Any, sid: str) -> None:
        if key is None:
            return
        s = str(key).strip()
        if s:
            alias_lookup[s] = sid

    for spec in CORE_NODE_SPECS:
        item = json.loads(json.dumps(spec))
        sid = item["stationId"]
        leg = item["aliases"].get("legacyCode")
        if leg and leg in by_legacy:
            raw_p = by_legacy[leg]
            item["lon"] = round(float(raw_p.get("lon", item["lon"])), 5)
            item["lat"] = round(float(raw_p.get("lat", item["lat"])), 5)
            if raw_p.get("county"):
                item["county"] = raw_p["county"]
            if raw_p.get("platform_code") and not item["aliases"].get("platformCode"):
                item["aliases"]["platformCode"] = raw_p["platform_code"]

        reg_alias(sid, sid)
        reg_alias(item["name"], sid)
        reg_alias(item["name"].replace("站", "").replace("水库", "").replace("分洪闸", ""), sid)
        for v in item["aliases"].values():
            reg_alias(v, sid)
        stations.append(item)

    # 补充其余 9 座沿线闸站
    for leg_code, (sid, mapped_pcode) in SECONDARY_GATE_MAP.items():
        raw_p = by_legacy.get(leg_code)
        if not raw_p:
            continue
        lon, lat = round(float(raw_p["lon"]), 5), round(float(raw_p["lat"]), 5)
        sb, _ = nearest_subbasin(lon, lat)
        pcode = raw_p.get("platform_code") or mapped_pcode
        item = {
            "stationId": sid,
            "name": raw_p["name"],
            "category": "gate",
            "isCoreNode": False,
            "river": raw_p.get("river", "东苕溪沿线"),
            "subbasin": sb,
            "county": raw_p.get("county", ""),
            "lon": lon,
            "lat": lat,
            "thresholds": {"warn": num(raw_p.get("warn")), "guar": num(raw_p.get("guar"))},
            "gateSpec": {"controllableInMech": False},
            "aliases": {"legacyCode": leg_code, **({"platformCode": pcode} if pcode else {})},
            "modelCoverage": {"mech": "not-modeled", "ai": "not-modeled"},
        }
        reg_alias(sid, sid)
        reg_alias(item["name"], sid)
        reg_alias(leg_code, sid)
        if pcode:
            reg_alias(pcode, sid)
        stations.append(item)

    now_str = datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S")
    registry = {
        "schemaVersion": "4.0.0",
        "generatedAt": now_str,
        "elevationDatum": {
            "current": "1985国家高程基准（暂按省水情网特征水位一致基准）",
            "datumOffsetM": 0.0,
            "pendingConfirmation": "待水科院最终确认二维网格 elevation_c 是否存在吴淞基面差值",
        },
        "coreNodeIds": [s["stationId"] for s in CORE_NODE_SPECS if s["isCoreNode"]],
        "mechControllableGateIds": ["BH", "NH", "ZC", "DQ", "LS"],
        "stationCount": len(stations),
        "rainStationCount": len(rain_stations),
        "stations": stations,
        "aliasLookup": alias_lookup,
    }
    return registry, rain_stations


# ---------------------------------------------------------------------------
# 2. 构建 81×68=5508 标准降雨网格元数据 (rain_grid_meta.json)
# ---------------------------------------------------------------------------
def build_rain_grid_meta() -> dict[str, Any]:
    with open(os.path.join(PUBLIC_DATA, "basin.geojson"), encoding="utf-8") as f:
        basin_fc = json.load(f)
    basin_ring = basin_fc["features"][0]["geometry"]["coordinates"][0]

    pts: list[tuple[float, float]] = []
    if os.path.exists(INDEXED_ZIP):
        with zipfile.ZipFile(INDEXED_ZIP) as zf:
            shp = zf.read("indexed_forecast/grid/grid_centers.shp")
            pos = 100
            while pos < len(shp):
                _, content_len = struct.unpack(">2i", shp[pos:pos + 8])
                pos += 8
                _, x, y = struct.unpack("<idd", shp[pos:pos + 20])
                pts.append((round(x, 6), round(y, 6)))
                pos += content_len * 2
    else:
        for r in range(81):
            lat = round(30.895 - r * 0.01, 6)
            for c in range(68):
                lon = round(119.465 + c * 0.01, 6)
                pts.append((lon, lat))

    assert len(pts) == 5508, f"Expected 5508 grid centers, got {len(pts)}"

    in_basin_indices: list[int] = []
    cell_zone_idx: list[int] = []
    zone_counts = {sb: 0 for sb in SUBBASIN_ORDER}
    zone_in_basin_indices: dict[str, list[int]] = {sb: [] for sb in SUBBASIN_ORDER}

    for idx, (lon, lat) in enumerate(pts):
        sb, _ = nearest_subbasin(lon, lat)
        z_i = SUBBASIN_ORDER.index(sb)
        cell_zone_idx.append(z_i)
        zone_counts[sb] += 1
        if point_in_ring(lon, lat, basin_ring):
            in_basin_indices.append(idx)
            zone_in_basin_indices[sb].append(idx)

    return {
        "schemaVersion": "4.0.0",
        "gridId": "dongtiaoxi_001deg_v1",
        "crs": "EPSG:4326",
        "rows": 81,
        "cols": 68,
        "cellCount": 5508,
        "originLon": 119.465,
        "originLat": 30.895,
        "dLon": 0.01,
        "dLat": -0.01,
        "cellSizeDeg": 0.01,
        "bbox": [119.46, 30.09, 120.14, 30.90],
        "subbasinOrder": SUBBASIN_ORDER,
        "subbasinCenters": {k: list(v) for k, v in SUBBASIN_CENTERS.items()},
        "inBasinCellCount": len(in_basin_indices),
        "inBasinIndices": in_basin_indices,
        "subbasinInBasinIndices": zone_in_basin_indices,
        "cellPrimaryZone": cell_zone_idx,
    }


def summarize_grid_rainfall(rainfall: list[list[float]], grid_meta: dict[str, Any]) -> dict[str, Any]:
    in_basin = grid_meta["inBasinIndices"] or list(range(5508))
    sb_indices: dict[str, list[int]] = grid_meta["subbasinInBasinIndices"]
    hourly_sb: dict[str, list[float]] = {sb: [] for sb in SUBBASIN_ORDER}
    hourly_basin: list[float] = []

    for row in rainfall:
        b_mean = sum(row[i] for i in in_basin) / len(in_basin)
        hourly_basin.append(round(b_mean, 3))
        for sb in SUBBASIN_ORDER:
            idxs = sb_indices[sb] or in_basin
            val = sum(row[i] for i in idxs) / len(idxs)
            hourly_sb[sb].append(round(val, 3))

    totals = {sb: round(sum(hourly_sb[sb]), 2) for sb in SUBBASIN_ORDER}
    basin_total = round(sum(hourly_basin), 2)
    peak_h = max(range(len(hourly_basin)), key=lambda h: hourly_basin[h]) if hourly_basin else 0
    peak_mm_h = hourly_basin[peak_h] if hourly_basin else 0.0
    return {
        "subbasinHourly": {**hourly_sb, "basinMean": hourly_basin},
        "totals": {**totals, "basinMean": basin_total},
        "peakHour": peak_h,
        "peakHourlyMm": round(peak_mm_h, 3),
    }


def synthesize_grid_from_subbasin_hourly(
    subbasin_hourly: dict[str, list[float]],
) -> list[list[float]]:
    hours = len(subbasin_hourly["QS"])
    # 预计算 5508 个格点的 4 分区 IDW 权重
    cell_weights: list[list[float]] = []
    for r in range(81):
        lat = 30.895 - r * 0.01
        for c in range(68):
            lon = 119.465 + c * 0.01
            _, ws = nearest_subbasin(lon, lat)
            cell_weights.append(ws)

    grid: list[list[float]] = []
    for h in range(hours):
        vals = [subbasin_hourly[sb][h] for sb in SUBBASIN_ORDER]
        if max(vals) <= 0.0001:
            grid.append([0.0] * 5508)
            continue
        row = [
            round(
                ws[0] * vals[0] + ws[1] * vals[1] + ws[2] * vals[2] + ws[3] * vals[3],
                3,
            )
            for ws in cell_weights
        ]
        grid.append(row)
    return grid


# ---------------------------------------------------------------------------
# 3. 构建实时监测流快照 (realtime_snapshot.json)
# ---------------------------------------------------------------------------
def build_realtime_snapshot(
    registry: dict[str, Any],
    rain_stations: list[dict[str, Any]],
) -> dict[str, Any]:
    now_str = datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S")
    by_pcode: dict[str, dict[str, Any]] = {}
    by_name: dict[str, dict[str, Any]] = {}
    rain_raw: dict[str, float] = {}
    provider = "zj-slt-crawl"
    fetched_at = now_str
    provider_note = "浙江省水利厅水雨情平台（sqfb.slt.zj.gov.cn）单次实测快照"

    if os.path.exists(CACHE_RAW):
        with open(CACHE_RAW, encoding="utf-8") as f:
            crawled = json.load(f)
        fetched_at = crawled.get("fetchedAt", now_str)
        for row in crawled.get("waterRows", []):
            zh = str(row.get("zh", "")).strip()
            zm = str(row.get("zm", "")).strip()
            if zh:
                by_pcode[zh] = row
            if zm and zm not in by_name:
                by_name[zm] = row
        for rrow in crawled.get("rainRows", []):
            zh = str(rrow.get("zh", "")).strip()
            yl = num(rrow.get("yl"))
            if zh and yl is not None:
                rain_raw[zh] = max(0.0, yl)
    else:
        # 离线兜底：读取旧版已保存的省厅快照
        provider = "zj-slt-cached-snapshot"
        provider_note = "使用本地已有省水利厅历史采集快照（离线回退）"
        with open(os.path.join(PUBLIC_DATA, "realtime.json"), encoding="utf-8") as f:
            old_rt = json.load(f)
        fetched_at = old_rt.get("tm", now_str)
        for k, rec in old_rt.get("stations", {}).items():
            pcode = str(rec.get("platform_code") or k).strip()
            norm_rec = {
                "zh": pcode,
                "zm": rec.get("name", ""),
                "zl": rec.get("zl", ""),
                "sw": rec.get("sw"),
                "q": rec.get("q"),
                "kr": rec.get("kr"),
                "xxsw": rec.get("xxsw"),
                "jjsw": rec.get("jjsw"),
                "bzsw": rec.get("bzsw"),
                "sbsj": rec.get("sbsj"),
            }
            by_pcode[pcode] = norm_rec
            if norm_rec["zm"]:
                by_name[norm_rec["zm"]] = norm_rec
        for k, mm in old_rt.get("rain", {}).items():
            v = num(mm)
            if v is not None:
                rain_raw[str(k)] = max(0.0, v)

    reservoirs: dict[str, Any] = {}
    sections: dict[str, Any] = {}
    gates: dict[str, Any] = {}
    observed_times: list[str] = []
    online_count = 0

    def find_raw(st: dict[str, Any]) -> dict[str, Any] | None:
        pcode = st.get("aliases", {}).get("platformCode")
        if pcode and str(pcode) in by_pcode:
            return by_pcode[str(pcode)]
        nm = st["name"]
        for cand in (nm, nm.replace("站", ""), nm.replace("分洪闸", ""), nm + "下"):
            if cand in by_name:
                return by_name[cand]
        return None

    for st in registry["stations"]:
        sid = st["stationId"]
        cat = st["category"]
        rec = find_raw(st)
        sw = num(rec.get("sw")) if rec else None
        q_obs = num(rec.get("q")) if rec else None
        kr = num(rec.get("kr")) if rec else None
        sbsj = str(rec.get("sbsj") or "").replace("T", " ") if rec else ""
        if sbsj:
            observed_times.append(sbsj)
        is_online = sw is not None

        if is_online:
            online_count += 1

        if cat == "reservoir":
            fl = num(rec.get("xxsw")) if rec and num(rec.get("xxsw")) is not None else st["thresholds"].get("floodLimit")
            # 省厅 kr 单位为百万m³或千万m³（如青山 46.15 百万m³ = 4615 万m³；核对青山总库容2.15亿=21500万m³，24.31m时约4615万m³）
            storage_wm3 = round(kr * 100.0, 1) if kr is not None and kr < 500 else kr
            over_limit = round(sw - fl, 3) if (sw is not None and fl is not None) else None
            routine_q = {"QS": 6.0, "STZ": 2.0, "SL": 2.0, "DHK": 3.0}.get(sid, 2.0)
            reservoirs[sid] = {
                "stationId": sid,
                "name": st["name"],
                "online": is_online,
                "reportedAt": sbsj or fetched_at,
                "waterLevelM": sw,
                "levelSource": "observed" if sw is not None else "routine-default",
                "floodLimitLevelM": fl,
                "overLimitM": over_limit,
                "storageWm3": storage_wm3,
                "storageSource": "observed" if storage_wm3 is not None else "routine-default",
                "inflowM3s": q_obs if q_obs is not None else routine_q,
                "inflowSource": "observed" if q_obs is not None else "routine-default",
                "outflowM3s": routine_q,
                "outflowSource": "routine-default",
            }
        elif cat == "section":
            warn = st["thresholds"].get("warn")
            guar = st["thresholds"].get("guar")
            # OUT（杭长桥出口）若无省厅直连站，参考下游德清交界口水位平滑外推并标注
            lvl = sw
            lvl_src = "observed"
            if lvl is None:
                lvl = 1.25 if sid == "OUT" else 2.00
                lvl_src = "routine-default"
            q_val = q_obs if q_obs is not None else eval_zq_flow(lvl, st.get("zqCurve"))
            q_src = "observed" if q_obs is not None else "zq-derived"
            alert = "normal"
            if guar is not None and lvl >= guar:
                alert = "guar"
            elif warn is not None and lvl >= warn:
                alert = "warn"
            sections[sid] = {
                "stationId": sid,
                "name": st["name"],
                "river": st["river"],
                "online": is_online,
                "reportedAt": sbsj or fetched_at,
                "waterLevelM": lvl,
                "levelSource": lvl_src,
                "flowM3s": q_val if q_val is not None else 0.0,
                "flowSource": q_src,
                "warnLevelM": warn,
                "guarLevelM": guar,
                "marginToWarnM": round(warn - lvl, 3) if warn is not None else None,
                "alertStatus": alert,
            }
        elif cat in ("gate", "gate_detention"):
            # 五座可控大闸与沿线闸站（若为滞洪区闸，同步读取省厅滞洪区内河测站 63002701/63002501 水位）
            is_drain_sluice = sid == "DQ"
            det_pcode = st.get("gateSpec", {}).get("detentionPlatformCode")
            det_rec = by_pcode.get(str(det_pcode)) if det_pcode else None
            det_sw = num(det_rec.get("sw")) if det_rec else None
            gates[sid] = {
                "stationId": sid,
                "name": st["name"],
                "controllableInMech": bool(st.get("gateSpec", {}).get("controllableInMech")),
                "online": is_online,
                "reportedAt": sbsj or fetched_at,
                "waterLevelM": sw,
                "levelSource": "observed" if sw is not None else "routine-default",
                **({"interiorLevelM": det_sw, "interiorLevelSource": "observed"} if det_sw is not None else {}),
                "status": "partial" if is_drain_sluice else "closed",
                "openingPct": 20.0 if is_drain_sluice else 0.0,
                "openingM": 0.8 if is_drain_sluice else 0.0,
                "dischargeM3s": (q_obs if q_obs is not None else (12.0 if is_drain_sluice else 0.0)),
                "gateSource": "observed" if q_obs is not None else "routine-default",
            }
            # 若该闸同时是 16 核心节点之一（BH / NH / ZC / DQ），同步写入 sections 摘要方便全节点断面统一查询
            if sid in ("BH", "NH", "ZC", "DQ"):
                warn = st["thresholds"].get("warn")
                guar = st["thresholds"].get("guar")
                lvl = sw if sw is not None else (1.48 if sid == "DQ" else 2.10)
                q_val = q_obs if q_obs is not None else (
                    eval_zq_flow(lvl, st.get("zqCurve")) if st.get("zqCurve") else 0.0
                )
                sections[sid] = {
                    "stationId": sid,
                    "name": st["name"],
                    "river": st["river"],
                    "online": is_online,
                    "reportedAt": sbsj or fetched_at,
                    "waterLevelM": lvl,
                    "levelSource": "observed" if sw is not None else "routine-default",
                    "flowM3s": q_val if q_val is not None else 0.0,
                    "flowSource": "observed" if q_obs is not None else ("zq-derived" if st.get("zqCurve") else "routine-default"),
                    "warnLevelM": warn,
                    "guarLevelM": guar,
                    "marginToWarnM": round(warn - lvl, 3) if warn is not None else None,
                    "alertStatus": "guar" if (guar and lvl >= guar) else ("warn" if (warn and lvl >= warn) else "normal"),
                }

    # 统计流域内 372 个雨量站的近 8h 实测雨量（省厅 getEightToNowRain 仅下发有雨/变动测站，其余在网测站为 0.0mm）
    sb_rain_vals: dict[str, list[float]] = {sb: [] for sb in SUBBASIN_ORDER}
    basin_station_rain: dict[str, float] = {}
    max_station = {"stationId": "", "name": "无降雨", "mm": 0.0}
    raining_cnt = 0

    for rs in rain_stations:
        pcode = rs["platformCode"]
        val = float(rain_raw.get(pcode, 0.0) or 0.0)
        basin_station_rain[rs["stationId"]] = val
        sb_rain_vals[rs["subbasin"]].append(val)
        if val > 0:
            raining_cnt += 1
        if val > max_station["mm"]:
            max_station = {"stationId": rs["stationId"], "name": rs["name"], "mm": val}

    sb_means = {
        sb: round(sum(vs) / len(vs), 2) if vs else 0.0
        for sb, vs in sb_rain_vals.items()
    }
    all_vals = [v for vs in sb_rain_vals.values() for v in vs]
    basin_mean = round(sum(all_vals) / len(all_vals), 2) if all_vals else 0.0
    latest_obs_tm = max(observed_times) if observed_times else fetched_at

    return {
        "schemaVersion": "4.0.0",
        "observedAt": latest_obs_tm,
        "fetchedAt": fetched_at,
        "provider": provider,
        "providerNote": provider_note,
        "refreshPolicy": "manual-only",
        "summary": {
            "onlineEngineeringCount": online_count,
            "totalEngineeringCount": len(registry["stations"]),
            "monitoredRainStationCount": len(rain_stations),
            "rainingStationCount": raining_cnt,
            "warnStationCount": sum(1 for s in sections.values() if s["alertStatus"] == "warn"),
            "guarStationCount": sum(1 for s in sections.values() if s["alertStatus"] == "guar"),
            "reservoirOverLimitCount": sum(
                1 for r in reservoirs.values() if r["overLimitM"] is not None and r["overLimitM"] > 0
            ),
            "overallStatus": "normal",
        },
        "reservoirs": reservoirs,
        "sections": sections,
        "gates": gates,
        "rainfall": {
            "windowHours": 8,
            "source": "observed",
            "basinMeanMm": basin_mean,
            "subbasinMeanMm": sb_means,
            "maxStation": max_station,
            "stationValues": basin_station_rain,
        },
    }


# ---------------------------------------------------------------------------
# 4. 构建未来气象预报流数据包 (forecasts/)
# ---------------------------------------------------------------------------
def hyetograph(hours: int, total: float, peak_at: float, is_plain: bool = False, double: bool = False) -> list[float]:
    if total <= 0:
        return [0.0] * hours
    tp = max(1.0, peak_at * hours)
    a = 2.6 if is_plain else 2.1
    weights: list[float] = []
    for h in range(hours):
        x = (h + 0.5) / tp
        v = (x ** a) * math.exp(a * (1.0 - x))
        if double:
            x2 = (h + 0.5) / (tp * 0.45)
            v += 0.55 * (x2 ** 2.2) * math.exp(2.2 * (1.0 - x2))
        weights.append(v)
    s = sum(weights) or 1.0
    return [round((v / s) * total, 3) for v in weights]


def build_forecasts(grid_meta: dict[str, Any], realtime_snap: dict[str, Any]) -> None:
    fc_dir = os.path.join(V4_DATA, "forecasts")
    os.makedirs(fc_dir, exist_ok=True)

    # 起报整点时间：取当前实时观测整点
    obs_tm = realtime_snap["observedAt"][:13] + ":00:00"
    if len(obs_tm) < 19:
        obs_tm = datetime.now(CST).strftime("%Y-%m-%d %H:00:00")

    catalog: list[dict[str, Any]] = []

    # (A) 默认启动态：FC-NORMAL-24H（基于当前实况外延未来 24h 常态预报）
    rt_mm_8h = float(realtime_snap["rainfall"]["basinMeanMm"] or 0.0)
    # 若当前正在下雨则温和衰减外延，无雨则保持晴到多云零星小雨常态基线（总雨量 ~2.4mm 或实况外延）
    extrap_total = round(max(0.0, rt_mm_8h * 1.2), 1)
    normal_sb = {
        sb: hyetograph(24, round(max(0.0, float(realtime_snap["rainfall"]["subbasinMeanMm"].get(sb, 0.0)) * 1.2), 1), 0.35, sb == "PL")
        for sb in SUBBASIN_ORDER
    }
    normal_grid = synthesize_grid_from_subbasin_hourly(normal_sb)
    normal_stats = summarize_grid_rainfall(normal_grid, grid_meta)

    fc_normal = {
        "schemaVersion": "4.0.0",
        "forecastId": "FC-NORMAL-24H",
        "name": "当前实时气象预报（未来 24h 实况外延）",
        "category": "realtime-forecast",
        "isDefaultStartup": True,
        "source": "realtime-extrap",
        "sourceNote": "在气象大模型实时格点 API 接入前，基于省水利厅最新实测雨情外延生成未来 24h 标准格点场",
        "issuedAt": obs_tm,
        "horizonHours": 24,
        "gridId": "dongtiaoxi_001deg_v1",
        **normal_stats,
        "defaultReservoirRelease": {
            "qingshan": [6.0] * 24,
            "siling": [2.0] * 24,
            "shuitaozhuang": [2.0] * 24,
        },
        "overlays": {"cloudFrames": [], "typhoonTrack": None},
        "gridSynthesisMode": "idw-on-demand",
    }
    dump_json(os.path.join(fc_dir, "FC-NORMAL-24H.json"), fc_normal, pretty=True)
    catalog.append(fc_normal)

    # (B) 官方 24h / 48h / 72h 5508 格点降雨预演包
    sample_Configs = [
        ("24h", "FC-SAMPLE-24H", "未来 24h 强降雨预报演练包（官方 5508 网格）", "中到大雨过程，用于 AI / 机理模型 24h 标准预报预演"),
        ("48h", "FC-SAMPLE-48H", "未来 48h 暴雨预报演练包（官方 5508 网格）", "持续强降雨过程，用于 48h 跨日洪水预警与水库预泄比选"),
        ("72h", "FC-SAMPLE-72H", "未来 72h 大暴雨预报演练包（官方 5508 网格）", "长历时主雨带演进过程，用于全流域三库五闸联合调度推演"),
    ]
    if os.path.exists(INDEXED_ZIP):
        with zipfile.ZipFile(INDEXED_ZIP) as zf:
            for key, fid, title, note in sample_Configs:
                req = json.loads(zf.read(f"indexed_forecast/{key}/mechanistic_request.json"))
                grid_rain = req["rainfall"]
                stats = summarize_grid_rainfall(grid_rain, grid_meta)
                fc_obj = {
                    "schemaVersion": "4.0.0",
                    "forecastId": fid,
                    "name": title,
                    "category": "drill-sample",
                    "isDefaultStartup": False,
                    "source": "sample-pack",
                    "sourceNote": note,
                    "issuedAt": req.get("start_time", obs_tm),
                    "endTime": req.get("end_time"),
                    "horizonHours": len(grid_rain),
                    "gridId": req.get("grid_id", "dongtiaoxi_001deg_v1"),
                    **stats,
                    "defaultReservoirRelease": req.get("reservoir_release"),
                    "overlays": {"cloudFrames": [], "typhoonTrack": None},
                    "gridRainfall": grid_rain,
                }
                dump_json(os.path.join(fc_dir, f"{fid}.json"), fc_obj)
                catalog.append({k: v for k, v in fc_obj.items() if k != "gridRainfall"})

    # (C) 3 组标准设计暴雨预演包（仅存分区序列与元数据，前端/后端按统一插值器即时展开 5508 网格，轻量零冗余）
    design_specs = [
        ("FC-DESIGN-50", "24h 设计暴雨 50mm（灵敏度基准）", 24, 50.0, 0.55, False),
        ("FC-DESIGN-100", "24h 台风型设计暴雨 100mm", 24, 100.0, 0.60, False),
        ("FC-DESIGN-150", "48h 双峰持续暴雨 150mm", 48, 150.0, 0.62, True),
    ]
    for fid, title, hrs, mm, peak_at, dbl in design_specs:
        sb_h = {sb: hyetograph(hrs, mm, peak_at, sb == "PL", dbl) for sb in SUBBASIN_ORDER}
        b_mean = [round(sum(sb_h[sb][i] for sb in SUBBASIN_ORDER) / 4.0, 3) for i in range(hrs)]
        peak_h = max(range(hrs), key=lambda i: b_mean[i])
        fc_des = {
            "schemaVersion": "4.0.0",
            "forecastId": fid,
            "name": title,
            "category": "design-storm",
            "isDefaultStartup": False,
            "source": "custom-interp",
            "sourceNote": "设计暴雨情景，提交模型时自动按 IDW 权重展开为 H×5508 格点矩阵",
            "issuedAt": obs_tm,
            "horizonHours": hrs,
            "gridId": "dongtiaoxi_001deg_v1",
            "subbasinHourly": {**sb_h, "basinMean": b_mean},
            "totals": {"QS": mm, "STZ": mm, "SL": mm, "PL": mm, "basinMean": mm},
            "peakHour": peak_h,
            "peakHourlyMm": b_mean[peak_h],
            "defaultReservoirRelease": {
                "qingshan": [15.0] * hrs,
                "siling": [5.0] * hrs,
                "shuitaozhuang": [5.0] * hrs,
            },
            "overlays": {"cloudFrames": [], "typhoonTrack": None},
            "gridSynthesisMode": "idw-on-demand",
        }
        dump_json(os.path.join(fc_dir, f"{fid}.json"), fc_des, pretty=True)
        catalog.append(fc_des)

    dump_json(
        os.path.join(fc_dir, "index.json"),
        {
            "schemaVersion": "4.0.0",
            "defaultForecastId": "FC-NORMAL-24H",
            "gridId": "dongtiaoxi_001deg_v1",
            "pendingApiNote": "预留对接气象大模型组（谢昊芮）实时 24/48/72h 格点降雨与雷达云图 API",
            "items": catalog,
        },
        pretty=True,
    )


# ---------------------------------------------------------------------------
# 5. 构建独立历史典型事件归档库 (historical/)
# ---------------------------------------------------------------------------
TYPHOON_TRACKS: dict[str, dict[str, Any]] = {
    "baihaitun": {
        "typhoonId": "baihaitun",
        "name": "2026 白海豚（强台风）",
        "landfall": "浙中沿海登陆",
        "landfallPoint": [121.65, 29.45],
        "trackPoints": [
            {"lon": 125.6, "lat": 26.1, "time": "08-06 08", "windScale": 13},
            {"lon": 124.5, "lat": 27.1, "time": "08-07 08", "windScale": 14},
            {"lon": 123.3, "lat": 28.1, "time": "08-08 08", "windScale": 15},
            {"lon": 122.3, "lat": 28.9, "time": "08-09 08", "windScale": 15},
            {"lon": 121.65, "lat": 29.45, "time": "08-10 02", "windScale": 14},
            {"lon": 121.15, "lat": 30.05, "time": "08-10 14", "windScale": 13},
            {"lon": 120.65, "lat": 30.55, "time": "08-11 08", "windScale": 11},
            {"lon": 120.22, "lat": 30.92, "time": "08-12 08", "windScale": 9},
            {"lon": 119.88, "lat": 31.38, "time": "08-13 08", "windScale": 8},
        ],
    },
    "lekima": {
        "typhoonId": "lekima",
        "name": "2019 利奇马（超强台风）",
        "landfall": "温岭登陆",
        "landfallPoint": [121.38, 28.36],
        "trackPoints": [
            {"lon": 125.1, "lat": 25.4, "time": "08-08 20", "windScale": 16},
            {"lon": 123.9, "lat": 26.4, "time": "08-09 02", "windScale": 17},
            {"lon": 122.8, "lat": 27.3, "time": "08-09 10", "windScale": 17},
            {"lon": 121.9, "lat": 28.0, "time": "08-09 20", "windScale": 16},
            {"lon": 121.38, "lat": 28.36, "time": "08-10 01:45", "windScale": 16},
            {"lon": 120.85, "lat": 29.15, "time": "08-10 08", "windScale": 13},
            {"lon": 120.32, "lat": 29.92, "time": "08-10 20", "windScale": 11},
            {"lon": 119.95, "lat": 30.58, "time": "08-11 08", "windScale": 9},
            {"lon": 119.62, "lat": 31.35, "time": "08-11 20", "windScale": 8},
        ],
    },
    "infa": {
        "typhoonId": "infa",
        "name": "2021 烟花（台风·慢速）",
        "landfall": "舟山/平湖二次登陆",
        "landfallPoint": [121.18, 30.65],
        "trackPoints": [
            {"lon": 125.4, "lat": 26.8, "time": "07-23 08", "windScale": 14},
            {"lon": 124.2, "lat": 27.8, "time": "07-24 00", "windScale": 14},
            {"lon": 123.1, "lat": 28.9, "time": "07-24 14", "windScale": 13},
            {"lon": 122.4, "lat": 29.7, "time": "07-25 06", "windScale": 13},
            {"lon": 122.1, "lat": 30.0, "time": "07-25 12:30", "windScale": 13},
            {"lon": 121.4, "lat": 30.45, "time": "07-26 04", "windScale": 12},
            {"lon": 121.18, "lat": 30.65, "time": "07-26 09:50", "windScale": 12},
            {"lon": 120.75, "lat": 30.88, "time": "07-27 08", "windScale": 10},
            {"lon": 120.32, "lat": 31.18, "time": "07-28 08", "windScale": 8},
        ],
    },
}

HISTORICAL_EVENTS_RAW: list[dict[str, Any]] = [
    {
        "eventId": "HIS-2026",
        "name": "2026·8 白海豚 · 苕溪第1号洪水",
        "year": 2026,
        "rainKind": "typhoon",
        "startTime": "2026-08-12 08:00:00",
        "durationHours": 72,
        "peakAtRatio": 0.62,
        "doublePeak": True,
        "totals": {"QS": 312.0, "STZ": 285.0, "SL": 298.0, "PL": 206.7},
        "pyPeakLevelM": 7.69,
        "pyPeakTime": "2026-08-15 02:30",
        "typhoonId": "baihaitun",
        "summary": "台风“白海豚”持续强降雨，流域累计面雨量206.7mm；8-10 01:40 瓶窑5.66m编号洪水，08:30 北湖6孔全开525m³/s分洪；8-15 02:30 瓶窑洪峰7.69m，破1999年7.34m纪录。",
        "highlights": [
            "瓶窑洪峰 7.69 m（2026-08-15 02:30）",
            "北湖分洪闸 6 孔全开 · 525 m³/s",
            "四岭超汛限 +9.75 m · 水涛庄 +6.64 m · 青山 +7.12 m",
            "西险大塘“百米一人”巡塘查险确保杭嘉湖安全",
        ],
        "dispatchReview": {
            "keyActions": "北湖6孔525m³/s全开分洪 · 上游三库联合拦蓄错峰",
            "timingVerdict": "洪峰前56h果断启用北湖 · 时机精准",
            "score": 93,
            "improvementAdvice": "破纪录洪水下调度已近最优；建议后续推进滞洪区扩容与二峰前滚动腾库",
        },
    },
    {
        "eventId": "HIS-1999",
        "name": "1999·6·30 太湖流域梅雨特大洪水",
        "year": 1999,
        "rainKind": "meiyu",
        "startTime": "1999-06-27 08:00:00",
        "durationHours": 72,
        "peakAtRatio": 0.66,
        "doublePeak": False,
        "totals": {"QS": 335.0, "STZ": 300.0, "SL": 288.0, "PL": 310.0},
        "pyPeakLevelM": 7.34,
        "pyPeakTime": "1999-06-30 14:00",
        "typhoonId": None,
        "summary": "太湖流域典型集中梅雨暴雨，瓶窑站洪峰达7.34m（保持27年纪录至2026年）；南湖、北湖滞洪区全部启用，德清大闸等口门全力东泄入太湖，保杭州主城安全。",
        "highlights": [
            "瓶窑洪峰 7.34 m（1999-06-30）",
            "南湖 + 北湖两大滞洪区全部启用",
            "德清大闸等口门全力东泄入太湖",
        ],
        "dispatchReview": {
            "keyActions": "南湖+北湖全启用 · 德清大闸东泄",
            "timingVerdict": "被动应急启用偏晚 · 保证水位已超",
            "score": 82,
            "improvementAdvice": "若基于预报提前 6h 启用南湖分洪，瓶窑峰值可再削减约 0.20 m",
        },
    },
    {
        "eventId": "HIS-2013",
        "name": "2013·10 菲特台风残余环流特大暴雨",
        "year": 2013,
        "rainKind": "typhoon",
        "startTime": "2013-10-06 08:00:00",
        "durationHours": 48,
        "peakAtRatio": 0.60,
        "doublePeak": True,
        "totals": {"QS": 268.0, "STZ": 236.0, "SL": 246.0, "PL": 322.0},
        "pyPeakLevelM": 6.98,
        "pyPeakTime": "2013-10-08 06:00",
        "typhoonId": None,
        "summary": "台风“菲特”残余环流与冷空气结合致杭嘉湖平原特大暴雨（平原雨量大于山区）；经上游水库拦蓄后启用北湖“两路分洪”保障瓶窑与西险大塘安全。",
        "highlights": [
            "北湖“两路分洪”（北湖闸 + 庄村闸联合进洪）",
            "平原区间面雨量（322mm）反超上游山区",
        ],
        "dispatchReview": {
            "keyActions": "水库拦蓄 + 北湖两路分洪（北湖闸+庄村闸）",
            "timingVerdict": "水库调蓄后精准分洪 · 时机合理",
            "score": 88,
            "improvementAdvice": "平原高水位顶托期德清大闸抢排开度可提前再增 10%",
        },
    },
    {
        "eventId": "HIS-2019",
        "name": "2019·8 利奇马超强台风暴雨洪水",
        "year": 2019,
        "rainKind": "typhoon",
        "startTime": "2019-08-09 08:00:00",
        "durationHours": 48,
        "peakAtRatio": 0.58,
        "doublePeak": False,
        "totals": {"QS": 236.0, "STZ": 208.0, "SL": 214.0, "PL": 262.0},
        "pyPeakLevelM": 6.82,
        "pyPeakTime": "2019-08-11 02:00",
        "typhoonId": "lekima",
        "summary": "超强台风“利奇马”纵穿浙江，临安山区形成强暴雨中心、源短流急；依托上游三库提前预泄腾库与北湖适时分洪平稳渡峰。",
        "highlights": [
            "临安山区暴雨中心 · 汇流极快",
            "台风登陆前三大水库联合预泄腾库",
        ],
        "dispatchReview": {
            "keyActions": "三库提前预泄腾库 + 北湖适时分洪",
            "timingVerdict": "预泄腾库充分 · 主动防御标杆",
            "score": 90,
            "improvementAdvice": "维持登陆前 24~36h 预泄机制",
        },
    },
    {
        "eventId": "HIS-2021",
        "name": "2021·7 烟花慢速双登陆台风洪水",
        "year": 2021,
        "rainKind": "typhoon",
        "startTime": "2021-07-24 08:00:00",
        "durationHours": 72,
        "peakAtRatio": 0.64,
        "doublePeak": True,
        "totals": {"QS": 286.0, "STZ": 252.0, "SL": 262.0, "PL": 330.0},
        "pyPeakLevelM": 7.12,
        "pyPeakTime": "2021-07-27 04:00",
        "typhoonId": "infa",
        "summary": "台风“烟花”移速极慢、二次登陆，流域遭遇长历时双峰强降雨且下游平原河网高水位顶托；通过水库拦蓄错峰、北湖分洪与德清大闸候潮下泄协同处置。",
        "highlights": [
            "台风移速慢 · 72h 持续双峰降雨",
            "下游太湖与平原河网高水位严重顶托",
        ],
        "dispatchReview": {
            "keyActions": "水库拦蓄错峰 + 北湖分洪 + 德清大闸下泄",
            "timingVerdict": "首峰拦蓄有效 · 二峰前腾库窗口不足",
            "score": 79,
            "improvementAdvice": "针对慢速双峰台风，应在两峰间歇期利用预报窗口滚动预泄腾库",
        },
    },
]


def build_historical_archive() -> None:
    hist_dir = os.path.join(V4_DATA, "historical")
    os.makedirs(hist_dir, exist_ok=True)
    catalog: list[dict[str, Any]] = []

    for ev in HISTORICAL_EVENTS_RAW:
        hrs = ev["durationHours"]
        sb_hourly = {
            sb: hyetograph(hrs, ev["totals"][sb], ev["peakAtRatio"], sb == "PL", ev["doublePeak"])
            for sb in SUBBASIN_ORDER
        }
        basin_hourly = [
            round(sum(sb_hourly[sb][i] for sb in SUBBASIN_ORDER) / 4.0, 3)
            for i in range(hrs)
        ]
        basin_total = round(sum(basin_hourly), 1)
        ty = TYPHOON_TRACKS.get(ev["typhoonId"]) if ev["typhoonId"] else None

        detail = {
            "schemaVersion": "4.0.0",
            "eventId": ev["eventId"],
            "name": ev["name"],
            "year": ev["year"],
            "rainKind": ev["rainKind"],
            "dataSource": "historical-reconstructed",
            "pendingRealArchiveNote": "待水雨情数据库组（高老师团队）提供真实逐时雨量与断面/工情实测曲线后原位替换",
            "startTime": ev["startTime"],
            "durationHours": hrs,
            "peakAtRatio": ev["peakAtRatio"],
            "doublePeak": ev["doublePeak"],
            "totals": {**ev["totals"], "basinMean": basin_total},
            "subbasinHourly": {**sb_hourly, "basinMean": basin_hourly},
            "observedPeaks": {
                "PY": {"stationId": "PY", "name": "瓶窑站", "peakLevelM": ev["pyPeakLevelM"], "peakTime": ev["pyPeakTime"]},
            },
            "summary": ev["summary"],
            "highlights": ev["highlights"],
            "dispatchReview": ev["dispatchReview"],
            "typhoonTrack": ty,
        }
        dump_json(os.path.join(hist_dir, f"{ev['eventId']}.json"), detail, pretty=True)
        catalog.append({
            k: v for k, v in detail.items() if k != "subbasinHourly"
        })

    dump_json(
        os.path.join(hist_dir, "index.json"),
        {
            "schemaVersion": "4.0.0",
            "isolationRule": "历史典型洪水仅在「历史复盘」模式按需加载，严禁作为平台默认实时启动态",
            "evolutionTimeline": [
                {"year": 1999, "text": "被动应急分洪 → 确立南/北湖联合运用格局", "tone": "amber"},
                {"year": 2013, "text": "水库调蓄 + 北湖两路分洪 → 预报驱动调度雏形", "tone": "blue"},
                {"year": 2019, "text": "台风前联合预泄腾库常态化 → 主动防御", "tone": "cyan"},
                {"year": 2026, "text": "抢抓洪峰前56h窗口 · 北湖6孔全开 → 预报精准联合调度", "tone": "green"},
            ],
            "overallSummary": "东苕溪防洪调度由早期“被动超保分洪”演进为“水文气象耦合预报驱动的精准联合调度”；核心短板集中在双峰雨型间歇期滚动腾库与滞洪容积上限。",
            "items": catalog,
        },
        pretty=True,
    )


def main() -> None:
    print("=== 构建东苕溪 V4 五大统一数据域标准数据集 ===")
    os.makedirs(V4_DATA, exist_ok=True)
    registry, rain_stations = build_station_registry_and_rain_stations()
    dump_json(os.path.join(V4_DATA, "station_registry.json"), registry, pretty=True)
    dump_json(os.path.join(V4_DATA, "rain_stations.json"), {"schemaVersion": "4.0.0", "items": rain_stations})

    grid_meta = build_rain_grid_meta()
    dump_json(os.path.join(V4_DATA, "rain_grid_meta.json"), grid_meta)

    realtime_snap = build_realtime_snapshot(registry, rain_stations)
    dump_json(os.path.join(V4_DATA, "realtime_snapshot.json"), realtime_snap, pretty=True)

    build_forecasts(grid_meta, realtime_snap)
    build_historical_archive()
    print("=== V4 标准数据集构建全部完成 ===")


if __name__ == "__main__":
    main()
