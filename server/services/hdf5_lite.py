# -*- coding: utf-8 -*-
"""零第三方依赖的轻量 HDF5 / NetCDF-4 数据集读取器（仅依赖 Python 标准库 struct + zlib + array）。

专用于解析 AI 洪涝大模型 (:10004 River-GFNO) 输出的 `surface_depth.nc`（CF-1.8 UGRID-1.0）：
- 支持 HDF5 Superblock v0 / v1 / v2 / v3
- 支持 Object Header v1 / v2（含 OCHK 续块、紧凑 Link 消息及 FRHP Fractal Heap + BTHD B-tree v2 密集链接）
- 支持 Contiguous 与 Chunked (B-tree v1 `TREE`) 数据布局
- 支持 NetCDF-4 标准压缩管道：Byte-Shuffle (filter_id=2) + Deflate/zlib (filter_id=1)
"""
from __future__ import annotations

import array
import struct
import zlib
from typing import Any


def _unshuffle(raw: bytes | bytearray, elem_size: int) -> bytearray:
    if elem_size <= 1 or not raw:
        return bytearray(raw)
    n = len(raw) // elem_size
    out = bytearray(len(raw))
    for b in range(elem_size):
        out[b::elem_size] = raw[b * n : (b + 1) * n]
    return out


def _read_ohdr_messages(buf: bytes, addr: int) -> list[tuple[int, int, bytes]]:
    if buf[addr : addr + 4] == b"OHDR":
        flags = buf[addr + 5]
        pos = addr + 6
        if flags & 0x20:
            pos += 16
        if flags & 0x10:
            pos += 4
        w = 1 << (flags & 0x03)
        c0_size = int.from_bytes(buf[pos : pos + w], "little")
        pos += w
        track_order = bool(flags & 0x04)
        chunks = [(pos, pos + c0_size)]
        visited: set[int] = set()
        msgs: list[tuple[int, int, bytes]] = []
        while chunks:
            cp, ce = chunks.pop(0)
            p = cp
            while p + 4 <= ce:
                mtype = buf[p]
                msize = struct.unpack_from("<H", buf, p + 1)[0]
                mflags = buf[p + 3]
                hlen = 4 + (2 if track_order else 0)
                mdata = buf[p + hlen : p + hlen + msize]
                p += hlen + msize
                if mtype == 0x00:
                    continue
                if mtype == 0x10:
                    ca, cl = struct.unpack_from("<QQ", mdata, 0)
                    if ca not in visited and buf[ca : ca + 4] == b"OCHK":
                        visited.add(ca)
                        chunks.append((ca + 4, ca + cl - 4))
                else:
                    msgs.append((mtype, mflags, mdata))
        return msgs

    # HDF5 Object Header v1 fallback
    ver = buf[addr]
    if ver != 1:
        raise ValueError(f"不支持的 HDF5 Object Header @ 0x{addr:x}")
    num_msgs = struct.unpack_from("<H", buf, addr + 2)[0]
    hdr_size = struct.unpack_from("<I", buf, addr + 8)[0]
    pos = addr + 16
    chunks = [(pos, pos + hdr_size)]
    visited = set()
    msgs = []
    seen = 0
    while chunks and seen < num_msgs + 64:
        cp, ce = chunks.pop(0)
        p = cp
        while p + 8 <= ce:
            mtype, msize = struct.unpack_from("<HH", buf, p)
            mflags = buf[p + 4]
            mdata = buf[p + 8 : p + 8 + msize]
            p += 8 + msize
            seen += 1
            if mtype == 0x00:
                continue
            if mtype == 0x10:
                ca, cl = struct.unpack_from("<QQ", mdata, 0)
                if ca not in visited:
                    visited.add(ca)
                    chunks.append((ca, ca + cl))
            else:
                msgs.append((mtype, mflags, mdata))
    return msgs


def _parse_link_message(mdata: bytes) -> tuple[str, int | None]:
    lflags = mdata[1]
    q = 2
    ltype = 0
    if lflags & 0x08:
        ltype = mdata[q]
        q += 1
    if lflags & 0x04:
        q += 8
    if lflags & 0x10:
        q += 1
    nw = 1 << (lflags & 0x03)
    nlen = int.from_bytes(mdata[q : q + nw], "little")
    q += nw
    name = mdata[q : q + nlen].decode("utf-8", errors="replace")
    q += nlen
    target = struct.unpack_from("<Q", mdata, q)[0] if ltype == 0 else None
    return name, target


