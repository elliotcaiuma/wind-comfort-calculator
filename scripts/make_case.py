#!/usr/bin/env python3
"""Fill data/case_template/ into a ready-to-run OpenFOAM case.

Two stages, mirroring run_case.sh's execution order:

  prepare (before snappy):
      python3 scripts/make_case.py --case-dir DIR --building tower \
          --facade smooth --speed 10 --az 270 --el 0 \
          [--iters 500] [--procs 16] [--build-level 3] \
          [--domain-factor 2] [--base-cell 2]
      Copies the template into DIR and fills every direction/speed token:
      inlet vector, turbulence (I = 1%, scaled from the RTWT cube case),
      Aref/lRef/CofR, forceCoeffs axes, the domain box (domain_factor x
      building-height margin in all directions, ground at z=0), the wake
      refinement box, locationInMesh, and the pressure anchor face (main
      outflow face). Converts the building PLY to constant/triSurface/
      bldg.stl and writes case_info.json. The wall-patch tokens
      (@WALL_PATCHES@, @WALLS_*) are left — the patch names only exist
      after snappyHexMesh.

  finalise (after snappyHexMesh, before decomposePar):
      python3 scripts/make_case.py --case-dir DIR --finalise \
          [--wall-patches bldg1 bldg2 ...]
      Reads the wall patch names from constant/polyMesh/boundary (or the
      command line) and fills the wall BC blocks in 0/ plus the
      forceCoeffs patch list. Afterwards no @TOKEN@ remains in the case.

Direction & reference-frame conventions (PLAN-FORCES-3D.md):
    d = (cos(el)cos(az), cos(el)sin(az), sin(el))    flow direction (unit)
    l = (-sin(el)cos(az), -sin(el)sin(az), cos(el))  lift axis (unit)
    s = d x l = (sin(az), -cos(az), 0)               side axis (unit)
    Aref = |d.x|*Ly*Lz + |d.y|*Lx*Lz + |d.z|*Lx*Ly   projected area
    lRef = Lz (building height),  CofR = (0, 0, Lz/2)
az = azimuth the wind blows TOWARD (0 deg = +x), el = elevation (+ = up).
At az=0, el=0: d=(1,0,0), l=(0,0,1), s=(0,-1,0) — matches the RTWT cube
case exactly (positive side force = -y for +x flow).
"""
from __future__ import annotations

import argparse
import json
import math
import re
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ply2stl import ply_to_stl, write_stl  # noqa: E402
from ply_io import read_ply  # noqa: E402
from transform_geometry import (  # noqa: E402
    Flip,
    Offsets,
    transform_geometry,
)
from transform_geometry import (
    domain_box as offsets_domain_box,
)

REPO = Path(__file__).resolve().parents[1]
TEMPLATE = REPO / "data" / "case_template"
REGISTRY = REPO / "data" / "buildings.json"
MESH_DIR = REPO / "data" / "building_meshes"

# Domain sizing: `domain_factor` x building-HEIGHT margin in all six
# directions (the ground stays at z=0, so the margin applies to the top
# only). Default 2 = "2x body size in all directions" (user requirement
# 2026-11-01, selectable via --domain-factor). The original hardcoded
# 60 m margin was sized for the RTWT 1 m cube and truncated the tower's
# wake: probes at time 500 showed reverse flow 30 m downstream and a
# near-stagnant point above the roof, and the drag coefficient came out
# 2.19 vs the [0.9, 1.5] acceptance gate.
def domain_box(
    Lx: float, Ly: float, Lz: float, factor: float
) -> dict[str, tuple[float, float]]:
    """Axis-aligned domain: building bbox extended by `factor * Lz` per side."""
    m = factor * Lz
    return {
        "x": (-(Lx / 2.0 + m), Lx / 2.0 + m),
        "y": (-(Ly / 2.0 + m), Ly / 2.0 + m),
        "z": (0.0, Lz + m),
    }

# Open faces (everything except the ground wall) and their outward normals.
# Dict order is the tie-break priority for the pressure anchor.
OPEN_FACE_NORMALS = {
    "inlet": (-1.0, 0.0, 0.0),
    "outlet": (1.0, 0.0, 0.0),
    "side1": (0.0, -1.0, 0.0),
    "side2": (0.0, 1.0, 0.0),
    "top": (0.0, 0.0, 1.0),
}

WRITE_INTERVAL = 100
PURGE_WRITE = 5
U_REF = 25.0        # RTWT cube case reference speed (I = 1% turbulence)
K_REF = 0.09375     # = 1.5 * (0.01 * 25)^2
OMEGA_REF = 63.8    # cube case inlet omega at U_REF
WAKE_MARGIN_FACTOR = 0.5  # fraction of the building dim per face (wake box = (1+2f)× the building) — scales with the object

