"""Tests for scripts/make_case.py (direction math, template fill, STL)."""
from __future__ import annotations

import argparse
import json
import math
import re
import struct
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import make_case as mk  # noqa: E402

TOWER = {"Lx": 30.0, "Ly": 20.0, "Lz": 50.0}
FINALISE_TOKENS = {"@WALL_PATCHES@", "@WALLS_U@", "@WALLS_P@", "@WALLS_K@",
                   "@WALLS_OMEGA@", "@WALLS_NUT@"}


def _dirs24():
    for th in range(0, 360, 45):
        for ph in (-45, 0, 45):
            yield th, ph


# ------------------------------------------------------------- direction math

def test_orthonormal_all_24_directions():
    for th, ph in _dirs24():
        d, lift, s = mk.reference_frame(th, ph)
        for name, v in (("d", d), ("l", lift), ("s", s)):
            assert abs(np.linalg.norm(v) - 1.0) < 1e-12, (th, ph, name)
        assert abs(np.dot(d, lift)) < 1e-12
        assert abs(np.dot(d, s)) < 1e-12
        assert abs(np.dot(lift, s)) < 1e-12
        # right-handed: s = d x l
        assert np.allclose(s, np.cross(d, lift), atol=1e-12), (th, ph)


def test_known_frames_match_rtwt_cube():
    # az=0, el=0 must equal the RTWT cube case axes exactly.
    assert mk.reference_frame(0, 0) == ((1, 0, 0), (0, 0, 1), (0, -1, 0))
    d, lift, s = mk.reference_frame(270, 0)
    assert (d, lift, s) == ((0, -1, 0), (0, 0, 1), (-1, 0, 0))
    d, lift, s = mk.reference_frame(90, 45)
    assert np.allclose(d, (0, np.cos(np.pi / 4), np.sin(np.pi / 4)))
    assert np.allclose(lift, (0, -np.sin(np.pi / 4), np.cos(np.pi / 4)))
    assert np.allclose(s, (1, 0, 0))


def test_projected_area():
    assert mk.projected_area((1, 0, 0), **TOWER) == 1000.0    # 20 * 50
    assert mk.projected_area((0, 1, 0), **TOWER) == 1500.0    # 30 * 50
    assert mk.projected_area((0, 0, 1), **TOWER) == 600.0     # 30 * 20
    d45, _, _ = mk.reference_frame(45, 0)
    assert np.isclose(mk.projected_area(d45, **TOWER), 2500.0 / np.sqrt(2.0))
    # d = (0, sin45, cos45): Aref = (Lx*Lz + Lx*Ly) * sin(45 deg)
    d90, _, _ = mk.reference_frame(90, 45)
    assert np.isclose(
        mk.projected_area(d90, **TOWER),
        (TOWER["Lx"] * TOWER["Lz"] + TOWER["Lx"] * TOWER["Ly"]) * np.sin(np.pi / 4),
    )


def _unit_cube_mesh():
    """8 verts + 12 triangles of the unit cube (same geometry as _CUBE_PLY)."""
    verts = [
        (0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0),
        (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1),
    ]
    faces = [
        (0, 1, 2), (0, 2, 3), (4, 5, 6), (4, 6, 7),
        (0, 1, 5), (0, 5, 4), (1, 2, 6), (1, 6, 5),
        (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7),
    ]
    return verts, faces


def _uv_sphere(r=1.0, n_theta=64, n_phi=32):
    """A triangulated sphere (lat-long), for the curved-shape Aref test."""
    verts = [(0.0, 0.0, r)]
    for i in range(1, n_phi):
        phi = math.pi * i / n_phi
        z = r * math.cos(phi)
        rr = r * math.sin(phi)
        for j in range(n_theta):
            th = 2.0 * math.pi * j / n_theta
            verts.append((rr * math.cos(th), rr * math.sin(th), z))
    verts.append((0.0, 0.0, -r))
    bottom = len(verts) - 1
    faces = []
    for j in range(n_theta):
        jn = (j + 1) % n_theta
        faces.append((0, 1 + j, 1 + jn))  # top fan
    for i in range(n_phi - 2):
        base = 1 + i * n_theta
        nxt = 1 + (i + 1) * n_theta
        for j in range(n_theta):
            jn = (j + 1) % n_theta
            faces.append((base + j, nxt + j, nxt + jn))
            faces.append((base + j, nxt + jn, base + jn))
    for j in range(n_theta):
        jn = (j + 1) % n_theta
        faces.append((1 + (n_phi - 2) * n_theta + j, bottom, 1 + (n_phi - 2) * n_theta + jn))
    return verts, faces