def _collect_btree_v2_records(buf: bytes, bthd_addr: int) -> list[bytes]:
    if buf[bthd_addr : bthd_addr + 4] != b"BTHD":
        return []
    rec_size = struct.unpack_from("<H", buf, bthd_addr + 10)[0]
    depth = struct.unpack_from("<H", buf, bthd_addr + 12)[0]
    root_addr = struct.unpack_from("<Q", buf, bthd_addr + 16)[0]
    num_recs_root = struct.unpack_from("<H", buf, bthd_addr + 24)[0]
    if root_addr == 0xFFFFFFFFFFFFFFFF:
        return []

    records: list[bytes] = []
    stack: list[tuple[int, int, int]] = [(root_addr, num_recs_root, depth)]
    while stack:
        naddr, nrecs, lv = stack.pop()
        sig = buf[naddr : naddr + 4]
        p = naddr + 6
        for _ in range(nrecs):
            records.append(buf[p : p + rec_size])
            p += rec_size
        if lv > 0 and sig == b"BTIN":
            # Child pointers follow records in BTIN; for small NetCDF-4 link counts depth is typically 0
            for _ in range(nrecs + 1):
                if p + 10 > len(buf):
                    break
                c_addr = struct.unpack_from("<Q", buf, p)[0]
                c_nrec = buf[p + 8]
                p += 9 + (2 if lv > 1 else 0)
                if c_addr and c_addr != 0xFFFFFFFFFFFFFFFF:
                    stack.append((c_addr, c_nrec, lv - 1))
    return records


def _list_group_links(buf: bytes, group_ohdr_addr: int) -> dict[str, int]:
    msgs = _read_ohdr_messages(buf, group_ohdr_addr)
    links: dict[str, int] = {}
    for mt, _, md in msgs:
        if mt == 0x06:  # Compact Link Message
            nm, tgt = _parse_link_message(md)
            if tgt is not None:
                links[nm] = tgt
        elif mt == 0x02:  # Dense Link Info -> Fractal Heap + B-tree v2
            lflags = md[1]
            p = 2 + (8 if (lflags & 0x01) else 0)
            fh_addr, bt_addr = struct.unpack_from("<QQ", md, p)
            if fh_addr == 0xFFFFFFFFFFFFFFFF or bt_addr == 0xFFFFFFFFFFFFFFFF:
                continue
            if buf[fh_addr : fh_addr + 4] != b"FRHP":
                continue
            max_heap_bits = struct.unpack_from("<H", buf, fh_addr + 128)[0]
            root_blk = struct.unpack_from("<Q", buf, fh_addr + 132)[0]
            curr_rows = struct.unpack_from("<H", buf, fh_addr + 140)[0]
            off_mask = (1 << max_heap_bits) - 1
            recs = _collect_btree_v2_records(buf, bt_addr)
            if curr_rows == 0 and buf[root_blk : root_blk + 4] == b"FHDB":
                for rec in recs:
                    val = int.from_bytes(rec[4:], "little")
                    obj_off = (val >> 8) & off_mask
                    obj_len = (val >> (8 + max_heap_bits)) & 0xFFFF
                    nm, tgt = _parse_link_message(buf[root_blk + obj_off : root_blk + obj_off + obj_len])
                    if tgt is not None:
                        links[nm] = tgt
    return links


def _read_btree_v1_data_chunks(buf: bytes, tree_addr: int, ndims_plus_1: int) -> list[tuple[bytes, int, tuple[int, ...]]]:
    out: list[tuple[bytes, int, tuple[int, ...]]] = []
    stack = [tree_addr]
    key_size = 8 + ndims_plus_1 * 8
    while stack:
        addr = stack.pop()
        if buf[addr : addr + 4] != b"TREE":
            raise ValueError(f"无效的 HDF5 数据块 B-tree @ 0x{addr:x}")
        level = buf[addr + 5]
        entries = struct.unpack_from("<H", buf, addr + 6)[0]
        p = addr + 24
        for _ in range(entries):
            csize, fmask = struct.unpack_from("<II", buf, p)
            coords = struct.unpack_from(f"<{ndims_plus_1}Q", buf, p + 8)
            child = struct.unpack_from("<Q", buf, p + key_size)[0]
            p += key_size + 8
            if level > 0:
                stack.append(child)
            else:
                out.append((buf[child : child + csize], fmask, coords[:-1]))
    return out