# Geometry mode: the three per-zone mesh controls (Phase 7 S7b — free-% model).
# ONE control per zone: the background is a base cell SIZE (m); the wake +
# surface are a FREE % of that base (0–100 — the user dials any value;
# coarse/medium/fine are the 100/50/25% preset quick-sets). Because
# snappyHexMesh refines by whole levels only (base/2^N), a free % is snapped to
# the nearest buildable level (_refine_level) — the SAME rule the client
# estimate (meshEstimate.ts pctToLevel) uses, so the solver can't build a
# different mesh than the estimate. A zone's cell = base / 2^level.
ZONE_REFINE_LEVEL = {"coarse": 0, "medium": 1, "fine": 2}
MAX_REFINE_LEVEL = 4  # finest buildable level (base/16 = 6.25% of the base)


def _refine_level(x) -> int:
    """Normalise a zone's FREE % to a whole snappy level (S7b). A positive
    number is a % of the base cell: a whole integer 0..MAX_REFINE_LEVEL is a
    LEGACY level (a pre-free-% record) → passes through; any other positive
    value is snapped to the nearest buildable level via log2(100/pct), clamped
    to 0..MAX_REFINE_LEVEL. The legacy "coarse"/"medium"/"fine" names map to
    their levels (a pre-S7b .wcc still loads); anything else → "medium" (1).
    Mirrors the client's zoneValueToPct + pctToLevel so the solver builds the
    SAME mesh the estimate predicts. Half-up rounding (floor(x + 0.5)) matches
    JS Math.round — Python round() is banker's and diverges at exact .5."""
    if isinstance(x, (int, float)) and not isinstance(x, bool):
        if x > 0:
            if x == int(x) and 0 <= x <= MAX_REFINE_LEVEL:
                return int(x)  # legacy whole level (0..MAX)
            return max(0, min(MAX_REFINE_LEVEL,
                              int(math.floor(math.log2(100.0 / x) + 0.5))))
        return ZONE_REFINE_LEVEL["medium"]  # x <= 0 → the medium default
    if x in ZONE_REFINE_LEVEL:
        return ZONE_REFINE_LEVEL[x]
    return ZONE_REFINE_LEVEL["medium"]


# Filled by finalise (wall patch names are only known after snappyHexMesh).
FINALISE_TOKENS = frozenset(
    {"WALL_PATCHES", "WALLS_U", "WALLS_P", "WALLS_K", "WALLS_OMEGA", "WALLS_NUT"}
)

TOKEN = re.compile(r"@([A-Z0-9_]+)@")


# ------------------------------------------------------------- direction math

def _snap(v: float) -> float:
    """Snap near-integer trig values to exact integers (cos(270 deg) -> 0)."""
    if abs(v) < 1e-12:
        return 0.0
    if abs(abs(v) - 1.0) < 1e-12:
        return 1.0 if v > 0 else -1.0
    return v


def flow_direction(az_deg: float, el_deg: float) -> tuple[float, float, float]:
    th, ph = math.radians(az_deg), math.radians(el_deg)
    return (
        _snap(math.cos(ph) * math.cos(th)),
        _snap(math.cos(ph) * math.sin(th)),
        _snap(math.sin(ph)),
    )


def reference_frame(
    az_deg: float, el_deg: float
) -> tuple[tuple, tuple, tuple]:
    """Return orthonormal (drag, lift, side) unit vectors for (az, el).

    Asserts unit norms and mutual orthogonality (design invariant D2).
    """
    th, ph = math.radians(az_deg), math.radians(el_deg)
    drag = (
        _snap(math.cos(ph) * math.cos(th)),
        _snap(math.cos(ph) * math.sin(th)),
        _snap(math.sin(ph)),
    )
    lift = (
        _snap(-math.sin(ph) * math.cos(th)),
        _snap(-math.sin(ph) * math.sin(th)),
        _snap(math.cos(ph)),
    )
    side = (_snap(math.sin(th)), _snap(-math.cos(th)), 0.0)
    for name, v in (("drag", drag), ("lift", lift), ("side", side)):
        norm = math.sqrt(sum(c * c for c in v))
        assert abs(norm - 1.0) < 1e-12, f"{name} not unit: {v} (|v|={norm})"
    for name, a, b in (
        ("d.l", drag, lift),
        ("d.s", drag, side),
        ("l.s", lift, side),
    ):
        dot = sum(x * y for x, y in zip(a, b, strict=True))
        assert abs(dot) < 1e-12, f"{name} = {dot} (expected 0)"
    return drag, lift, side


def projected_area(
    d: tuple, Lx: float, Ly: float, Lz: float
) -> float:
    """Axis-aligned-box area projected onto the plane normal to the flow
    direction. Exact for the registry's box buildings; WRONG for curved /
    non-box shapes (a sphere of diameter D reads D², not π·D²/4) — uploaded
    geometry uses mesh_projected_area instead."""
    return abs(d[0]) * Ly * Lz + abs(d[1]) * Lx * Lz + abs(d[2]) * Lx * Ly