def test_mesh_projected_area_matches_box_for_a_cube():
    # For a box the mesh formula must reduce to the box formula exactly — this
    # is the generalisation guard: the mesh path can't change a box building's
    # Aref (the registry path is untouched, so they must agree).
    verts, faces = _unit_cube_mesh()
    for d in ((1, 0, 0), (0, 1, 0), (0, 0, 1)):
        assert mk.mesh_projected_area(verts, faces, d) == pytest.approx(
            mk.projected_area(d, 1.0, 1.0, 1.0), abs=1e-12
        )


def test_mesh_projected_area_sphere_is_pi_r2_not_box():
    # The v=0.001 sphere bug: the box formula reads D² (4.0 for r=1) where the
    # true frontal area is π·r² (≈3.14). mesh_projected_area must return π·r²,
    # and the ratio to the box is π/4 ≈ 0.785 — exactly the factor Cd was low by.
    verts, faces = _uv_sphere(r=1.0)
    a = mk.mesh_projected_area(verts, faces, (1, 0, 0))
    assert a == pytest.approx(math.pi, rel=0.02)      # π·r² for a unit sphere
    assert a < 4.0 - 0.1                               # clearly not the box D²


def test_turbulence_reference_values():
    # Must reproduce the RTWT cube case inlet exactly at U = 25 m/s.
    k, omega, nut = mk.turbulence(25.0)
    assert np.isclose(k, 0.09375)
    assert np.isclose(omega, 63.8)
    assert np.isclose(nut, 0.09375 / 63.8)


# ------------------------------------------------------------------- domain

def test_domain_box_default_factor_2():
    # 2x body size (building height) margin in all directions, ground at 0.
    dom = mk.domain_box(30.0, 20.0, 50.0, 2.0)
    assert dom == {"x": (-115.0, 115.0), "y": (-110.0, 110.0), "z": (0.0, 150.0)}


def test_domain_box_other_buildings_and_factors():
    # lowrise (40 x 24 x 12), factor 2: margin = 24 m
    assert mk.domain_box(40.0, 24.0, 12.0, 2.0) == {
        "x": (-44.0, 44.0), "y": (-36.0, 36.0), "z": (0.0, 36.0),
    }
    # tower, factor 3: margin = 150 m
    assert mk.domain_box(30.0, 20.0, 50.0, 3.0) == {
        "x": (-165.0, 165.0), "y": (-160.0, 160.0), "z": (0.0, 200.0),
    }


def test_wake_box_symmetric_and_direction_independent():
    # P2.0: the refinement box is the building bbox + WAKE_MARGIN_FACTOR × the
    # building dim on every face, clamped to the domain — identical for every
    # flow direction, so ONE snappy run (mesh) serves all azimuths via
    # run_case.sh --mesh-from.
    dom = mk.domain_box(30.0, 20.0, 50.0, 2.0)
    # tower 30x20x50, f=0.5 -> margins (15,10,25): box (-30,-20,0)..(30,20,75)
    assert mk.wake_box((1, 0, 0), dom, **TOWER) == (
        (-30.0, -20.0, 0.0), (30.0, 20.0, 75.0),
    )
    ref = mk.wake_box((1, 0, 0), dom, **TOWER)
    bounds = [dom["x"], dom["y"], dom["z"]]
    for th, ph in _dirs24():
        d, _, _ = mk.reference_frame(th, ph)
        lo, hi = mk.wake_box(d, dom, **TOWER)
        assert (lo, hi) == ref, (th, ph)  # invariant under azimuth/elevation
        for i in range(3):
            assert lo[i] >= bounds[i][0] - 1e-9, (th, ph)
            assert hi[i] <= bounds[i][1] + 1e-9, (th, ph)
            assert hi[i] > lo[i], (th, ph)


def test_wake_box_float_base_follows_raised_solid():
    dom = mk.domain_box(30.0, 20.0, 50.0, 2.0)
    lo, hi = mk.wake_box((0, -1, 0), dom, **TOWER, z_base=15.0)
    assert lo == (-30.0, -20.0, 0.0)  # z clamped at the ground plane
    assert hi == (30.0, 20.0, 90.0)   # z_base + Lz + f·Lz = 15+50+25


