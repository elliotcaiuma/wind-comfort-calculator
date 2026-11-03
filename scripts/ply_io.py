#!/usr/bin/env python3
"""General PLY reader for *uploaded* geometry.

The solve path reads an arbitrary uploaded PLY (SolidWorks `demo-geometry/demo-1.PLY`
is binary little-endian, `property float x/y/z` on the vertex element and
`uchar red/green/blue/alpha` + `property list uchar int vertex_indices` on the face
element). The narrow `read_simple_ply` in `ply2stl.py` is tuned to
`generate_building_ply.py`'s colourless format and would read the first colour byte
as the face count, misparsing the mesh. This reader is general: ASCII or binary
(little/big endian), arbitrary per-element properties, and it finds the x/y/z
floats and the vertex_indices list by *name* rather than assuming a layout.

Returns `(verts, faces)` — verts a list of `(x, y, z)` float tuples in **FOAM
order** (no remap; the PLY is already FOAM z-up), faces a list of `(i, j, k)`
triangles. No numpy, no OpenFOAM — stdlib only.
"""
from __future__ import annotations

import struct
from pathlib import Path

# PLY scalar type name -> (size in bytes, struct format char).
_SCALAR = {
    "char": (1, "b"), "uchar": (1, "B"),
    "short": (2, "h"), "ushort": (2, "H"),
    "int": (4, "i"), "uint": (4, "I"),
    "float": (4, "f"), "double": (8, "d"),
}

# A decoded `property` line: ("list", count_type, item_type, name) or
# ("scalar", type, name, "").
_Prop = tuple[str, str, str, str]


def _header(data: bytes) -> tuple[bool, str, list[_Prop], int, list[_Prop], int, int]:
    """Parse the ASCII header. Returns (is_ascii, endian, vprops, nv, fprops, nf,
    offset) — endian is "<"/">" (only meaningful when not is_ascii), vprops/fprops
    are the vertex/face property lists, nv/nf the element counts, and offset the
    byte where the binary body starts (or the ASCII body's first line)."""
    fmt = "ascii"
    vprops: list[_Prop] = []
    fprops: list[_Prop] = []
    nv = nf = 0
    cur = ""
    i = 0
    while True:
        j = data.index(b"\n", i)
        line = data[i:j].decode("ascii", errors="replace").rstrip("\r")
        i = j + 1
        if line == "end_header":
            break
        parts = line.split()
        if not parts or parts[0] in ("comment", "obj_info"):
            continue
        if parts[0] == "format":
            fmt = parts[1]
        elif parts[0] == "element":
            cur = parts[1]
            if parts[1] == "vertex":
                nv = int(parts[2])
            elif parts[1] == "face":
                nf = int(parts[2])
        elif parts[0] == "property" and cur in ("vertex", "face"):
            if parts[1] == "list":
                prop: _Prop = ("list", parts[2], parts[3], parts[4])
            else:
                prop = ("scalar", parts[1], parts[2], "")
            (vprops if cur == "vertex" else fprops).append(prop)
    if nv == 0 and nf == 0:
        raise ValueError("not a vertex/face PLY (no vertex + face elements)")
    endian = {"ascii": "<", "binary_little_endian": "<", "binary_big_endian": ">"}[fmt]
    return fmt == "ascii", endian, vprops, nv, fprops, nf, i


def _scalar_size(t: str) -> int:
    if t not in _SCALAR:
        raise ValueError(f"unsupported PLY scalar type: {t}")
    return _SCALAR[t][0]


def _vertex_offsets(props: list[_Prop]) -> tuple[list[int], list[str]]:
    """(Byte offsets, struct format chars) of the x/y/z scalars within a binary
    vertex record — honouring each scalar's own type (float/double/…), not a
    hardcoded `float`."""
    offs: dict[str, int] = {}
    fmt: dict[str, str] = {}
    o = 0
    for prop in props:
        if prop[0] != "scalar":
            raise ValueError(f"unexpected list property on vertex element: {prop}")
        typ, name = prop[1], prop[2]
        offs[name] = o
        fmt[name] = _SCALAR[typ][1]
        o += _scalar_size(typ)
    for axis in ("x", "y", "z"):
        if axis not in offs:
            raise ValueError(f"vertex element missing property {axis!r}")
    return [offs["x"], offs["y"], offs["z"]], [fmt["x"], fmt["y"], fmt["z"]]