def mesh_projected_area(
    verts: list, faces: list, d: tuple
) -> float:
    """True projected area of a triangle mesh onto the plane normal to unit
    vector `d` — the correct Aref for any convex shape, not just a box.

    For a closed surface, A = (1/2)·∮|n̂·d| dA. Per triangle, |e1×e2| = 2·area
    and (e1×e2)·d = 2·area·(n̂·d), so summing |(e1×e2)·d| over every face gives
    2·∮|n̂·d| dA and the (1/4) front factor yields exactly ∮|n̂·d| dA / 2 — the
    conventional projected (frontal) area. A sphere of diameter D gives π·D²/4,
    where the box formula over-reports D² (×4/π ≈ 1.273, so Cd reads π/4 ≈ 0.785
    too small — the v=0.001 sphere bug).
    """
    total = 0.0
    for (i, j, k) in faces:
        v0, v1, v2 = verts[i], verts[j], verts[k]
        e1 = (v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2])
        e2 = (v2[0] - v0[0], v2[1] - v0[1], v2[2] - v0[2])
        cx = e1[1] * e2[2] - e1[2] * e2[1]
        cy = e1[2] * e2[0] - e1[0] * e2[2]
        cz = e1[0] * e2[1] - e1[1] * e2[0]
        total += abs(cx * d[0] + cy * d[1] + cz * d[2])
    return 0.25 * total


def turbulence(u_inf: float) -> tuple[float, float, float]:
    """(k, omega, nut) inlet values at I = 1%, scaled from the cube case."""
    k = K_REF * (u_inf / U_REF) ** 2
    omega = OMEGA_REF * (u_inf / U_REF)
    return k, omega, k / omega


def wake_box(
    d: tuple,
    dom: dict[str, tuple[float, float]],
    Lx: float, Ly: float, Lz: float,
    z_base: float = 0.0,
) -> tuple[tuple, tuple]:
    """Direction-INDEPENDENT refinement box: the building bbox extended by
    WAKE_MARGIN_FACTOR × the building's dimension on every face (so the box is
    (1 + 2f)× the building — it scales with the object, so a small and a large
    object get a proportionally-sized near-wake region), clamped to the domain.
    Returns ((minx,miny,minz), (maxx,maxy,maxz)).

    `d` (the flow direction) is deliberately UNUSED. P2.0 makes the mesh
    direction-independent so ONE snappy run serves every azimuth (reused across
    cases via run_case.sh --mesh-from). The old downstream-facing box put the
    (1 1) wake refinement only where the wake was for a single direction, which
    silently mis-located it for a reused mesh. A symmetric near-wake box refines
    the region around the building for any flow direction; the (1 1) refinement
    is a coarse second-order effect for the demo (PLAN Phase 2, §4). `z_base` is
    the building's base height (0 on the ground; the float clearance when
    floating).
    """
    mx, my, mz = WAKE_MARGIN_FACTOR * Lx, WAKE_MARGIN_FACTOR * Ly, WAKE_MARGIN_FACTOR * Lz
    lo = (
        max(dom["x"][0], -Lx / 2.0 - mx),
        max(dom["y"][0], -Ly / 2.0 - my),
        max(dom["z"][0], z_base - mz),
    )
    hi = (
        min(dom["x"][1], Lx / 2.0 + mx),
        min(dom["y"][1], Ly / 2.0 + my),
        min(dom["z"][1], z_base + Lz + mz),
    )
    return lo, hi


def location_in_mesh(
    d: tuple,
    dom: dict[str, tuple[float, float]],
    omin: tuple[float, float, float],
    omax: tuple[float, float, float],
) -> tuple[float, float, float]:
    """A fluid point for snappyHexMesh's `locationInMesh` — guaranteed OUTSIDE
    the building and INSIDE the domain, for ANY placement (grounded, floating,
    or a free-air object centred at the origin).

    Per axis: on an axis the wind blows along (d != 0) the point sits at the
    MIDPOINT between the building's upwind face and the domain's upwind face;
    on a cross axis (no wind) it sits at the building's mid-plane. Being
    strictly beyond the building face on every wind axis puts the point outside
    the building's bbox (fluid); being between that face and the domain face
    keeps it inside the domain. A final 5%-of-span inset guards a domain face.

    (The old formula placed it 0.7*margin upstream of the DOMAIN centre — fine
    for a grounded object, whose centre sits high above the body, but INSIDE a
    free-air object centred at the origin. snappyHexMesh then treated the
    building interior as the fluid, meshed the cube's inside, dropped the domain
    patches and the pressure reference, and simpleFoam died on "Unable to set
    reference cell for field p". Keying off the building face fixes every
    placement; a convex body fully inside the domain keeps the SAME mesh — the
    point only tells snappy which side of the surface is fluid.)
    """
    out = []
    for i, ax in enumerate("xyz"):
        dlo, dhi = dom[ax]
        blo, bhi = omin[i], omax[i]
        if d[i] > 1e-12:
            # wind blows toward +ax: the upwind side is the LOW end
            out.append(0.5 * (blo + dlo))
        elif d[i] < -1e-12:
            # wind blows toward -ax: the upwind side is the HIGH end
            out.append(0.5 * (bhi + dhi))
        else:
            # no wind along this axis: the building's mid-plane (the point is
            # still outside the bbox overall — a wind axis clears a face)
            out.append(0.5 * (blo + bhi))
    # final safety: keep a 5%-of-span margin from every domain face (a fraction
    # of the span, not a fixed length, so a tiny mm-scaled domain still works)
    for i, ax in enumerate("xyz"):
        dlo, dhi = dom[ax]
        inset = 0.05 * (dhi - dlo)
        out[i] = min(max(out[i], dlo + inset), dhi - inset)
    return tuple(out)