def test_location_in_mesh_fluid_all_24_directions():
    dom = mk.domain_box(30.0, 20.0, 50.0, 2.0)
    bounds = [dom["x"], dom["y"], dom["z"]]
    # registry tower: base at z=0, centred in x/y -> placed bbox
    omin, omax = (-15.0, -10.0, 0.0), (15.0, 10.0, 50.0)
    for th, ph in _dirs24():
        d, _, _ = mk.reference_frame(th, ph)
        loc = mk.location_in_mesh(d, dom, omin, omax)
        for i, (dlo, dhi) in enumerate(bounds):
            inset = 0.05 * (dhi - dlo)
            assert dlo + inset - 1e-9 <= loc[i] <= dhi - inset + 1e-9, (th, ph, i)
        # strictly outside the building box (with 1 m margin)
        bx, by = TOWER["Lx"] / 2 + 1.0, TOWER["Ly"] / 2 + 1.0
        inside = (
            abs(loc[0]) < bx
            and abs(loc[1]) < by
            and -1.0 < loc[2] < TOWER["Lz"] + 1.0
        )
        assert not inside, (th, ph, loc)


def test_location_in_mesh_sub_metre_domain_stays_inside():
    # A millimetre-scaled upload: domain under a metre across. The point must
    # land in the fluid gap, inside the mesh, clearing the thin plate.
    dom = {"x": (-0.1, 0.1), "y": (-0.0535, 0.0535), "z": (0.0, 0.15)}
    omin, omax = (-0.05, -0.0035, 0.05), (0.05, 0.0035, 0.075)  # the plate
    loc = mk.location_in_mesh((0.0, 1.0, 0.0), dom, omin, omax)  # az=90 -> +y
    for i, ax in enumerate("xyz"):
        dlo, dhi = dom[ax]
        assert dlo <= loc[i] <= dhi, (ax, loc)
    # in fluid: the plate is y in [-0.0035, 0.0035], so the point must clear it
    assert not (-0.0035 <= loc[1] <= 0.0035)


def test_location_in_mesh_free_air_centred_body_stays_fluid():
    # The 2026-11-12 free-air bug: a ground-off object is centred at the origin,
    # so "upstream of the domain centre" landed INSIDE the body — snappyHexMesh
    # meshed the cube's interior, dropped the domain patches + pressure ref, and
    # simpleFoam died on "Unable to set reference cell for field p". The point
    # must sit in the fluid gap, outside the centred body, for every direction.
    dom = {"x": (-2.5, 2.5), "y": (-1.5, 3.5), "z": (-2.5, 2.5)}
    omin, omax = (-0.5, -0.5, -0.5), (0.5, 0.5, 0.5)  # 1 m cube, centred
    for th, ph in _dirs24():
        d, _, _ = mk.reference_frame(th, ph)
        loc = mk.location_in_mesh(d, dom, omin, omax)
        for i, (dlo, dhi) in enumerate([dom["x"], dom["y"], dom["z"]]):
            assert dlo - 1e-9 <= loc[i] <= dhi + 1e-9, (th, ph, i)
        # OUTSIDE the cube: at least one coordinate strictly beyond a face
        assert not all(-0.5 <= loc[i] <= 0.5 for i in range(3)), (th, ph, loc)


def test_pressure_anchor():
    assert mk.pressure_anchor((1, 0, 0)) == "outlet"
    assert mk.pressure_anchor((-1, 0, 0)) == "inlet"
    assert mk.pressure_anchor((0, -1, 0)) == "side1"
    assert mk.pressure_anchor((0, 1, 0)) == "side2"
    assert mk.pressure_anchor((0, 0, 1)) == "top"


# ------------------------------------------------------------------ prepare

def _prepare(tmp_path: Path, **kw) -> Path:
    args = dict(
        case_dir=str(tmp_path / "case"),
        building="tower",
        facade="smooth",
        speed=10.0,
        az=270.0,
        el=0.0,
        iters=500,
        procs=16,
        build_level=3,
        domain_factor=2.0,
        base_cell=2.0,
        float=0.0,  # on the ground by default; pass float=<h> for a raised base
        ground=1,   # on-ground by default; pass ground=0 for a free-air (centred) build
    )
    args.update(kw)
    return mk.prepare(argparse.Namespace(**args))


