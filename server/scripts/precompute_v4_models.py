#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""A 类后台预跑脚本：连接公网 :10004 (AI) 与 :10005 (机理) 预计算并固化静态成果包。

默认覆盖范围（按待办 #4 确认决议）：
1. 实时主线唯一 A 类预跑源：FC-NORMAL-24H（未来 24h 实况外延）—— 同时生成 mech.json + ai.json
2. 历史复盘 5 场典型洪水：HIS-2026 / HIS-1999 / HIS-2013 / HIS-2019 / HIS-2021 —— 支持 ai.json + mech.json 双槽位

特性：
- 支持断点续跑（默认已存在的成果文件自动跳过，传 --force 强制重跑）
- 每完成一个任务自动刷新 public/data/v4/precomputed/index.json 清单
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import shutil
import sys
import time
from datetime import datetime, timedelta, timezone
from typing import Any

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER_DIR = os.path.dirname(HERE)
WEB_V4_DIR = os.path.dirname(SERVER_DIR)
if WEB_V4_DIR not in sys.path:
    sys.path.insert(0, WEB_V4_DIR)

from server.core import V4_DATA_DIR
from server.scripts.build_v4_data import synthesize_grid_from_subbasin_hourly
from server.services.mesh_rasterizer import CACHE_FRAMES_ROOT, STATIC_INUND_ROOT
from server.services.model_proxy import (
    PRECOMPUTED_DIR,
    build_upstream_bundle,
    probe_upstream_models,
    query_upstream_progress,
    query_or_start_inundation_job,
    submit_upstream_job,
)

CST = timezone(timedelta(hours=8))
DEFAULT_TARGETS = [
    "FC-NORMAL-24H",
    "HIS-2013",
    "HIS-2019",
    "HIS-1999",
    "HIS-2021",
    "HIS-2026",
]


def _add_hours_beijing(start_str: str, hours: int) -> str:
    clean = start_str.strip()
    if len(clean) == 16:
        clean += ":00"
    dt = datetime.strptime(clean[:19], "%Y-%m-%d %H:%M:%S")
    return (dt + timedelta(hours=hours)).strftime("%Y-%m-%d %H:%M:%S")


def _normalize_solver_start_time(start_str: str) -> tuple[str, bool]:
    """公网模型服务端仅内置 2021 年以后的新安江蒸散发(et)序列；早于 2021 的历史洪水采用 2025 同月同日同时刻气候态蒸发驱动。"""
    clean = start_str.strip()
    if len(clean) == 16:
        clean += ":00"
    yr = int(clean[:4])
    if yr < 2021:
        return f"2025{clean[4:19]}", True
    return clean[:19], False


def _estimate_baseline_release(subbasin_hourly: dict[str, list[float]], hours: int) -> dict[str, list[float]]:
    """为无显式出流序列的历史暴雨生成与本地常规基线一致的三库常规泄流序列（m³/s）。"""
    specs = [
        ("qingshan", "QS", 320.0, 9.5e6, 300.0, 6.0, 1.0),
        ("shuitaozhuang", "STZ", 210.0, 0.9e6, 120.0, 2.5, 0.35),
        ("siling", "SL", 260.0, 0.8e6, 150.0, 2.5, 0.35),
    ]
    S = 25400.0 / 76.0 - 254.0
    out: dict[str, list[float]] = {}
    for model_key, sb, area_km2, surf_m2, max_gate, eco, spill_scale in specs:
        rain = (subbasin_hourly.get(sb) or [0.0] * hours)[:hours]
        cum_p = 0.0
        cum_q = 0.0
        ro: list[float] = []
        for mm in rain:
            cum_p += float(mm)
            q = ((cum_p - 0.2 * S) ** 2) / (cum_p + 0.8 * S) if cum_p > 0.2 * S else 0.0
            ro.append(max(0.0, q - cum_q))
            cum_q = q
        # Nash 简化汇流
        uh_w = [((i + 0.5) / 2.2) ** 1.5 * math.exp(-(i + 0.5) / 2.2) for i in range(14)]
        uh_sum = sum(uh_w) or 1.0
        uh_w = [w / uh_sum for w in uh_w]
        trib = [0.0] * hours
        for i in range(hours):
            q_inc = (ro[i] * area_km2 * 0.45 * 1000.0) / 3600.0
            for j, w in enumerate(uh_w):
                if i + j < hours:
                    trib[i + j] += q_inc * w
        vol = 0.0
        rel_arr: list[float] = []
        for i in range(hours):
            inflow = trib[i] + (rain[i] * area_km2 * 0.12 * 1000.0) / 3600.0
            dz = max(0.0, vol / surf_m2)
            spill = 14.0 * (dz ** 1.5) * spill_scale if dz > 0 else 0.0
            q_out = min(max_gate, eco + spill)
            rel_arr.append(round(q_out, 2))
            vol += (inflow - q_out) * 3600.0
        out[model_key] = rel_arr
    return out