def pressure_anchor(d: tuple) -> str:
    """Open face with the largest d.n — the main outflow face, pinned to
    p = 0 (the pressure reference face for this direction)."""
    best, best_dot = "inlet", -2.0
    for name, n in OPEN_FACE_NORMALS.items():
        dot = d[0] * n[0] + d[1] * n[1] + d[2] * n[2]
        if dot > best_dot:
            best, best_dot = name, dot
    return best


# ------------------------------------------------------------- dict handling

def fnum(v: float) -> str:
    return f"{v:.6g}"


def fvec(v: tuple) -> str:
    return f"({fnum(v[0])} {fnum(v[1])} {fnum(v[2])})"


def fill(text: str, subs: dict, where: str, allow_missing: frozenset = frozenset()) -> str:
    def repl(m: re.Match) -> str:
        name = m.group(1)
        if name in subs:
            return str(subs[name])
        if name in allow_missing:
            return m.group(0)
        raise ValueError(f"unfilled token @{name}@ in {where}")

    return TOKEN.sub(repl, text)


def _wall_block(patches: list[str], bc: str, value: str) -> str:
    return "\n\n".join(
        f"    {n}\n    {{\n        type        {bc};\n        value       uniform {value};\n    }}"
        for n in patches
    )


def read_wall_patches(case: Path) -> list[str]:
    """Wall patch names (excluding `ground`) from the SNAPPED mesh boundary.

    Two valid layouts: (a) right after snappyHexMesh — the snapped mesh (and
    the `bldg` patch) lives in a time dir (e.g. `2/`) while constant/polyMesh
    still holds the base blockMesh; (b) after run_case.sh's promotion (or a
    --mesh-from copy) — the snapped mesh is in constant/polyMesh and the
    mesh-only time dirs are gone. So: read the newest time dir that ACTUALLY
    contains polyMesh/boundary, else fall back to constant/polyMesh.
    """
    time_dirs = [d for d in case.iterdir() if d.is_dir() and d.name.isdigit()]
    path: Path | None = None
    for d in sorted(time_dirs, key=lambda d: int(d.name), reverse=True):
        cand = d / "polyMesh" / "boundary"
        if cand.exists():
            path = cand
            break
    if path is None:
        path = case / "constant" / "polyMesh" / "boundary"
    text = path.read_text()
    pairs = re.findall(r"\b([A-Za-z0-9_]+)\s*\{\s*type\s+(\w+)\s*;", text)
    walls: list[str] = []
    for name, typ in pairs:
        if typ == "wall" and name != "ground" and name not in walls:
            walls.append(name)
    return walls


# ------------------------------------------------------------------ stages