def test_prepare_substitutes_all_direction_tokens(tmp_path):
    case = _prepare(tmp_path)
    for p in sorted(case.rglob("*")):
        if p.is_file() and p.suffix != ".stl":  # bldg.stl is binary
            leftover = [
                t for t in re.findall(r"@\w+@", p.read_text())
                if t not in FINALISE_TOKENS
            ]
            assert not leftover, (p.name, leftover)

    u = (case / "0" / "U").read_text()
    assert "uniform (0 -10 0)" in u  # 10 m/s toward -y (az=270)
    cd = (case / "system" / "controlDict").read_text()
    assert "Aref            1500" in cd  # windward face 30 * 50 (flow in -y)
    assert "magUInf         10" in cd
    assert "dragDir         (0 -1 0)" in cd
    assert "liftDir         (0 0 1)" in cd
    assert "pitchAxis       (-1 0 0)" in cd
    assert "CofR            (0 0 25)" in cd
    assert "endTime         500" in cd

    # pressure anchor = main outflow face = side1 (flow toward -y)
    p = (case / "0" / "p").read_text()
    assert p.count("type        fixedValue") == 1
    assert re.search(r"side1\n    \{\n        type        fixedValue", p)

    sn = (case / "system" / "snappyHexMeshDict").read_text()
    # az=270 -> flow toward -y: midpoint between the tower's upwind (+y) face
    # (y=10) and the domain's +y face (y=110) = 60; x/z at the building mid-plane.
    assert "locationInMesh (0 60 25)" in sn

    # default domain: factor 2 (100 m margin) tower -> 230 x 220 x 150 m,
    # base cell 2 m -> (115 110 75) background cells
    bm = (case / "system" / "blockMeshDict").read_text()
    assert "(-115 -110 0)" in bm      # vertex 0 (XMIN YMIN 0)
    assert "(115 110 150)" in bm      # vertex 6 (XMAX YMAX ZMAX)
    assert "hex (0 1 2 3 4 5 6 7) (115 110 75)" in bm

    stl = case / "constant" / "triSurface" / "bldg.stl"
    assert stl.exists()
    cnt = struct.unpack_from("<I", stl.read_bytes(), 80)[0]
    assert cnt == 12  # tower_smooth: 12 triangles

    info = json.loads((case / "case_info.json").read_text())
    assert info["direction"] == [0.0, -1.0, 0.0]
    assert info["Aref_m2"] == 1500.0
    assert info["pressure_anchor"] == "side1"
    assert info["lRef_m"] == 50.0
    assert info["domain"] == {"x": [-115.0, 115.0], "y": [-110.0, 110.0],
                              "z": [0.0, 150.0]}
    assert info["domain_factor"] == 2.0
    assert info["base_cell"] == 2.0


def test_prepare_domain_factor_selectable(tmp_path):
    case = _prepare(tmp_path, domain_factor=3.0, base_cell=5.0)
    bm = (case / "system" / "blockMeshDict").read_text()
    # margin 150 m: 330 x 320 x 200 m, base cell 5 m -> (66 64 40)
    assert "(-165 -160 0)" in bm
    assert "hex (0 1 2 3 4 5 6 7) (66 64 40)" in bm
    info = json.loads((case / "case_info.json").read_text())
    assert info["domain_factor"] == 3.0
    assert info["domain"]["z"] == [0.0, 200.0]


def _stl_vertex_zs(stl: Path) -> list:
    """All vertex z coords from a binary little-endian STL (base 0, roof Lz)."""
    data = stl.read_bytes()
    n = struct.unpack_from("<I", data, 80)[0]
    zs, off = [], 84
    for _ in range(n):
        for i in range(3):
            zs.append(struct.unpack_from("<fff", data, off + 12 + i * 12)[2])
        off += 50
    return zs


def test_prepare_float_case_slip_floor_and_raised_cofr(tmp_path):
    h = 15.0
    case = _prepare(tmp_path, float=h)
    u = (case / "0" / "U").read_text()
    # ground BC flips to a free-slip floor (fluid below the raised base);
    # the value is the freestream, parallel to the floor (az=270 -> -y).
    assert re.search(r"ground\n    \{\n        type        slip", u)
    k = (case / "0" / "k").read_text()
    assert re.search(r"ground\n    \{\n        type        zeroGradient", k)
    # force CofR follows the raised body: z = h + Lz/2 = 15 + 25
    cd = (case / "system" / "controlDict").read_text()
    assert "CofR            (0 0 40)" in cd
    # the solid is lifted to z in [h, h+Lz] = [15, 65]
    zs = _stl_vertex_zs(case / "constant" / "triSurface" / "bldg.stl")
    assert min(zs) == 15.0 and max(zs) == 65.0
    info = json.loads((case / "case_info.json").read_text())
    assert info["float_height"] == 15.0
    assert info["CofR"] == [0.0, 0.0, 40.0]


