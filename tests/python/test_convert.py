"""Tests for scripts/convert_building_cfd.py (key recipe, grid fit, web, cp)."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[2]
CONV = REPO / "scripts" / "convert_building_cfd.py"
sys.path.insert(0, str(REPO / "scripts"))

import convert_building_cfd as conv  # noqa: E402


def run_conv(*extra: str) -> str:
    r = subprocess.run(
        [sys.executable, str(CONV), *extra], capture_output=True, text=True, cwd=REPO
    )
    assert r.returncode == 0, r.stderr
    return r.stdout


# ------------------------------------------------------------------- key recipe

BASE_ATTRS = {
    "mirrors": "On",
    "rims": "Standard",
    "spoiler": "On",
    "velocity": "10",
    "windDirection": "az=270;el=0",
    "windSpeed": "10",
    "terrainType": "Open",
    "buildingConfig": "tower_smooth",
}


def test_key_golden_vectors():
    # Hand-computed independently (sha256 over prim_path + attr values in
    # sorted-name order + sorted output names, 16 hex chars).
    assert conv.cache_key(BASE_ATTRS) == "dc799526c5707992"
    a = dict(BASE_ATTRS, windDirection="az=270;el=45")
    assert conv.cache_key(a) == "bb61cac4dd209151"
    a = dict(BASE_ATTRS, velocity="15", windSpeed="15")
    assert conv.cache_key(a) == "550756363cdaadcd"


def test_key_no_collision_across_24_directions():
    keys = set()
    for th in range(0, 360, 45):
        for ph in (-45, 0, 45):
            a = dict(BASE_ATTRS, windDirection=f"az={th};el={ph}")
            keys.add(conv.cache_key(a))
    assert len(keys) == 24, "cache keys collide across (theta, phi)"


# ------------------------------------------------------------- synthetic fields

def make_grid(tmp: Path, nx=4, ny=3, nz=2, origin=(0.0, 0.0, 0.0), spacing=(1.0, 1.0, 1.0), turb=False):
    ox, oy, oz = origin
    sx, sy, sz = spacing
    u_lines, p_lines = [], []
    k_lines = omega_lines = None
    if turb:
        k_lines, omega_lines = [], []
    for iz in range(nz):
        for iy in range(ny):
            for ix in range(nx):  # x-fastest
                x, y, z = ox + ix * sx, oy + iy * sy, oz + iz * sz
                ux, uy, uz = 10.0 + ix, 0.5 * iy, 0.1 * iz
                p = -(ix + 2 * iy + 3 * iz)
                u_lines.append(f"{x} {y} {z} {ux} {uy} {uz}")
                p_lines.append(f"{x} {y} {z} {p}")
                if turb:
                    # distinct ramps so a wrong-axis fit is caught
                    k_lines.append(f"{x} {y} {z} {100.0 + ix + 2 * iy + 3 * iz}")
                    omega_lines.append(f"{x} {y} {z} {200.0 + ix - iy + 0.5 * iz}")
    (tmp / "u.csv").write_text("\n".join(u_lines))
    (tmp / "p.csv").write_text("\n".join(p_lines))
    if turb:
        (tmp / "k.csv").write_text("\n".join(k_lines))
        (tmp / "omega.csv").write_text("\n".join(omega_lines))


def test_openfoam_roundtrip(tmp_path):
    make_grid(tmp_path)
    out = run_conv(
        "--input-format", "openfoam",
        "--u-csv", str(tmp_path / "u.csv"),
        "--p-csv", str(tmp_path / "p.csv"),
        "--origin", "0", "0", "0",
        "--spacing", "1", "1", "1",
        "--extent", "4", "3", "2",
        "--wind-direction", "az=270;el=0",
        "--wind-speed", "10",
        "--building-config", "tower_smooth",
        "--output-dir", str(tmp_path / "cache"),
    )
    assert "dc799526c5707992" in out
    npz = np.load(tmp_path / "cache" / "dc799526c5707992.npz")
    assert npz["velocity"].dtype == np.float32
    assert npz["velocity"].shape == (24, 3)
    assert npz["EXTENT_MAX"].tolist() == [3, 2, 1]
    # x-fastest: first row = (x=0,y=0,z=0)
    assert np.allclose(npz["velocity"][0], [10.0, 0.0, 0.0], atol=1e-5)
    assert np.isclose(npz["pressure"][0], 0.0, atol=1e-5)
    assert np.isclose(npz["pressure"][9], -5.0, atol=1e-5)  # ix=1, iy=2, iz=0 -> slot 1+2*4
    assert np.allclose(npz["velocity_magnitude"][0], 10.0, atol=1e-5)

    side = json.loads((tmp_path / "cache" / "dc799526c5707992.json").read_text())
    assert side["prim_path"] == "/World/Inference"
    assert side["app_state"]["omni:rtwt:app_state:windDirection"] == "az=270;el=0"
    assert side["grid"] == {
        "origin": [0.0, 0.0, 0.0], "spacing": [1.0, 1.0, 1.0], "dims": [4, 3, 2]
    }
    assert "created" in side and len(side["requested_outputs"]) == 3
    # no --k-csv/--omega-csv -> no turbulence arrays (the pre-turbulence default)
    assert "k" not in npz.files and "omega" not in npz.files


def test_openfoam_turbulence_roundtrip(tmp_path):
    """k-ω SST scalars sampled alongside U/p: carried in the .npz (f32, correct
    x-fastest values), the cache key UNCHANGED (turbulence is non-keying), and
    the sidecar lists them."""
    make_grid(tmp_path, turb=True)
    out = run_conv(
        "--input-format", "openfoam",
        "--u-csv", str(tmp_path / "u.csv"),
        "--p-csv", str(tmp_path / "p.csv"),
        "--k-csv", str(tmp_path / "k.csv"),
        "--omega-csv", str(tmp_path / "omega.csv"),
        "--origin", "0", "0", "0",
        "--spacing", "1", "1", "1",
        "--extent", "4", "3", "2",
        "--wind-direction", "az=270;el=0",
        "--wind-speed", "10",
        "--building-config", "tower_smooth",
        "--output-dir", str(tmp_path / "cache"),
    )
    # KEY unchanged: turbulence is non-keying -> the same on-ground tower golden
    # key as the no-turbulence case
    assert "dc799526c5707992" in out
    npz = np.load(tmp_path / "cache" / "dc799526c5707992.npz")
    assert npz["k"].dtype == np.float32
    assert npz["omega"].dtype == np.float32
    assert npz["k"].shape == (24,) and npz["omega"].shape == (24,)
    # x-fastest: first row = (ix=0,iy=0,iz=0) -> k=100, omega=200
    assert np.isclose(npz["k"][0], 100.0, atol=1e-4)
    assert np.isclose(npz["omega"][0], 200.0, atol=1e-4)
    # a non-zero interior slot (ix=1,iy=2,iz=0) -> slot 1+2*4=9
    # k = 100+1+4+0 = 105 ; omega = 200+1-2+0 = 199
    assert np.isclose(npz["k"][9], 105.0, atol=1e-4)
    assert np.isclose(npz["omega"][9], 199.0, atol=1e-4)
    side = json.loads((tmp_path / "cache" / "dc799526c5707992.json").read_text())
    assert side["requested_outputs"] == [
        "nvdb_pressure", "nvdb_velocity", "nvdb_velocity_magnitude",
        "nvdb_k", "nvdb_omega",
    ]


def test_web_copies_turbulence(tmp_path):
    """--web resamples the turbulence scalars too, so the web copy carries
    k/omega at the reduced resolution (a uniform field stays uniform); the
    full-res copy also carries them."""
    n = 16
    u_lines, p_lines, k_lines, o_lines = [], [], [], []
    for iz in range(n):
        for iy in range(n):
            for ix in range(n):
                u_lines.append(f"{ix} {iy} {iz} 10.0 0.0 0.0")
                p_lines.append(f"{ix} {iy} {iz} 5.0")
                k_lines.append(f"{ix} {iy} {iz} 4.2")
                o_lines.append(f"{ix} {iy} {iz} 1.7")
    (tmp_path / "u.csv").write_text("\n".join(u_lines))
    (tmp_path / "p.csv").write_text("\n".join(p_lines))
    (tmp_path / "k.csv").write_text("\n".join(k_lines))
    (tmp_path / "o.csv").write_text("\n".join(o_lines))
    wdir = tmp_path / "web"
    run_conv(
        "--input-format", "openfoam",
        "--u-csv", str(tmp_path / "u.csv"),
        "--p-csv", str(tmp_path / "p.csv"),
        "--k-csv", str(tmp_path / "k.csv"),
        "--omega-csv", str(tmp_path / "o.csv"),
        "--origin", "0", "0", "0",
        "--spacing", "1", "1", "1",
        "--extent", str(n), str(n), str(n),
        "--wind-direction", "az=270;el=0",
        "--wind-speed", "10",
        "--building-config", "tower_smooth",
        "--web", "8",
        "--web-output-dir", str(wdir),
        "--output-dir", str(tmp_path / "cache"),
    )
    # web copy: same key, at 8^3, uniform k/omega
    wnpz = np.load(wdir / "dc799526c5707992.npz")
    assert wnpz["EXTENT_MAX"].tolist() == [7, 7, 7]
    assert wnpz["k"].shape == (8 ** 3,)
    assert np.allclose(wnpz["k"], 4.2, atol=1e-5)
    assert np.allclose(wnpz["omega"], 1.7, atol=1e-5)
    # full-res copy: at 16^3, uniform k/omega
    full = np.load(tmp_path / "cache" / "dc799526c5707992.npz")
    assert full["k"].shape == (16 ** 3,)
    assert np.allclose(full["k"], 4.2, atol=1e-5)


def test_resample_scalar_uniform_and_passthrough():
    # the turbulence web-resampler keeps a uniform field uniform (mirrors
    # test_web_downsample for a scalar) and is a passthrough on an unchanged grid
    n = 16
    f = np.full(n ** 3, 7.5)
    out = conv._resample_scalar(f, (n, n, n), (8, 8, 8))
    assert out.shape == (512,)
    assert np.allclose(out, 7.5, atol=1e-6)
    assert conv._resample_scalar(f, (n, n, n), (n, n, n)) is f


def test_resample_scalar_linear_field():
    # trilinear is exact for a linear-in-x scalar: k(x)=3x stays k(x)=3x after
    # the axis-aligned resample (a wrong-axis swap would break this)
    nx = 16
    x = np.linspace(0.0, 15.0, nx)
    f = (3.0 * x).copy()  # ny=nz=1 -> flat layout is (nx,)
    out = conv._resample_scalar(f, (nx, 1, 1), (8, 1, 1))
    xnew = np.linspace(0.0, 15.0, 8)
    assert np.allclose(out, 3.0 * xnew, atol=1e-6)


def test_mesh_quality_merged_into_sidecar(tmp_path):
    # --mesh-quality merges the block into the sidecar (mirrors --forces) and
    # does NOT change the cache key (it's a sidecar block, not an app_state attr)
    make_grid(tmp_path)
    mq = tmp_path / "mesh_quality.json"
    mq.write_text(json.dumps(
        {"cells": 506009, "max_skewness": 0.705893, "mesh_ok": True}
    ))
    run_conv(
        "--input-format", "openfoam",
        "--u-csv", str(tmp_path / "u.csv"),
        "--p-csv", str(tmp_path / "p.csv"),
        "--origin", "0", "0", "0",
        "--spacing", "1", "1", "1",
        "--extent", "4", "3", "2",
        "--wind-direction", "az=270;el=0",
        "--wind-speed", "10",
        "--building-config", "tower_smooth",
        "--mesh-quality", str(mq),
        "--output-dir", str(tmp_path / "cache"),
    )
    # key unchanged: still the on-ground tower golden key
    side_path = tmp_path / "cache" / "dc799526c5707992.json"
    assert side_path.exists()
    side = json.loads(side_path.read_text())
    assert side["mesh_quality"] == {
        "cells": 506009, "max_skewness": 0.705893, "mesh_ok": True
    }


def test_out_of_bounds_rejected(tmp_path):
    make_grid(tmp_path)
    r = subprocess.run(
        [sys.executable, str(CONV),
         "--input-format", "openfoam",
         "--u-csv", str(tmp_path / "u.csv"),
         "--p-csv", str(tmp_path / "p.csv"),
         "--origin", "5", "0", "0",  # wrong origin -> points outside
         "--extent", "4", "3", "2",
         "--wind-speed", "10",
         "--building-config", "tower_smooth",
         "--output-dir", str(tmp_path / "c")],
        capture_output=True, text=True, cwd=REPO,
    )
    assert r.returncode != 0
    assert "outside the grid bounds" in r.stderr


# --------------------------------------------------------------------- web

def test_web_downsample(tmp_path):
    # 16x16x16 uniform field: downsample must stay uniform
    n = 16
    u = np.full((n ** 3, 3), [10.0, 2.0, 3.0])
    p = np.full(n ** 3, 5.0)
    wv, wp, ext = conv.downsample(u, p, (n, n, n), 8)
    assert ext == (8, 8, 8)
    assert wv.shape == (512, 3)
    assert np.allclose(wv, [10.0, 2.0, 3.0], atol=1e-6)
    assert np.allclose(wp, 5.0, atol=1e-6)
    # no-op when small enough
    wv2, wp2, ext2 = conv.downsample(u, p, (n, n, n), 16)
    assert ext2 == (n, n, n)


# ----------------------------------------------------------------------- cp

def test_rdbu_endpoints():
    c = conv.rdbu_color(np.array([-2.0, -1.0, 0.0, 1.0, 2.0]))
    assert np.allclose(c[0], np.array((5, 48, 97)) / 255.0, atol=1e-6)   # clamped at -1
    assert np.allclose(c[1], np.array((5, 48, 97)) / 255.0, atol=1e-6)
    assert np.allclose(c[2], np.array((247, 247, 247)) / 255.0, atol=1e-6)
    assert np.allclose(c[3], np.array((103, 0, 31)) / 255.0, atol=1e-6)
    assert np.allclose(c[4], np.array((103, 0, 31)) / 255.0, atol=1e-6)   # clamped at +1


def test_cp_ply_shuffled_order(tmp_path):
    """write_cp_ply must match p to vertices by coordinate, not row order."""
    mesh_dir = REPO / "data" / "building_meshes"
    src = mesh_dir / "tower_smooth.ply"
    if not src.exists():
        subprocess.run(
            [sys.executable, str(REPO / "scripts" / "generate_building_ply.py")], check=True
        )
    verts, _ = conv._read_ply_simple(src)
    q = 0.5 * 1.225 * 10.0 * 10.0
    pval = np.where(verts[:, 0] < 0, q, -q)
    lines = [f"{v[0]} {v[1]} {v[2]} {p}" for v, p in zip(verts, pval, strict=True)]
    rng = np.random.default_rng(0)
    rng.shuffle(lines)  # scramble the sampled row order
    (tmp_path / "surf_p.csv").write_text("\n".join(lines))
    out_ply = tmp_path / "out_cp.ply"
    conv.write_cp_ply(src, out_ply, tmp_path / "surf_p.csv", 1.225, 10.0)
    cv, _ = conv._read_ply_simple(out_ply)
    assert cv.shape == (len(verts), 6)
    wind = cv[verts[:, 0] < 0]
    lee = cv[verts[:, 0] >= 0]
    assert np.allclose(wind[:, 3:6], np.array((103, 0, 31)) / 255.0, atol=1e-5)
    assert np.allclose(lee[:, 3:6], np.array((5, 48, 97)) / 255.0, atol=1e-5)


def test_cp_ply_written(tmp_path):
    make_grid(tmp_path)
    mesh_dir = REPO / "data" / "building_meshes"
    if not (mesh_dir / "tower_smooth.ply").exists():
        subprocess.run(
            [sys.executable, str(REPO / "scripts" / "generate_building_ply.py")], check=True
        )
    src = mesh_dir / "tower_smooth.ply"
    verts, _ = conv._read_ply_simple(src)
    # p = +q on windward (x<0 side), -q on leeward; q = 0.5*1.225*100 = 61.25
    q = 0.5 * 1.225 * 10.0 * 10.0
    pval = np.where(verts[:, 0] < 0, q, -q)
    lines = [f"{v[0]} {v[1]} {v[2]} {p}" for v, p in zip(verts, pval, strict=True)]
    (tmp_path / "surf_p.csv").write_text("\n".join(lines))
    out = run_conv(
        "--input-format", "openfoam",
        "--u-csv", str(tmp_path / "u.csv"),
        "--p-csv", str(tmp_path / "p.csv"),
        "--extent", "4", "3", "2",
        "--wind-speed", "10",
        "--building-config", "tower_smooth",
        "--surface-ply", str(src),
        "--cp-ply", str(tmp_path / "out_cp.ply"),
        "--surface-p-csv", str(tmp_path / "surf_p.csv"),
        "--output-dir", str(tmp_path / "cache"),
    )
    assert "vertices" in out
    cv, _ = conv._read_ply_simple(tmp_path / "out_cp.ply")
    assert cv.shape == (len(verts), 6)
    # windward vertices -> red end (#67001f), leeward -> blue end (#053061)
    wind = cv[verts[:, 0] < 0]
    lee = cv[verts[:, 0] >= 0]
    assert np.allclose(wind[:, 3:6], np.array((103, 0, 31)) / 255.0, atol=1e-5)
    assert np.allclose(lee[:, 3:6], np.array((5, 48, 97)) / 255.0, atol=1e-5)