def prepare(args: argparse.Namespace) -> Path:
    if not TEMPLATE.is_dir():
        sys.exit(f"missing case template: {TEMPLATE}")
    reg = json.loads(REGISTRY.read_text())  # rho_kgm3 needed by both modes

    # The two modes differ only in how the mesh + domain are derived; everything
    # downstream (direction, BCs, template fill) is shared. `stl_verts`/`stl_faces`
    # hold the geometry to write to bldg.stl (None → the registry path reads its
    # own PLY below).
    extra_info: dict = {}
    stl_verts: list | None = None
    stl_faces: list | None = None
    if getattr(args, "geometry", None):
        # Uploaded geometry (Phase 3B): read the raw PLY, apply scale/flip/place in
        # FOAM z-up (the same math the Setup preview uses — grounded seats the base
        # at --float, free-air centres the z-midpoint at the origin), and size the domain
        # from the six concrete clearances the viewer sent — NOT --domain-factor.
        verts, faces = read_ply(Path(args.geometry))
        flip = Flip(args.flip[0], args.flip[1], args.flip[2])
        ground = bool(args.ground)
        stl_verts, placed = transform_geometry(verts, args.scale, flip, args.float, ground)
        stl_faces = faces
        Lx = placed[1][0] - placed[0][0]
        Ly = placed[1][1] - placed[0][1]
        Lz = placed[1][2] - placed[0][2]
        h = args.float
        offsets = Offsets(*args.domain_offsets)
        dom_b = offsets_domain_box(placed, offsets, ground)
        # The building's PLACED z-extents: grounded → [h, h+Lz]; free-air (ground
        # off) → the object is centred at the origin, so [-Lz/2, +Lz/2]. The wake
        # box, force CoR, location_in_mesh and the over-tall guard all key off the
        # ACTUAL placed z, so a free-air mesh's refinement region matches the
        # client's centred prediction (the honest-claims invariant). For a grounded
        # build zmin=h, zmax=h+Lz — byte-identical to the old `h`-based code.
        zmin = placed[0][2]
        zmax = placed[1][2]
        dom = {
            "x": (dom_b[0][0], dom_b[1][0]),
            "y": (dom_b[0][1], dom_b[1][1]),
            "z": (dom_b[0][2], dom_b[1][2]),
        }
        zones = json.loads(args.mesh_zones)
        base = zones["baseCell"]
        build_level = _refine_level(zones["surface"])
        wake_level = _refine_level(zones["wake"])
        # the MESHED cells (base/2^level, whole snappy levels) — what snappy
        # actually builds. The level IS the truth (no snap — the Levels model
        # stores it directly), so these are exact; the estimate (meshEstimate.ts)
        # mirrors this. Store THESE so the S3 "actual" readout (postprocess_mesh.py)
        # reports reality.
        wake_cell = base / (2.0 ** wake_level)
        surface_cell = base / (2.0 ** build_level)
        # Interactive solves stream residuals live and only need the FINAL field
        # for the cache — write it once at endTime. (The registry pre-bake keeps
        # 100-iter checkpoints for restart.) This also fixes reconstructPar's
        # "No times selected" when iters < 100 (no field was ever written).
        write_interval = args.iters
        extra_info = {
            "object_id": args.object_id,
            "flip": {"x": flip.x, "y": flip.y, "z": flip.z},
            "scale": args.scale,
            "mesh_zones": zones,
            "domain_offsets": {
                "px": offsets.px, "nx": offsets.nx, "py": offsets.py,
                "ny": offsets.ny, "pz": offsets.pz, "nz": offsets.nz,
            },
        }
        mode_label = (
            f"geometry {Path(args.geometry).name} "
            f"(scale {args.scale}, flip {flip.x}/{flip.y}/{flip.z})"
        )
    else:
        if args.building not in reg["buildings"]:
            sys.exit(f"unknown building {args.building!r} (see data/buildings.json)")
        if args.facade not in reg["facades"]:
            sys.exit(f"unknown facade {args.facade!r} (see data/buildings.json)")
        b = reg["buildings"][args.building]
        Lx, Ly, Lz = float(b["Lx"]), float(b["Ly"]), float(b["Lz"])
        h = args.float
        # registry buildings are always grounded → placed z-extents [h, h+Lz].
        zmin = h
        zmax = h + Lz
        dom = domain_box(Lx, Ly, Lz, args.domain_factor)
        build_level = args.build_level
        base = args.base_cell
        # registry mode has no per-zone controls: the wake box refines one level
        # off the base and the surface to --build-level (the pre-S6 recipe).
        wake_cell = base / 2.0
        surface_cell = base / (2.0 ** build_level)
        wake_level = 1
        write_interval = WRITE_INTERVAL
        mode_label = f"{args.building}/{args.facade}"

    d, lift, side = reference_frame(args.az, args.el)
    u_vec = tuple(args.speed * c for c in d)
    k, omega, nut = turbulence(args.speed)
    omega_ref = getattr(args, "omega_ref", None)
    if omega_ref is not None:
        # Dataset mode (WCC-Aero): a LENGTH-SCALE-relative inlet turbulence.
        # The legacy scaling fixes a ~4.8 mm physical length scale; the dataset
        # wants dimensionless inlet omega = omega_ref identical for every size:
        # omega_in = omega_ref * U_inf / L_ref with L_ref = placed height (Lz).
        if not (omega_ref > 0):
            sys.exit(f"--omega-ref must be > 0 (got {omega_ref})")
        omega = float(omega_ref) * args.speed / Lz
        nut = k / omega
    if stl_verts is not None:
        # Uploaded geometry: use the MESH's true projected area (a sphere is
        # π·D²/4, not the box D²). Registry box buildings keep the exact box
        # formula — identical result for a box, but the mesh path generalises
        # to any shape.
        aref = mesh_projected_area(stl_verts, stl_faces, d)
    else:
        aref = projected_area(d, Lx, Ly, Lz)
    cofr = (0.0, 0.0, 0.5 * (zmin + zmax))  # force CoR at the placed body centre
    if args.float < 0:
        sys.exit(
            f"--float must be >= 0 (got {args.float}); a negative base height "
            f"would place the solid below the ground plane"
        )
    if args.float > 0 and abs(args.el) > 1e-9:
        sys.exit(
            f"--float {args.float} requires el=0: the free-slip floor under a "
            f"floating building is exact only for horizontal flow "
            f"(got el={args.el})"
        )
    if zmax > dom["z"][1] + 1e-9:
        sys.exit(
            f"the building top (z={zmax}) exceeds the domain (z={dom['z'][1]}); "
            f"raise the +z domain clearance"
        )
    wmin, wmax = wake_box(d, dom, Lx, Ly, Lz, zmin)
    # The building's PLACED bbox (min/max corners) — geometry mode uses the
    # transformed `placed`; registry buildings sit base-at-zmin, centred in x/y.
    # location_in_mesh keys off this face (not the domain centre) so a free-air
    # object centred at the origin still gets a fluid point outside the body.
    if stl_verts is not None:
        omin, omax = tuple(placed[0]), tuple(placed[1])
    else:
        omin, omax = (-Lx / 2.0, -Ly / 2.0, zmin), (Lx / 2.0, Ly / 2.0, zmax)
    loc = location_in_mesh(d, dom, omin, omax)
    anchor = pressure_anchor(d)

    case = Path(args.case_dir).expanduser()
    if case.exists() and any(case.iterdir()):
        sys.exit(f"refusing to prepare into non-empty dir: {case}")
    case.mkdir(parents=True)
    shutil.copytree(TEMPLATE, case, dirs_exist_ok=True)

    p_zero = "type        zeroGradient;\n        value       uniform 0;"
    p_pin = "type        fixedValue;\n        value       uniform 0;"
    # Domain-floor (bottom face) BC — three cases:
    #   free-air (ground off): NO ground plane — the floor is OPEN to the
    #     freestream, exactly like the top face. The object is centred at the
    #     origin in a uniform flow with no solid surface below it, so top and
    #     bottom are treated symmetrically (the "floats in the air" model, valid
    #     for any wind elevation — no el=0 restriction).
    #   floating (h > 0): a free-slip floor at z=0 with fluid below the base —
    #     exact only for horizontal flow (el = 0), where the freestream is
    #     parallel to it.
    #   on the ground (h == 0): a noSlip floor at z=0 (the building's base).
    # Values are inlined here (no nested @TOKEN@) because fill() does a single
    # non-recursive replacement pass.
    ground = bool(args.ground)
    if not ground:
        # Open floor: same BCs as the top face (inletOutlet U/k/omega,
        # calculated nut, zeroGradient p via GROUND_P). A body in a uniform
        # freestream with no solid surface below.
        ground_u = (
            "        type        inletOutlet;\n"
            "        inletValue  uniform ("
            f"{fnum(u_vec[0])} {fnum(u_vec[1])} {fnum(u_vec[2])});\n"
            "        value       uniform ("
            f"{fnum(u_vec[0])} {fnum(u_vec[1])} {fnum(u_vec[2])});"
        )
        ground_k = (
            "        type        inletOutlet;\n"
            f"        inletValue  uniform {fnum(k)};\n"
            f"        value       uniform {fnum(k)};"
        )
        ground_omega = (
            "        type        inletOutlet;\n"
            f"        inletValue  uniform {fnum(omega)};\n"
            f"        value       uniform {fnum(omega)};"
        )
        ground_nut = f"        type        calculated;\n        value       uniform {fnum(nut)};"
    elif h > 0:
        ground_u = (
            "        type        slip;\n"
            "        value       uniform ("
            f"{fnum(u_vec[0])} {fnum(u_vec[1])} {fnum(u_vec[2])});"
        )
        ground_k = f"        type        zeroGradient;\n        value       uniform {fnum(k)};"
        ground_omega = f"        type        zeroGradient;\n        value       uniform {fnum(omega)};"
        ground_nut = f"        type        zeroGradient;\n        value       uniform {fnum(nut)};"
    else:
        ground_u = "        type        noSlip;\n        value       uniform (0 0 0);"
        ground_k = "        type        kqRWallFunction;\n        value       uniform 0;"
        ground_omega = f"        type        omegaWallFunction;\n        value       uniform {fnum(omega)};"
        ground_nut = f"        type        nutkWallFunction;\n        value       uniform {fnum(nut)};"
    ground_p = "        type        zeroGradient;\n        value       uniform 0;"
    subs: dict[str, str] = {
        "END_TIME": str(args.iters),
        "WRITE_INTERVAL": str(write_interval),
        "PURGE_WRITE": str(PURGE_WRITE),
        "XMIN": fnum(dom["x"][0]),
        "XMAX": fnum(dom["x"][1]),
        "YMIN": fnum(dom["y"][0]),
        "YMAX": fnum(dom["y"][1]),
        "ZMIN": fnum(dom["z"][0]),
        "ZMAX": fnum(dom["z"][1]),
        "NX": str(int(round((dom["x"][1] - dom["x"][0]) / base))),
        "NY": str(int(round((dom["y"][1] - dom["y"][0]) / base))),
        "NZ": str(int(round((dom["z"][1] - dom["z"][0]) / base))),
        "U": fnum(args.speed),
        "UX": fnum(u_vec[0]),
        "UY": fnum(u_vec[1]),
        "UZ": fnum(u_vec[2]),
        "K_IN": fnum(k),
        "OMEGA_IN": fnum(omega),
        "NUT_IN": fnum(nut),
        "LREF": fnum(Lz),
        "AREF": fnum(aref),
        "COFR": fvec(cofr),
        "DRAG_DIR": fvec(d),
        "LIFT_DIR": fvec(lift),
        "PITCH_DIR": fvec(side),
        "BLDG_LEVEL": f"{build_level} {build_level}",
        "WAKE_LEVEL": str(wake_level),
        "WAKE_MIN": fvec(wmin),
        "WAKE_MAX": fvec(wmax),
        "LOC": fvec(loc),
        "PROCS": str(args.procs),
        "GROUND_U": ground_u,
        "GROUND_P": ground_p,
        "GROUND_K": ground_k,
        "GROUND_OMEGA": ground_omega,
        "GROUND_NUT": ground_nut,
    }
    for face in OPEN_FACE_NORMALS:
        subs[face.upper() + "_P"] = p_pin if face == anchor else p_zero

    for path in sorted(case.rglob("*")):
        if path.is_file():
            text = path.read_text()
            path.write_text(
                fill(text, subs, str(path.relative_to(case)), allow_missing=FINALISE_TOKENS)
            )

    if stl_verts is not None:
        ntri = write_stl(stl_verts, stl_faces, case / "constant" / "triSurface" / "bldg.stl")
    else:
        ply = MESH_DIR / f"{args.building}_{args.facade}.ply"
        if not ply.exists():
            sys.exit(f"missing mesh {ply} — run scripts/generate_building_ply.py first")
        ntri = ply_to_stl(ply, case / "constant" / "triSurface" / "bldg.stl", z_offset=h)

    info = {
        "speed_mps": args.speed,
        "az_deg": args.az,
        "el_deg": args.el,
        "float_height": h,
        "direction": list(d),
        "liftDir": list(lift),
        "sideDir": list(side),
        "u_inlet": list(u_vec),
        "k_in": k,
        "omega_in": omega,
        "nut_in": nut,
        "Aref_m2": aref,
        "lRef_m": Lz,
        "CofR": list(cofr),
        "pressure_anchor": anchor,
        "domain": {ax: list(v) for ax, v in dom.items()},
        "base_cell": base,
        "wake_cell": wake_cell,
        "surface_cell": surface_cell,
        "wake_box": {"min": list(wmin), "max": list(wmax)},
        "locationInMesh": list(loc),
        "iters": args.iters,
        "procs": args.procs,
        "build_level": build_level,
        "wake_level": wake_level,
        # `mesh_method` is absent from older test Namespaces (default snappy).
        "mesh_method": getattr(args, "mesh_method", "snappy"),
        "rho_kgm3": reg["rho_kgm3"],
        "n_triangles": ntri,
    }
    if stl_verts is not None:
        info.update(extra_info)
    else:
        info["building"] = args.building
        info["facade"] = args.facade
        info["domain_factor"] = args.domain_factor
    (case / "case_info.json").write_text(json.dumps(info, indent=2) + "\n")

    if not ground:
        mode = "free-air (no ground)"
    elif h > 0:
        mode = f"float h={h} m (slip floor)"
    else:
        mode = "on-ground"
    print(f"prepared case: {case}  [{mode}]")
    print(
        f"  {mode_label}  U={args.speed} m/s  "
        f"az={args.az} el={args.el}  d={d}  Aref={aref} m^2  "
        f"CofR=({cofr[0]} {cofr[1]} {cofr[2]})  "
        f"p-anchor={anchor}  iters={args.iters}  procs={args.procs}"
    )
    print(
        f"  domain: x {dom['x']}  y {dom['y']}  z {dom['z']}  "
        f"(base cell {base} m)"
    )
    return case


