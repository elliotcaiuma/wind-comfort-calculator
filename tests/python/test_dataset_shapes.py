"""Tests for scripts/dataset/shapes.py (procedural building mesh families)."""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

from dataset import shapes as S  # noqa: E402
from ply_io import read_ply  # noqa: E402


GOOD_PARAMS = {
    "box": {"width": 1.2, "depth": 0.8, "height": 20.0},
    "l_shape": {"width": 1.4, "depth": 1.2, "height": 24.0,
                "arm_x": 0.45, "arm_y": 0.5},
    "t_shape": {"width": 1.5, "depth": 1.2, "height": 30.0,
                "bar_y": 0.4, "stem_x": 0.35},
    "u_courtyard": {"width": 1.6, "depth": 1.4, "height": 18.0,
                    "arm": 0.25, "back": 0.3},
    "cylinder": {"radius_x": 0.7, "radius_y": 0.45, "height": 36.0},
    "gable": {"width": 1.1, "depth": 0.9, "height": 14.0, "eave": 0.5},
    "stepped": {"width": 1.2, "depth": 1.0, "height": 40.0,
                "shrink": 0.25, "steps": 3},
}


def _signed_volume(verts, faces):
    v = np.asarray(verts, dtype=float)
    f = np.asarray(faces)
    v0, v1, v2 = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    return float(np.einsum("ij,ij->i", v0, np.cross(v1, v2)).sum() / 6.0)


def _is_closed_manifold(faces):
    directed = {}
    for a, b, c in np.asarray(faces).tolist():
        for e in ((a, b), (b, c), (c, a)):
            directed[e] = directed.get(e, 0) + 1
    return all(cnt == 1 and directed.get((b, a)) == 1
               for (a, b), cnt in directed.items())


@pytest.mark.parametrize("family", S.SHAPE_FAMILIES)
def test_every_family_builds_closed_grounded_centred_mesh(family):
    p = GOOD_PARAMS[family]
    verts, faces = S.make_shape(family, p)
    H = p["height"]
    assert verts.ndim == 2 and verts.shape[1] == 3
    assert faces.ndim == 2 and faces.shape[1] == 3 and len(faces) >= 12
    assert _is_closed_manifold(faces)
    assert _signed_volume(verts, faces) > 0
    mn, mx = verts.min(axis=0), verts.max(axis=0)
    assert mn[2] == pytest.approx(0.0, abs=1e-9)
    assert mx[2] == pytest.approx(H, abs=1e-9)
    assert mn[0] + mx[0] == pytest.approx(0.0, abs=1e-7)
    assert mn[1] + mx[1] == pytest.approx(0.0, abs=1e-7)
    # footprint <= 2H on both axes
    assert (mx[0] - mn[0]) <= 2.0 * H + 1e-6
    assert (mx[1] - mn[1]) <= 2.0 * H + 1e-6
    # bbox matches shape_bbox
    bbox = S.shape_bbox(family, p)
    np.testing.assert_allclose(bbox[0], mn, atol=1e-9)
    np.testing.assert_allclose(bbox[1], mx, atol=1e-9)


@pytest.mark.parametrize("family", S.SHAPE_FAMILIES)
def test_prism_volume_equals_cap_area_times_height(family):
    if family in ("cylinder", "gable", "stepped"):
        pytest.skip("non-prismatic / curved family")
    p = GOOD_PARAMS[family]
    verts, faces = S.make_shape(family, p)
    H = p["height"]
    vol = _signed_volume(verts, faces)
    area = vol / H  # prism area = volume / H
    if family == "box":
        expect = p["width"] * H * p["depth"] * H
    elif family == "l_shape":
        W, D = p["width"] * H, p["depth"] * H
        ax, ay = p["arm_x"] * W, p["arm_y"] * D
        expect = W * D - (W - ax) * (D - ay)
    elif family == "t_shape":
        W, D = p["width"] * H, p["depth"] * H
        sx, by = p["stem_x"] * W, p["bar_y"] * D
        expect = W * by + sx * (D - by)
    else:  # u_courtyard
        W, D = p["width"] * H, p["depth"] * H
        aw, bd = p["arm"] * W, p["back"] * D
        expect = W * D - (W - 2 * aw) * (D - bd)
    assert area == pytest.approx(expect, rel=1e-9)