def test_prepare_float_rejects_nonzero_el_and_bad_height(tmp_path):
    import pytest

    # the free-slip floor under a floating building is exact only at el=0
    with pytest.raises(SystemExit):
        _prepare(tmp_path, float=15.0, el=30.0)
    # a negative base height would sink the solid below the ground plane
    with pytest.raises(SystemExit):
        _prepare(tmp_path, float=-5.0)
    # an on-ground case (h=0) is unaffected by the el restriction
    assert _prepare(tmp_path / "ok", el=30.0) is not None


def test_prepare_rejects_unknown_building(tmp_path):
    import pytest

    with pytest.raises(SystemExit):
        _prepare(tmp_path, building="skyscraper")


# ------------------------------------------------------------- geometry mode

def _prepare_geometry(tmp_path: Path, **kw) -> Path:
    """Run prepare() in uploaded-geometry mode on the SolidWorks demo (mm units)."""
    args = dict(
        case_dir=str(tmp_path / "case"),
        geometry=str(REPO / "demo-geometry" / "demo-1.PLY"),
        object_id="obj-1",
        scale=0.001,
        flip=[0, 0, 0],
        domain_offsets=[0.15, 0.15, 0.15, 0.15, 0.15, 0.0],
        mesh_refinement="medium",
        speed=10.0,
        az=90.0,
        el=0.0,
        float=0.0,
        iters=500,
        procs=4,
        building=None,
        facade=None,
        build_level=3,
        domain_factor=2.0,
        base_cell=2.0,
    )
    args.update(kw)
    return mk.prepare(argparse.Namespace(**args))


def test_prepare_geometry_domain_and_info(tmp_path):
    import pytest

    case = _prepare_geometry(tmp_path)
    info = json.loads((case / "case_info.json").read_text())

    # object identity + transform recorded for the (future) cache-key step
    assert info["object_id"] == "obj-1"
    assert info["flip"] == {"x": 0, "y": 0, "z": 0}
    assert info["scale"] == 0.001
    assert info["mesh_refinement"] == "medium"
    assert info["domain_offsets"] == {
        "px": 0.15, "nx": 0.15, "py": 0.15, "ny": 0.15, "pz": 0.15, "nz": 0.0,
    }

    # demo bbox is ~100x7x100 mm -> 0.1x0.007x0.1 m after scale 0.001. Grounded
    # (floor z=0), top = Lz + pz = 0.1 + 0.15 = 0.25.
    assert info["domain"]["z"] == pytest.approx([0.0, 0.25], abs=1e-6)
    assert info["domain"]["x"] == pytest.approx([-0.2, 0.2], abs=1e-3)
    assert info["domain"]["y"] == pytest.approx([-0.1535, 0.1535], abs=1e-4)

    # base cell = maxDim / 20 = 0.1 / 20 = 0.005 m (size-agnostic)
    assert info["base_cell"] == pytest.approx(0.005)
    # mesh refinement medium -> snappy build level 3
    assert info["build_level"] == 3

    # the transformed geometry is written to bldg.stl with every face intact
    stl = case / "constant" / "triSurface" / "bldg.stl"
    assert stl.exists()
    assert struct.unpack_from("<I", stl.read_bytes(), 80)[0] == 1868

    # the blockMesh domain reflects the offsets (ground floor z=0, top z=0.25)
    bm = (case / "system" / "blockMeshDict").read_text()
    assert "(-0.199967" in bm  # XMIN vertex
    assert "0.25)" in bm  # ZMAX = Lz + pz = 0.1 + 0.15


def test_geometry_mode_writes_final_field_once(tmp_path):
    # Uploaded-geometry solves stream residuals live and only need the FINAL
    # field for the cache, so writeInterval = iters (one write at endTime) — and
    # it must never exceed iters, else a short solve writes no field at all and
    # reconstructPar dies with "No times selected".
    case = _prepare_geometry(tmp_path / "geo", iters=40)
    cd = (case / "system" / "controlDict").read_text()
    assert "writeInterval   40" in cd
    assert "endTime         40" in cd
    # registry mode keeps its 100-iter checkpoints for restart
    reg = _prepare(tmp_path / "reg", iters=40)
    cd_reg = (reg / "system" / "controlDict").read_text()
    assert "writeInterval   100" in cd_reg