def _load_target_spec(target_id: str) -> dict[str, Any]:
    if target_id.startswith("FC-"):
        path = os.path.join(V4_DATA_DIR, "forecasts", f"{target_id}.json")
        with open(path, encoding="utf-8") as f:
            fc = json.load(f)
        hours = int(fc["horizonHours"])
        start_time = fc["issuedAt"]
        if len(start_time) == 16:
            start_time += ":00"
        grid = fc.get("gridRainfall") or synthesize_grid_from_subbasin_hourly(fc["subbasinHourly"])
        release = fc.get("defaultReservoirRelease") or {
            "qingshan": [6.0] * hours,
            "siling": [2.0] * hours,
            "shuitaozhuang": [2.0] * hours,
        }
        return {
            "scenarioId": target_id,
            "name": fc["name"],
            "category": "forecast",
            "hours": hours,
            "startTime": start_time,
            "endTime": _add_hours_beijing(start_time, hours),
            "grid": grid,
            "release": {k: [round(float(x), 2) for x in v[:hours]] for k, v in release.items()},
        }

    path = os.path.join(V4_DATA_DIR, "historical", f"{target_id}.json")
    with open(path, encoding="utf-8") as f:
        ev = json.load(f)
    hours = int(ev["durationHours"])
    start_time = ev["startTime"]
    if len(start_time) == 16:
        start_time += ":00"
    grid = ev.get("gridRainfall") or synthesize_grid_from_subbasin_hourly(ev["subbasinHourly"])
    release = _estimate_baseline_release(ev["subbasinHourly"], hours)
    return {
        "scenarioId": target_id,
        "name": ev["name"],
        "category": "historical",
        "hours": hours,
        "startTime": start_time,
        "endTime": _add_hours_beijing(start_time, hours),
        "grid": grid,
        "release": release,
    }


