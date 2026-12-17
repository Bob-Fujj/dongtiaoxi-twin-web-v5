"""离线核验白海豚静态图、逐时水深和三角网探针：python3 -m server.scripts.check_inundation。"""
from __future__ import annotations

import gzip
import json
from pathlib import Path

from PIL import Image, ImageChops

from server.services.mesh_rasterizer import RASTER_VERSION
from server.services.model_proxy import get_precomputed_bundle, query_or_start_inundation_job


def check() -> None:
    public = Path(__file__).resolve().parents[2] / "public"
    run = get_precomputed_bundle("HIS-2026", "ai")
    stats = run["inundationStats"]
    assert stats["taskId"] == run["taskId"] and stats["rasterVersion"] == RASTER_VERSION
    assert json.loads((public / stats["manifestUrl"]).read_bytes()) == stats
    assert query_or_start_inundation_job("ai", run["taskId"])["inundationStats"] == stats
    frames = stats["hourlyFrames"]
    assert [f["hour"] for f in frames] == list(range(1, run["horizonHours"] + 1))
    assert frames[stats["peakAreaHour"] - 1]["inundatedAreaKm2"] == stats["peakAreaKm2"]
    with gzip.open(public / stats["probeUrl"], "rt") as fp:
        probes = json.load(fp)
    assert probes["bbox"] == stats["bbox"] and probes["taskId"] == run["taskId"]
    size = (probes["cols"], probes["rows"])
    assert size == (stats["width"], stats["height"])
    pixels = [(int(i), probes["cells"][str(c)]) for i, c in probes["pixelCells"].items()]
    envelope = Image.new("L", size)
    for f in frames:
        with Image.open(public / f["imageUrl"]) as image:
            assert image.mode == "P" and image.size == size
            raw = image.tobytes()
            hour = f["hour"]
            # PNG 每个着色像素必须有对应时刻的湿单元，反之亦然。
            assert len(raw) - raw.count(0) == sum(rec[hour + 1] >= 5 for _, rec in pixels), hour
            assert all(bool(raw[p]) == (rec[hour + 1] >= 5) for p, rec in pixels), hour
            envelope = ImageChops.lighter(envelope, Image.frombytes("L", size, raw))
    with Image.open(public / stats["hmaxImageUrl"]) as image:
        assert envelope.tobytes() == image.tobytes()
    print(f"OK: {len(frames)} 帧、{len(pixels)} 个包络像素、峰值 T+{stats['peakAreaHour']}h")


if __name__ == "__main__":
    check()