def test_prepare_geometry_flip_reorients_mesh(tmp_path):
    # flip x=1 (one quarter-turn about +x) tips the tall z axis into y.
    case = _prepare_geometry(tmp_path, flip=[1, 0, 0])
    info = json.loads((case / "case_info.json").read_text())
    assert info["flip"] == {"x": 1, "y": 0, "z": 0}
    # the ~0.1 m height is now a ~0.1 m y-extent, not a z-extent: the domain's
    # y span (Ly + py + ny = 0.1 + 0.3) exceeds the z span (Lz + pz = 0.007 + 0.15).
    y_span = info["domain"]["y"][1] - info["domain"]["y"][0]
    z_span = info["domain"]["z"][1] - info["domain"]["z"][0]
    assert y_span > z_span


def test_prepare_geometry_mesh_refinement_maps_build_level(tmp_path):
    # coarse -> 2, fine -> 4 (medium -> 3 covered above) — and the level must
    # reach snappyHexMeshDict, not just case_info.json.
    for name, level in (("c", 2), ("m", 3), ("f", 4)):
        case = _prepare_geometry(
            tmp_path / name, mesh_refinement={"c": "coarse", "m": "medium", "f": "fine"}[name]
        )
        info = json.loads((case / "case_info.json").read_text())
        assert info["build_level"] == level
        snap = (case / "system" / "snappyHexMeshDict").read_text()
        assert f"level ({level} {level})" in snap


def test_prepare_geometry_requires_object_id(tmp_path):
    import pytest

    argv = [
        "--case-dir", str(tmp_path / "case"),
        "--geometry", str(REPO / "demo-geometry" / "demo-1.PLY"),
        "--speed", "10", "--az", "90",
        "--domain-offsets", "0.15", "0.15", "0.15", "0.15", "0.15", "0",
    ]
    with pytest.raises(SystemExit):
        mk.main(argv)  # no --object-id -> argparse error before prepare()


def test_prepare_geometry_grounds_at_z_zero(tmp_path):
    import pytest

    # identity flip, scale 0.001: the seated mesh must have min z == 0.
    case = _prepare_geometry(tmp_path)
    data = (case / "constant" / "triSurface" / "bldg.stl").read_bytes()
    n = struct.unpack_from("<I", data, 80)[0]
    zmin = float("inf")
    off = 84
    for _ in range(n):
        for i in range(3):
            zmin = min(zmin, struct.unpack_from("<fff", data, off + 12 + i * 12)[2])
        off += 50
    assert zmin == pytest.approx(0.0, abs=1e-6)


# ----------------------------------------------------------------- finalise

def _balanced(text: str) -> None:
    """Braces/parens must balance after stripping comments and strings."""
    t = re.sub(r"//.*", "", text)
    t = re.sub(r'"[^"\n]*"', '""', t)
    stack = []
    pairs = {"}": "{", ")": "("}
    for ch in t:
        if ch in "{(":
            stack.append(ch)
        elif ch in "})":
            assert stack and stack[-1] == pairs[ch], f"unbalanced {ch}"
            stack.pop()
    assert not stack, "unclosed openers"


def test_finalise_fills_walls_and_leaves_no_tokens(tmp_path):
    case = _prepare(tmp_path)
    mk.finalise(case, ["bldg1", "bldg2"])
    for p in sorted(case.rglob("*")):
        if not p.is_file() or p.suffix == ".stl":
            continue
        text = p.read_text()
        assert not re.findall(r"@\w+@", text), p.name
        _balanced(text)

    u = (case / "0" / "U").read_text()
    assert re.search(r"bldg1\n    \{\n        type        noSlip", u)
    assert re.search(r"bldg2\n    \{\n        type        noSlip", u)
    cd = (case / "system" / "controlDict").read_text()
    assert "patches         (bldg1 bldg2)" in cd
    k = (case / "0" / "k").read_text()
    assert re.search(r"bldg1\n    \{\n        type        kqRWallFunction", k)
    w = (case / "0" / "omega").read_text()
    assert "omegaWallFunction" in w


_BOUNDARY = (
    "FoamFile\n{\n    version     2.0;\n    format      ascii;\n"
    "    class       polyBoundaryMesh;\n    object      boundary;\n}\n"
    "7\n{\n"
    "inlet\n{\n    type            patch;\n}\n"
    "outlet\n{\n    type            patch;\n}\n"
    "side1\n{\n    type            patch;\n}\n"
    "side2\n{\n    type            patch;\n}\n"
    "top\n{\n    type            patch;\n}\n"
    "ground\n{\n    type            wall;\n}\n"
    "bldg\n{\n    type            wall;\n}\n"
    "}\n"
)
_BASE_BOUNDARY = _BOUNDARY.replace("bldg\n{\n    type            wall;\n}\n", "")