def _apply_reverse_filters(
    cbytes: bytes | bytearray,
    fmask: int,
    filters: list[tuple[int, tuple[int, ...]]],
    elem_size: int,
) -> bytes | bytearray:
    data: bytes | bytearray = cbytes
    for idx in range(len(filters) - 1, -1, -1):
        if fmask & (1 << idx):
            continue
        fid, cd = filters[idx]
        if fid == 1:  # deflate
            data = zlib.decompress(data)
        elif fid == 2:  # shuffle
            data = _unshuffle(data, cd[0] if cd else elem_size)
        elif fid == 3:  # fletcher32
            data = data[:-4]
        else:
            raise NotImplementedError(f"未支持的 HDF5 Filter ID: {fid}")
    return data


def read_hdf5_datasets(raw_bytes: bytes, wanted: set[str] | None = None) -> dict[str, tuple[tuple[int, ...], array.array[Any]]]:
    """从 HDF5/NetCDF-4 二进制字节流中提取指定（或全部）数值数据集，返回 `{name: (shape, flat_array)}`。"""
    if raw_bytes[:8] != b"\x89HDF\r\n\x1a\n":
        raise ValueError("非有效的 HDF5 / NetCDF-4 文件头")

    sb_ver = raw_bytes[8]
    if sb_ver in (2, 3):
        root_ohdr = struct.unpack_from("<Q", raw_bytes, 36)[0]
    elif sb_ver in (0, 1):
        off_size = raw_bytes[13]
        len_size = raw_bytes[14]
        p = 24 + (4 if sb_ver == 1 else 0) + 4 * off_size
        # Root group symbol table entry -> object header address at +off_size
        root_ohdr = int.from_bytes(raw_bytes[p + off_size : p + 2 * off_size], "little")
    else:
        raise ValueError(f"未知的 HDF5 Superblock 版本: {sb_ver}")

    links = _list_group_links(raw_bytes, root_ohdr)
    result: dict[str, tuple[tuple[int, ...], array.array[Any]]] = {}

    for name, ohdr_addr in links.items():
        if wanted is not None and name not in wanted:
            continue
        msgs = _read_ohdr_messages(raw_bytes, ohdr_addr)
        shape: tuple[int, ...] = ()
        dtype_cls = -1
        elem_size = 0
        signed = True
        layout_cls = 0
        data_addr = 0xFFFFFFFFFFFFFFFF
        chunk_dims: tuple[int, ...] = ()
        filters: list[tuple[int, tuple[int, ...]]] = []

        for mt, _, md in msgs:
            if mt == 0x01:  # Dataspace
                ver = md[0]
                nd = md[1]
                p = 4 if ver == 2 else 8
                shape = struct.unpack_from(f"<{nd}Q", md, p) if nd > 0 else ()
            elif mt == 0x03:  # Datatype
                dtype_cls = md[0] & 0x0F
                bf0 = md[1]
                elem_size = struct.unpack_from("<I", md, 4)[0]
                if dtype_cls == 0:
                    signed = bool(bf0 & 0x08)
            elif mt == 0x08:  # Data Layout
                lver = md[0]
                if lver >= 3:
                    layout_cls = md[1]
                    if layout_cls == 1:
                        data_addr = struct.unpack_from("<Q", md, 2)[0]
                    elif layout_cls == 2:
                        nd_p1 = md[2]
                        data_addr = struct.unpack_from("<Q", md, 3)[0]
                        chunk_dims = struct.unpack_from(f"<{nd_p1}I", md, 11)
            elif mt == 0x0B:  # Filter Pipeline
                fver = md[0]
                nfilt = md[1]
                p = 2 if fver == 2 else 8
                for _ in range(nfilt):
                    fid = struct.unpack_from("<H", md, p)[0]
                    p += 2
                    nlen = 0
                    if fver == 1 or fid >= 256:
                        nlen = struct.unpack_from("<H", md, p)[0]
                        p += 2
                    _, ncd = struct.unpack_from("<HH", md, p)
                    p += 4
                    if nlen:
                        p += nlen + ((8 - (nlen % 8)) % 8 if fver == 1 else 0)
                    cd = struct.unpack_from(f"<{ncd}I", md, p) if ncd else ()
                    p += ncd * 4
                    if fver == 1 and (ncd % 2 == 1):
                        p += 4
                    filters.append((fid, cd))

        type_map = {
            (1, 4): "f",
            (1, 8): "d",
            (0, 4): "i" if signed else "I",
            (0, 8): "q" if signed else "Q",
            (0, 2): "h" if signed else "H",
            (0, 1): "b" if signed else "B",
        }
        tc = type_map.get((dtype_cls, elem_size))
        if not tc or not shape or data_addr == 0xFFFFFFFFFFFFFFFF:
            continue

        total_elems = 1
        for d in shape:
            total_elems *= d

        if layout_cls == 1:
            raw_full: bytes | bytearray = raw_bytes[data_addr : data_addr + total_elems * elem_size]
        elif layout_cls == 2:
            nd = len(shape)
            cdims = chunk_dims[:-1]
            chunks = _read_btree_v1_data_chunks(raw_bytes, data_addr, nd + 1)
            if len(chunks) == 1 and cdims == shape:
                cbytes, fmask, _ = chunks[0]
                raw_full = _apply_reverse_filters(cbytes, fmask, filters, elem_size)
            elif nd == 1:
                (n0,) = shape
                (c0_len,) = cdims
                full_ba = bytearray(n0 * elem_size)
                for cbytes, fmask, (i0,) in chunks:
                    dec = _apply_reverse_filters(cbytes, fmask, filters, elem_size)
                    copy_b = min(c0_len, n0 - i0) * elem_size
                    dst = i0 * elem_size
                    full_ba[dst : dst + copy_b] = dec[:copy_b]
                raw_full = full_ba
            elif nd == 2:
                rows, cols = shape
                c_rows, c_cols = cdims
                full_ba = bytearray(rows * cols * elem_size)
                row_stride = cols * elem_size
                src_stride = c_cols * elem_size
                for cbytes, fmask, (r0, c0) in chunks:
                    dec = _apply_reverse_filters(cbytes, fmask, filters, elem_size)
                    copy_r = min(c_rows, rows - r0)
                    copy_c = min(c_cols, cols - c0)
                    copy_b = copy_c * elem_size
                    for dr in range(copy_r):
                        dst_off = (r0 + dr) * row_stride + c0 * elem_size
                        src_off = dr * src_stride
                        full_ba[dst_off : dst_off + copy_b] = dec[src_off : src_off + copy_b]
                raw_full = full_ba
            else:
                continue
        else:
            continue

        arr: array.array[Any] = array.array(tc)
        arr.frombytes(raw_full[: total_elems * elem_size])
        result[name] = (shape, arr)

    return result