def _face_layout(props: list[_Prop]) -> tuple[int, str, str, int]:
    """For a binary face record: (pre-list scalar byte size, count type, item
    type, count size) — everything before the vertex_indices list, and the list's
    own count/item scalar types (honoured, not hardcoded to int)."""
    pre = 0
    count_type = ""
    item_type = ""
    for prop in props:
        if prop[0] == "scalar":
            pre += _scalar_size(prop[1])
        else:
            count_type = prop[1]  # the list's count type
            item_type = prop[2]  # the list's item type
    if count_type == "":
        raise ValueError("face element missing vertex_indices list")
    return pre, count_type, item_type, _scalar_size(count_type)


def _ascii_indices(props: list[_Prop]) -> list[int]:
    """Token indices of x/y/z within an ASCII vertex record (by property name)."""
    names = [prop[2] for prop in props if prop[0] == "scalar"]
    out = []
    for axis in ("x", "y", "z"):
        if axis not in names:
            raise ValueError(f"vertex element missing property {axis!r}")
        out.append(names.index(axis))
    return out


def _ascii_face_list_index(props: list[_Prop]) -> int:
    """Token index of the face's vertex_indices list count within an ASCII face
    record — skipping any scalar properties (e.g. face colour) that precede it."""
    for idx, prop in enumerate(props):
        if prop[0] == "list":
            return idx
    raise ValueError("face element missing vertex_indices list")


def read_ply(path: Path) -> tuple[list[tuple[float, float, float]], list[tuple[int, int, int]]]:
    with open(path, "rb") as f:
        data = f.read()
    is_ascii, endian, vprops, nv, fprops, nf, off = _header(data)

    # ---- ASCII ----
    if is_ascii:
        body = data[off:].decode("ascii", errors="replace").splitlines()
        vi = _ascii_indices(vprops)
        verts: list[tuple[float, float, float]] = []
        cur = 0
        for _ in range(nv):
            toks = body[cur].split()
            cur += 1
            verts.append((float(toks[vi[0]]), float(toks[vi[1]]), float(toks[vi[2]])))
        faces: list[tuple[int, int, int]] = []
        fi = _ascii_face_list_index(fprops)
        for _ in range(nf):
            toks = body[cur].split()
            cur += 1
            cnt = int(toks[fi])
            if cnt != 3:
                raise ValueError(f"expected triangle faces (got {cnt}-gon)")
            faces.append((int(toks[fi + 1]), int(toks[fi + 2]), int(toks[fi + 3])))
        return verts, faces

    # ---- binary ----
    (xo, yo, zo), (xf, yf, zf) = _vertex_offsets(vprops)
    vstride = sum(_scalar_size(p[1]) for p in vprops if p[0] == "scalar")
    verts = []
    pos = off
    for _ in range(nv):
        verts.append(
            (
                struct.unpack_from(endian + xf, data, pos + xo)[0],
                struct.unpack_from(endian + yf, data, pos + yo)[0],
                struct.unpack_from(endian + zf, data, pos + zo)[0],
            )
        )
        pos += vstride

    pre, ctype, itype, csize = _face_layout(fprops)
    cf = _SCALAR[ctype][1]
    item = _SCALAR[itype][1]
    isize = _scalar_size(itype)
    faces = []
    for _ in range(nf):
        cnt = struct.unpack_from(endian + cf, data, pos + pre)[0]
        if cnt != 3:
            raise ValueError(f"expected triangle faces (got {cnt}-gon)")
        i0, i1, i2 = struct.unpack_from(endian + item * 3, data, pos + pre + csize)
        faces.append((i0, i1, i2))
        pos += pre + csize + cnt * isize
    return verts, faces