def test_read_wall_patches(tmp_path):
    bdir = tmp_path / "constant" / "polyMesh"
    bdir.mkdir(parents=True)
    (bdir / "boundary").write_text(_BASE_BOUNDARY)
    assert mk.read_wall_patches(tmp_path) == []  # base mesh: no bldg wall


def test_read_wall_patches_prefers_latest_time_dir(tmp_path):
    """snappy writes the snapped mesh (with the bldg patch) to a NEW time dir;
    constant/polyMesh keeps the base mesh. The wall patch must come from the
    newest numeric time dir."""
    (tmp_path / "constant" / "polyMesh").mkdir(parents=True)
    (tmp_path / "constant" / "polyMesh" / "boundary").write_text(_BASE_BOUNDARY)
    for t in ("1", "2"):
        (tmp_path / t / "polyMesh").mkdir(parents=True)
        (tmp_path / t / "polyMesh" / "boundary").write_text(_BOUNDARY)
    # a non-numeric dir must be ignored
    (tmp_path / "postProcessing" / "grid").mkdir(parents=True)
    assert mk.read_wall_patches(tmp_path) == ["bldg"]


def test_read_wall_patches_post_promotion_layout(tmp_path):
    """After run_case.sh promotes the snapped mesh into constant/polyMesh, the
    old time dirs contain no polyMesh (a stale EMPTY one may linger). Must fall
    back to constant/polyMesh without crashing (the reproduced E2E bug)."""
    bdir = tmp_path / "constant" / "polyMesh"
    bdir.mkdir(parents=True)
    (bdir / "boundary").write_text(_BOUNDARY)
    (tmp_path / "0").mkdir()  # solved time dir: fields only
    (tmp_path / "0" / "U").write_text("field")
    (tmp_path / "2").mkdir()  # stale empty dir left by a buggy promotion
    assert mk.read_wall_patches(tmp_path) == ["bldg"]


def test_read_wall_patches_dedup_and_ground(tmp_path):
    bdir = tmp_path / "constant" / "polyMesh"
    bdir.mkdir(parents=True)
    (bdir / "boundary").write_text(
        "FoamFile\n{\n    version     2.0;\n    format      ascii;\n"
        "    class       polyBoundaryMesh;\n    object      boundary;\n}\n"
        "7\n{\n"
        "inlet\n{\n    type            patch;\n}\n"
        "outlet\n{\n    type            patch;\n}\n"
        "side1\n{\n    type            patch;\n}\n"
        "side2\n{\n    type            patch;\n}\n"
        "top\n{\n    type            patch;\n}\n"
        "ground\n{\n    type            wall;\n}\n"
        "bldg1\n{\n    type            wall;\n}\n"
        "bldg2\n{\n    type            wall;\n}\n"
        "}\n"
    )
    assert mk.read_wall_patches(tmp_path) == ["bldg1", "bldg2"]


# ----------------------------------------------------------------------- stl

def test_stl_conversion(tmp_path):
    ply = REPO / "data" / "building_meshes" / "tower_smooth.ply"
    if not ply.exists():
        subprocess.run(
            [sys.executable, str(REPO / "scripts" / "generate_building_ply.py")],
            check=True,
        )
    n = mk.ply_to_stl(ply, tmp_path / "out.stl")
    assert n == 12
    data = (tmp_path / "out.stl").read_bytes()
    assert len(data) == 84 + 50 * n
    assert struct.unpack_from("<I", data, 80)[0] == n
    # normals must be non-zero and consistent with the winding
    for r in range(n):
        off = 84 + 50 * r
        nx, ny, nz = struct.unpack_from("<3f", data, off)
        assert (nx, ny, nz) != (0.0, 0.0, 0.0)
    # a facade mesh (more triangles) round-trips too
    ply_f = REPO / "data" / "building_meshes" / "tower_balconies.ply"
    n_f = mk.ply_to_stl(ply_f, tmp_path / "out_b.ply.stl")
    assert n_f > 12


# ------------------------------------------------------- free-air mesh (ground off)
# The free-air mesh build (Phase 7) centres the object's z-midpoint at the origin
# (there is no ground plane to seat from). These run prepare() in geometry mode on
# a SYNTHETIC 1-m unit-cube PLY — the `demo-geometry/demo-1.PLY` fixture is absent
# on disk — so the free-air vs grounded placement, domain, force CoR and wake-box
# are pinned without it.