def depth_index(raw, cells_expected):
    # This preview supports the actual CF NC layout: little-endian float32,
    # independent (1, blockWidth) chunks, shuffle + deflate, v1 chunk tree.
    v = raw[8]
    if v in (2, 3):
        root = struct.unpack_from('<Q', raw, 36)[0]
    else:
        off = 24 + (4 if v == 1 else 0) + 4 * raw[13] + raw[13]
        root = int.from_bytes(raw[off:off+raw[13]], 'little')
    addr = _list_group_links(raw, root)['depth']
    msgs = {t: data for t, _, data in _read_ohdr_messages(raw, addr)}
    space, dtype, layout = msgs[1], msgs[3], msgs[8]
    hours, cells = struct.unpack_from('<QQ',space,4 if space[0]==2 else 8)
    if (space[1] != 2 or cells != cells_expected or dtype[0]&15 != 1 or dtype[1]&1 or
            int.from_bytes(dtype[4:8],'little') != 4 or layout[1:3] != b'\x02\x03'):
        raise ValueError('水深格式不是平台支持的三角网 NC')
    tree, rows, cols, size = struct.unpack_from('<QIII',layout,3)
    if rows != 1 or size != 4 or not cols:
        raise ValueError('文件没有按单小时分块')
    pipeline = msgs.get(11, b'\x02\x00')
    ver, count = pipeline[:2]
    pos = 2 if ver==2 else 8
    filters = []
    for _ in range(count):
        fid = int.from_bytes(pipeline[pos:pos+2],'little'); pos+=2
        name_len=0
        if ver==1 or fid>=256:
            name_len=int.from_bytes(pipeline[pos:pos+2],'little'); pos+=2
        n=struct.unpack_from('<H',pipeline,pos+2)[0];pos+=4
        pos+=((name_len+7)//8*8 if ver==1 else name_len)
        filters.append((fid,struct.unpack_from(f'<{n}I',pipeline,pos)))
        pos+=4*(n+(n%2 if ver==1 else 0))
    index = [{} for _ in range(hours)]
    for data, mask, (row,col) in _read_btree_v1_data_chunks(raw,tree,3):
        index[row][col]=(data,mask)
    if any(sorted(row)!=list(range(0,cells,cols)) for row in index):
        raise ValueError('水深块不完整')
    return index, filters