def rebuild_precomputed_index() -> dict[str, Any]:
    os.makedirs(PRECOMPUTED_DIR, exist_ok=True)
    scenarios: dict[str, Any] = {}
    for entry in sorted(os.listdir(PRECOMPUTED_DIR)):
        sub = os.path.join(PRECOMPUTED_DIR, entry)
        if not os.path.isdir(sub):
            continue
        engines_meta: dict[str, Any] = {}
        for eng in ("mech", "ai"):
            fp = os.path.join(sub, f"{eng}.json")
            if not os.path.exists(fp):
                continue
            try:
                with open(fp, encoding="utf-8") as f:
                    doc = json.load(f)
                engines_meta[eng] = {
                    "ready": True,
                    "taskId": doc.get("taskId"),
                    "computedAt": doc.get("computedAt") or doc.get("fetchedAt"),
                    "horizonHours": doc.get("horizonHours"),
                    "startTime": doc.get("startTime"),
                    "endTime": doc.get("endTime"),
                }
            except Exception:
                continue
        if engines_meta:
            scenarios[entry] = {
                "scenarioId": entry,
                "engines": engines_meta,
            }
    manifest = {
        "schemaVersion": "4.0.0",
        "updatedAt": datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S"),
        "policyNote": "实时主线默认仅预跑 FC-NORMAL-24H（机理+AI）；历史典型洪水支持机理+AI双预存槽位",
        "scenarios": scenarios,
    }
    idx_path = os.path.join(PRECOMPUTED_DIR, "index.json")
    with open(idx_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    return manifest


def run_one(target_id: str, engine: str, force: bool = False, max_wait_sec: int = 2700) -> bool:
    out_dir = os.path.join(PRECOMPUTED_DIR, target_id)
    out_file = os.path.join(out_dir, f"{engine}.json")
    if os.path.exists(out_file) and not force:
        print(f"  [跳过] {target_id}/{engine}.json 已存在（传 --force 可重跑）")
        return True

    spec = _load_target_spec(target_id)
    hours = spec["hours"]
    kind = "ai" if engine == "ai" else "mechanistic"
    solver_start, used_clim_proxy = _normalize_solver_start_time(spec["startTime"])

    if engine == "ai":
        ai_hours = 24 if hours <= 24 else (48 if hours <= 48 else 72)
        payload: dict[str, Any] = {
            "mode": 3,
            "forecast_hours": ai_hours,
            "start_time": solver_start,
            "grid_id": "dongtiaoxi_001deg_v1",
            "reservoir_release": {
                k: v[:ai_hours] for k, v in spec["release"].items()
            },
            "rainfall": spec["grid"][:ai_hours],
        }
        eff_hours = ai_hours
        eff_end = _add_hours_beijing(spec["startTime"], ai_hours)
    else:
        solver_end = _add_hours_beijing(solver_start, hours)
        gate_ctrl = {
            "30400169": {"BREAK_TIME": [0], "PERCENT": [0.6]},
            "30400170": {"BREAK_TIME": [0], "PERCENT": [1.0]},
        }
        payload = {
            "mode": 1,
            "start_time": solver_start,
            "end_time": solver_end,
            "grid_id": "dongtiaoxi_001deg_v1",
            "reservoir_release": spec["release"],
            "rainfall": spec["grid"][:hours],
            "hydrodynamics": {"gate_control": gate_ctrl},
        }
        eff_hours = hours
        eff_end = spec["endTime"]

    print(f"  [提交] {target_id} -> {engine.upper()} ({eff_hours}h, {spec['startTime']} ~ {eff_end}) ...")
    t0 = time.monotonic()
    st, run_body = submit_upstream_job(kind, payload, timeout=60.0)
    task_id = run_body.get("task_id")
    if st not in (200, 202) or not task_id:
        print(f"  [失败] 提交失败 HTTP {st}: {run_body}")
        return False

    print(f"  [排队] task_id={task_id}")
    poll_sec = 2.0 if engine == "ai" else 4.0
    while True:
        elapsed = round(time.monotonic() - t0)
        if elapsed > max_wait_sec:
            print(f"  [超时] {target_id}/{engine} 超过 {max_wait_sec}s (task_id={task_id})")
            return False
        time.sleep(poll_sec)
        try:
            p_st, p_body = query_upstream_progress(kind, str(task_id), timeout=20.0)
        except Exception as exc:
            print(f"    · [{elapsed:4d}s] 轮询瞬时抖动忽略: {exc}")
            continue
        if p_st == 200:
            state = str(p_body.get("state") or "")
            prog = p_body.get("progress")
            stage = p_body.get("stage") or state
            print(f"    · [{elapsed:4d}s] state={state} progress={prog}% stage={stage}")
            if state == "SUCCESS":
                break
            if state == "FAILURE":
                print(f"  [失败] 远端返回 FAILURE: {p_body}")
                return False

    print(f"  [拉取] 正在下载并解析轻量成果包 (task_id={task_id}) ...")
    bundle = build_upstream_bundle(kind, str(task_id))

    # 后台预跑需等待异步任务结束，避免归档时仅保存了断面、缺失全部淹没图。
    if bundle.get("inundationPending"):
        deadline = time.monotonic() + 240
        while True:
            job = query_or_start_inundation_job(kind, str(task_id))
            if job["state"] == "ready":
                bundle["inundationStats"] = job["inundationStats"]
                bundle["inundationPending"] = False
                break
            if job["state"] == "error" or time.monotonic() >= deadline:
                print(f"  [失败] 淹没帧归档失败：{job.get('error', '等待超时')}")
                return False
            time.sleep(0.5)

    # 若服务端已光栅化出逐时淹没 PNG 帧与探针，同步归档至 public/data/v4/inundation/{task_id}/ 供纯静态直读
    src_frames_dir = os.path.join(CACHE_FRAMES_ROOT, str(task_id))
    dst_frames_dir = os.path.join(STATIC_INUND_ROOT, str(task_id))
    inund = bundle.get("inundationStats")
    if os.path.isdir(src_frames_dir) and isinstance(inund, dict) and str(inund.get("hmaxImageUrl", "")).startswith("/api/"):
        if os.path.exists(dst_frames_dir):
            shutil.rmtree(dst_frames_dir)
        shutil.copytree(src_frames_dir, dst_frames_dir, ignore=shutil.ignore_patterns("probe.json"))
        with open(os.path.join(src_frames_dir, "probe.json"), "rb") as src:
            with open(os.path.join(dst_frames_dir, "probe.json.gz"), "wb") as dst:
                dst.write(gzip.compress(src.read(), compresslevel=5, mtime=0))
        static_prefix = f"data/v4/inundation/{task_id}"
        inund["hmaxImageUrl"] = f"{static_prefix}/hmax.png"
        inund["probeUrl"] = f"{static_prefix}/probe.json.gz"
        inund["manifestUrl"] = f"{static_prefix}/manifest.json"
        for fr in inund.get("hourlyFrames") or []:
            if isinstance(fr, dict) and fr.get("frameFile"):
                fr["imageUrl"] = f"{static_prefix}/{fr['frameFile']}"

        with open(os.path.join(dst_frames_dir, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump(inund, f, ensure_ascii=False, separators=(",", ":"))

    bundle.update({
        "scenarioId": target_id,
        "scenarioName": spec["name"],
        "engine": engine,
        "startTime": spec["startTime"],
        "endTime": eff_end,
        "solverStartTime": solver_start if used_clim_proxy else spec["startTime"],
        "horizonHours": eff_hours,
        "reservoirRelease": {k: v[:eff_hours] for k, v in spec["release"].items()},
        "computedAt": datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S"),
        "elapsedSeconds": round(time.monotonic() - t0, 1),
    })

    os.makedirs(out_dir, exist_ok=True)
    with open(out_file, "w", encoding="utf-8") as f:
        json.dump(bundle, f, ensure_ascii=False, indent=2)
    kb = os.path.getsize(out_file) / 1024.0
    print(f"  [完成] 已落盘 public/data/v4/precomputed/{target_id}/{engine}.json ({kb:.1f} KB, 用时 {bundle['elapsedSeconds']}s)")
    rebuild_precomputed_index()
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="预跑并固化 V4 默认与历史模型成果")
    parser.add_argument("--targets", nargs="+", default=DEFAULT_TARGETS, help="要预跑的情景 ID 列表")
    parser.add_argument("--engines", nargs="+", choices=["ai", "mech"], default=["ai", "mech"], help="要预跑的模型引擎")
    parser.add_argument("--force", action="store_true", help="强制覆盖已存在的预跑成果")
    parser.add_argument("--probe-only", action="store_true", help="仅探测远端模型连通性")
    args = parser.parse_args()

    print("=== 探活外部真实模型服务 ===")
    probe = probe_upstream_models()
    print(json.dumps(probe, ensure_ascii=False, indent=2))
    if args.probe_only:
        return 0

    ok_all = True
    # 先统一跑完速度快的 AI 引擎，再跑耗时较长的机理引擎
    ordered_engines = sorted(args.engines, key=lambda e: 0 if e == "ai" else 1)
    for eng in ordered_engines:
        if eng == "ai" and not probe.get("ai", {}).get("reachable"):
            print("[警告] AI 模型服务当前不可达，跳过 AI 预跑")
            ok_all = False
            continue
        if eng == "mech" and not probe.get("mechanistic", {}).get("reachable"):
            print("[警告] 机理模型服务当前不可达，跳过机理预跑")
            ok_all = False
            continue
        for tid in args.targets:
            ok = run_one(tid, eng, force=args.force)
            if not ok:
                ok_all = False

    manifest = rebuild_precomputed_index()
    print(f"=== 预跑索引已更新：共覆盖 {len(manifest['scenarios'])} 个情景 ===")
    return 0 if ok_all else 1


if __name__ == "__main__":
    raise SystemExit(main())
