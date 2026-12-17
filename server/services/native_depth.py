"""On-demand triangle data for the existing MapLibre views (no lab server needed)."""
from __future__ import annotations

import array
import gzip
import hashlib
import json
import math
import re
import struct
import threading
import zipfile
from functools import lru_cache
from pathlib import Path

from . import hdf5_lite as nc
from .mesh_rasterizer import MIN_FLOOD_DEPTH_M, get_anuga_lut

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / 'cache'
MESH = ROOT / 'assets/anuga_native.bin.gz'
# SHA256 prefix of x, y and volumes in the validated topology (119.77,30.24,120.13,30.87).
MESH_ID = 'b447c1a2e7e159c6'


class DepthSource:
    def __init__(self, path: Path):
        self.path = path
        self.n = get_anuga_lut().n_cells
        self.names = []
        if path.suffix == '.nc':
            raw = path.read_bytes()
            geo = nc.read_hdf5_datasets(raw, wanted={'x', 'y', 'volumes'})
            signature = hashlib.sha256()
            for name in ('x', 'y', 'volumes'):
                signature.update(geo[name][1])
            if not signature.hexdigest().startswith(MESH_ID):
                raise ValueError('模型三角网格已变更')
            self.index, self.filters = nc.depth_index(raw, self.n)
            self.hours = len(self.index)
        else:
            with zipfile.ZipFile(path) as archive:
                self.names = sorted(name for name in archive.namelist()
                                    if name.endswith('.json') and 'hmax' not in name.lower()
                                    and not Path(name).name.startswith('.'))
            self.hours = len(self.names)
        self.lock = threading.Lock()
        self.started = False
        self.envelope = None
        self.failed = False

    def row(self, hour: int):
        if not 1 <= hour <= self.hours:
            raise ValueError('时刻越界')
        if self.names:
            with zipfile.ZipFile(self.path) as archive:
                values = json.loads(archive.read(self.names[hour - 1]))
            if isinstance(values, dict):
                values = values.get('depth') or values.get('height_c') or values.get('values')
        else:
            values = array.array('f')
            for start, (data, mask) in sorted(self.index[hour - 1].items()):
                if len(values) != start:
                    raise ValueError('水深块错位')
                buf = nc._apply_reverse_filters(data, mask, self.filters, 4)
                values.frombytes(buf[:4 * (self.n - start)])
        if len(values) != self.n:
            raise ValueError('水深单元数不一致')
        return values

    def build_max(self):
        try:
            peaks = {}
            for hour in range(1, self.hours + 1):
                for cell, depth in enumerate(self.row(hour)):
                    if MIN_FLOOD_DEPTH_M <= depth < math.inf and depth > peaks.get(cell, 0):
                        peaks[cell] = depth
            self.envelope = pack(peaks.items())
        except Exception:
            self.failed = True


def pack(items):
    # [channel-excluded and all-water stats][uint32 IDs with channel bit][uint16 cm].
    lut = get_anuga_lut()
    ids, depths = array.array('I'), array.array('H')
    groups = [[0, 0., 0., 0., 0.] for _ in range(2)]
    for cell, depth in items:
        flags = lut.cell_flags[cell]
        area = lut.cell_area_m2[cell]
        channel = flags & 1
        ids.append(cell | (channel << 31))
        depths.append(min(65535, round(depth * 100)))
        group = groups[channel]
        group[0] += 1
        group[1] += area
        group[2] = max(group[2], depth)
        if flags & 2:
            group[3] += area * depth
        elif flags & 4:
            group[4] += area * depth
    header = b''.join(struct.pack('<Idddd', n, a / 1e6, d, nh / 1e4, bh / 1e4)
                      for n, a, d, nh, bh in groups)
    return gzip.compress(header + ids.tobytes() + depths.tobytes(), 2, mtime=0)


@lru_cache(maxsize=3)
def source(path, mtime):
    return DepthSource(path)


@lru_cache(maxsize=16)
def frame(path, mtime, hour):
    values = source(path, mtime).row(hour)
    return pack((i, d) for i, d in enumerate(values) if MIN_FLOOD_DEPTH_M <= d < math.inf)


def native_response(task_id, part):
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,96}', task_id):
        return 400, b'', {}
    headers = {'Content-Encoding': 'gzip', 'Cache-Control': 'private, max-age=86400'}
    try:
        if task_id == 'grid' and part == MESH_ID:
            return 200, MESH.read_bytes(), headers
        path = CACHE / 'surface_depth_ncs' / (task_id + '.nc')
        if not path.exists():
            path = CACHE / 'inundation_zips' / (task_id + '.zip')
        if not path.exists():
            return 404, b'', {}
        key = (path, path.stat().st_mtime_ns)
        if part == 'max':
            obj = source(*key)
            with obj.lock:
                if not obj.started:
                    obj.started = True
                    threading.Thread(target=obj.build_max, daemon=True).start()
            if obj.failed:
                return 422, b'', {}
            if obj.envelope is None:
                return 202, b'', {'Cache-Control': 'no-store'}
            payload = obj.envelope
        else:
            payload = frame(*key, int(part))
        return 200, payload, headers
    except (OSError, ValueError, TypeError, KeyError, IndexError, zipfile.BadZipFile, struct.error):
        return 422, b'', {}