def finalise(case: Path, wall_patches: list[str]) -> None:
    """Fill the wall-patch tokens. `case` must have been prepared already."""
    if not wall_patches:
        sys.exit("no wall patches found — is snappyHexMesh finished?")
    info = json.loads((case / "case_info.json").read_text())
    subs = {
        "WALL_PATCHES": " ".join(wall_patches),
        "WALLS_U": _wall_block(wall_patches, "noSlip", "(0 0 0)"),
        "WALLS_P": _wall_block(wall_patches, "zeroGradient", "0"),
        "WALLS_K": _wall_block(wall_patches, "kqRWallFunction", "0"),
        "WALLS_OMEGA": _wall_block(wall_patches, "omegaWallFunction", fnum(info["omega_in"])),
        "WALLS_NUT": _wall_block(wall_patches, "nutkWallFunction", fnum(info["nut_in"])),
    }
    for path in sorted(case.rglob("*")):
        if path.is_file() and path.suffix != ".stl":  # bldg.stl is binary
            path.write_text(fill(path.read_text(), subs, str(path.relative_to(case))))

    leftover = set()
    for path in sorted(case.rglob("*")):
        if path.is_file() and path.suffix != ".stl":
            leftover |= set(TOKEN.findall(path.read_text()))
    if leftover:
        sys.exit(f"unfilled tokens after finalise: {sorted(leftover)}")
    print(f"finalised {case}: wall patches = {wall_patches}")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--case-dir", required=True)
    ap.add_argument("--finalise", action="store_true",
                    help="fill the wall-patch tokens (after snappyHexMesh)")
    ap.add_argument("--wall-patches", nargs="+",
                    help="wall patch names (default: read from polyMesh/boundary)")
    ap.add_argument("--building")
    ap.add_argument("--facade")
    ap.add_argument("--speed", type=float, help="freestream speed, m/s")
    ap.add_argument("--az", type=float, help="azimuth, deg (flow blows toward)")
    ap.add_argument("--el", type=float, default=0.0, help="elevation, deg (+ up)")
    ap.add_argument("--float", type=float, default=0.0,
                    help="building base height above the ground plane, m "
                         "(0 = on the ground; >0 = floating: solid raised +z, "
                         "slip floor, distinct cache key via floatHeight). "
                         "The slip floor is exact for horizontal flow (el=0).")
    ap.add_argument("--ground", type=int, default=1, choices=(0, 1),
                    help="1 = the case includes a ground plane (the building's "
                         "base seats at --float above z=0); 0 = free-air (the "
                         "building's z-midpoint is centred at the origin, "
                         "--float ignored, full box around it). A free-air case "
                         "builds its MESH but is not yet SOLVED (solve stays "
                         "honestly blocked client/server-side).")
    ap.add_argument("--iters", type=int, default=500)
    ap.add_argument("--procs", type=int, default=16)
    ap.add_argument("--build-level", type=int, default=3,
                    help="snappy refinement level around the building")
    ap.add_argument("--domain-factor", type=float, default=2.0,
                    help="domain margin in ALL directions, in building-height "
                         "units (default 2 = 2x body size in all directions; "
                         "ground stays at z=0)")
    ap.add_argument("--base-cell", type=float, default=2.0,
                    help="blockMesh background cell size, m (default 2)")
    ap.add_argument("--geometry",
                    help="uploaded PLY path (geometry mode; replaces --building/--facade)")
    ap.add_argument("--object-id", help="viewer object id (geometry mode)")
    ap.add_argument("--scale", type=float, default=1.0,
                    help="uniform scale, raw PLY units -> metres (geometry mode)")
    ap.add_argument("--flip", nargs=3, type=int, default=[0, 0, 0],
                    metavar=("X", "Y", "Z"),
                    help="quarter-turns about each FOAM axis, composed x->y->z "
                         "(geometry mode)")
    ap.add_argument("--domain-offsets", nargs=6, type=float,
                    metavar=("PX", "NX", "PY", "NY", "PZ", "NZ"),
                    help="six domain clearances in m (geometry mode)")
    ap.add_argument("--mesh-zones",
                    help='geometry-mode per-zone mesh controls (JSON): '
                         '{"baseCell":m,"wake":"coarse|medium|fine",'
                         '"surface":"coarse|medium|fine"}')
    ap.add_argument("--mesh-method", choices=["snappy", "polyhedral"],
                    default="snappy",
                    help="meshing method (geometry mode): snappy = hex mesh; "
                         "polyhedral = snappy + polyDualMesh (default snappy)")
    ap.add_argument("--omega-ref", type=float, default=None,
                    help="dataset mode: override the inlet omega to "
                         "omega_ref * speed / Lz (dimensionless inlet omega "
                         "constant across shapes); default = legacy scaling")
    args = ap.parse_args(argv)

    case = Path(args.case_dir).expanduser()
    if args.finalise:
        walls = args.wall_patches or read_wall_patches(case)
        finalise(case, walls)
        return 0
    if args.geometry:
        for req in ("object_id", "speed", "az", "domain_offsets", "mesh_zones"):
            if getattr(args, req) is None:
                ap.error(f"--{req.replace('_', '-')} is required for --geometry")
    else:
        for req in ("building", "facade", "speed", "az"):
            if getattr(args, req) is None:
                ap.error(f"--{req} is required for prepare (or use --finalise)")
    prepare(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