def test_stepped_has_requested_tiers_and_shrinks():
    p = GOOD_PARAMS["stepped"]
    verts, faces = S.make_shape("stepped", p)
    H = p["height"]
    n = p["steps"]
    W = p["width"] * H
    zs = np.unique(np.round(verts[:, 2], 9))
    assert len(zs) == n + 1                   # 0, H/n, ..., H
    np.testing.assert_allclose(zs, [k * H / n for k in range(n + 1)], atol=1e-6)
    # each tier's footprint width is W * (1-shrink)^k: at level k the vertex
    # ring has half-width W_k/2 (outer, from tier k-1's top) and W_{k+1}/2
    # (inner, from tier k+1's bottom). The top face fixes the last tier.
    for k in range(n):
        sel = np.isclose(verts[:, 2], k * H / n, atol=1e-9)
        assert sel.any()
    top = np.isclose(verts[:, 2], H, atol=1e-9)
    expect_top = W * (1.0 - p["shrink"]) ** (n - 1)
    got_top = verts[top, 0].max() - verts[top, 0].min()
    assert got_top == pytest.approx(expect_top, rel=1e-9)
    # intermediate levels carry two distinct half-widths (outer + inner)
    for k in range(1, n):
        sel = np.isclose(verts[:, 2], k * H / n, atol=1e-9)
        halfs = np.unique(np.round(np.abs(verts[sel, 0]), 9))
        assert len(halfs) == 2
        inner, outer = halfs[0], halfs[1]
        assert outer == pytest.approx(W * (1.0 - p["shrink"]) ** (k - 1) / 2)
        assert inner == pytest.approx(W * (1.0 - p["shrink"]) ** k / 2)


def test_cylinder_radii_match_ellipse():
    p = GOOD_PARAMS["cylinder"]
    verts, faces = S.make_shape("cylinder", p)
    H = p["height"]
    r = np.hypot(verts[:, 0] / (p["radius_x"] * H),
                 verts[:, 1] / (p["radius_y"] * H))
    # all non-axis vertices lie on the unit ellipse (x/a)^2 + (y/b)^2 = 1
    on_rim = np.abs(r - 1.0) < 1e-9
    assert on_rim.sum() >= 2 * S.CYLINDER_SEGMENTS
    assert len(faces) == 4 * S.CYLINDER_SEGMENTS  # 2 side tris + 2 cap tris / seg


def test_ply_round_trip(tmp_path):
    p = GOOD_PARAMS["l_shape"]
    verts, faces = S.make_shape("l_shape", p)
    path = S.write_shape("l_shape", p, tmp_path / "l.ply")
    rv, rf = read_ply(path)
    assert len(rv) == len(verts) and len(rf) == len(faces)
    np.testing.assert_allclose(np.asarray(rv), verts, atol=1e-5)
    np.testing.assert_array_equal(np.asarray(rf), faces)


def test_validate_params_rejects_bad_input():
    with pytest.raises(ValueError):
        S.validate_params("nope", {})
    good = GOOD_PARAMS["box"]
    with pytest.raises(ValueError):
        S.validate_params("box", {k: v for k, v in good.items() if k != "depth"})
    with pytest.raises(ValueError):
        S.validate_params("box", {**good, "extra": 1})
    with pytest.raises(ValueError):
        S.validate_params("box", {**good, "width": 2.5})   # > 2H footprint cap
    with pytest.raises(ValueError):
        S.validate_params("box", {**good, "height": float("nan")})
    with pytest.raises(ValueError):
        S.validate_params("box", {**good, "width": True})
    with pytest.raises(ValueError):
        S.validate_params("stepped", {**GOOD_PARAMS["stepped"], "steps": 2.5})


def test_validate_params_normalises_int_steps():
    p = S.validate_params("stepped", {**GOOD_PARAMS["stepped"], "steps": 2.0})
    assert p["steps"] == 2 and isinstance(p["steps"], int)


def test_shape_ids_stable_and_param_sensitive():
    p = GOOD_PARAMS["box"]
    a = S.shape_id_for("box", p)
    b = S.shape_id_for("box", dict(p))
    assert a == b and a.startswith("box-") and len(a) == len("box-") + 10
    assert S.shape_id_for("box", {**p, "width": 1.1}) != a
    assert S.shape_id_for("box", p, label="custom").startswith("custom-")
    with pytest.raises(ValueError):
        S.shape_id_for("box", {**p, "width": 99})