_CUBE_PLY = """ply
format ascii 1.0
element vertex 8
property float x
property float y
property float z
element face 12
property list uchar int vertex_indices
end_header
0 0 0
1 0 0
1 1 0
0 1 0
0 0 1
1 0 1
1 1 1
0 1 1
3 0 1 2
3 0 2 3
3 4 5 6
3 4 6 7
3 0 1 5
3 0 5 4
3 1 2 6
3 1 6 5
3 2 3 7
3 2 7 6
3 3 0 4
3 3 4 7
"""


def _prepare_unit_cube(tmp_path: Path, ground: int, **kw) -> dict:
    """Run prepare() in geometry mode on a synthetic 1-m unit cube; return its
    case_info.json. Symmetric 0.5-m clearances, base 0.2 m, wake/surface 50%."""
    ply = tmp_path / "cube.PLY"
    ply.write_text(_CUBE_PLY)
    args = dict(
        case_dir=str(tmp_path / "case"),  # prepare() mkdir -p's the case dir
        geometry=str(ply),
        object_id="obj-1",
        scale=1.0,
        flip=[0, 0, 0],
        domain_offsets=[0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
        mesh_zones=json.dumps({"baseCell": 0.2, "wake": 50, "surface": 50}),
        speed=10.0,
        az=90.0,
        el=0.0,
        float=0.0,
        ground=ground,
        iters=100,
        procs=2,
        building=None,
        facade=None,
        build_level=3,
        domain_factor=2.0,
        base_cell=2.0,
    )
    args.update(kw)
    case = mk.prepare(argparse.Namespace(**args))
    return json.loads((case / "case_info.json").read_text())


def test_free_air_mesh_builds_centred_full_box(tmp_path):
    info = _prepare_unit_cube(tmp_path, ground=0)
    # free-air: the cube's z-midpoint (0.5) is centred at the origin → placed
    # [-0.5, 0.5] on every axis; the domain extends 0.5 m past each face → the
    # floor sits BELOW the object (z = −1), a full box, not floored at z = 0.
    assert info["domain"]["z"] == pytest.approx([-1.0, 1.0], abs=1e-9)
    assert info["domain"]["x"] == pytest.approx([-1.0, 1.0], abs=1e-9)
    # the force CoR is at the placed body centre (z = 0 for a centred cube), NOT
    # at h + Lz/2 = 0.5 (the grounded value).
    assert info["CofR"] == pytest.approx([0.0, 0.0, 0.0], abs=1e-9)
    # the wake refinement box spans the centred cube + its 0.5× margin, clamped to
    # the full-box domain → the whole domain in every axis here.
    assert info["wake_box"]["min"] == pytest.approx([-1.0, -1.0, -1.0], abs=1e-9)
    assert info["wake_box"]["max"] == pytest.approx([1.0, 1.0, 1.0], abs=1e-9)
    # float_height is 0 (the client normalises a free-air object's float to 0);
    # the centred placement is driven by `ground`, not by float.
    assert info["float_height"] == 0.0


def test_grounded_mesh_builds_seated_at_zero(tmp_path):
    # The grounded path must stay unchanged: base seated at z = 0, domain floor at
    # z = 0, force CoR at h + Lz/2 = 0.5. (x/y are centred on the origin either
    # way → domain x/y = [-1, 1]; only z differs from the free-air case.)
    info = _prepare_unit_cube(tmp_path, ground=1)
    assert info["domain"]["z"] == pytest.approx([0.0, 1.5], abs=1e-9)
    assert info["domain"]["x"] == pytest.approx([-1.0, 1.0], abs=1e-9)
    assert info["CofR"] == pytest.approx([0.0, 0.0, 0.5], abs=1e-9)
    assert info["float_height"] == 0.0


def test_free_air_blockmesh_extends_below_z_zero(tmp_path):
    # The free-air domain floor is BELOW the object (z = -1 for the centred unit
    # cube) — the blockMesh must reach that floor, not hardcode its bottom at z = 0
    # (which would leave the object's bottom half outside the mesh and cut the
    # extracted surface in half). The @ZMIN@ token fills the bottom four vertices.
    _prepare_unit_cube(tmp_path, ground=0)
    bm = (tmp_path / "case" / "system" / "blockMeshDict").read_text()
    assert "@ZMIN@" not in bm  # filled, not left as a raw token
    assert "(-1 -1 -1)" in bm  # vertex 0 — the bottom back-left corner at z = -1
    assert "(-1 -1 1)" in bm    # vertex 4 — the top back-left corner at z = +1
