"""Tests for scripts/check_mesh.py (checkMesh output parsing + sidecar block).

The fixture is a faithful excerpt of real checkMesh v2412 output (captured
2026-10-31 from the floating-tower case), so the test documents the exact line
format the parser depends on.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import check_mesh as cm  # noqa: E402

# Real checkMesh v2412 stats (floating tower, ~506k cells).
CHECKMESH = """\
Mesh stats
    points:           571878
    faces:            1583659
    internal faces:   1509353
    cells:            506009
    faces per cell:   6.11256
    boundary patches: 7
    point zones:      1

Overall number of cells of each type:
    hexahedra:     486116
    prisms:        0
    wedges:        0
    pyramids:      0
    tet wedges:    0
    tetrahedra:    0
    polyhedra:     19893

Checking geometry...
    Overall domain bounding box (-115 -110 0) (115 110 150)
    Max cell openness = 3.92825e-16 OK.
    Max aspect ratio = 1.56244 OK.
    Minimum face area = 0.07771. Maximum face area = 9.18609.  Face area magnitudes OK.
    Min volume = 0.04472. Max volume = 27.4794.  Total volume = 7.56001e+06.  Cell volumes OK.
    Mesh non-orthogonality Max: 35.3001 average: 5.70626
    Non-orthogonality check OK.
    Max skewness = 0.705893 OK.

Mesh OK.

End
"""


def test_parse_all_stats():
    q = cm.parse_checkmesh(CHECKMESH)
    assert q["cells"] == 506009
    assert q["faces"] == 1583659
    assert q["internal_faces"] == 1509353
    assert q["points"] == 571878
    assert q["boundary_patches"] == 7
    assert q["hexahedra"] == 486116
    assert q["polyhedra"] == 19893
    assert abs(q["faces_per_cell"] - 6.11256) < 1e-9
    assert abs(q["max_skewness"] - 0.705893) < 1e-9
    assert abs(q["max_non_orthogonality"] - 35.3001) < 1e-9
    assert abs(q["avg_non_orthogonality"] - 5.70626) < 1e-9
    assert abs(q["max_aspect_ratio"] - 1.56244) < 1e-9
    assert abs(q["min_volume"] - 0.04472) < 1e-9
    assert abs(q["max_volume"] - 27.4794) < 1e-9
    assert abs(q["total_volume"] - 7.56001e6) < 1.0  # parsed from scientific notation
    assert abs(q["min_face_area"] - 0.07771) < 1e-9
    assert abs(q["max_face_area"] - 9.18609) < 1e-9
    assert abs(q["max_cell_openness"] - 3.92825e-16) < 1e-30
    assert q["mesh_ok"] is True


def test_total_face_not_confused_with_internal_face():
    q = cm.parse_checkmesh(CHECKMESH)
    # `internal faces:` must not match the `faces:` pattern and vice-versa
    assert q["faces"] == 1583659
    assert q["internal_faces"] == 1509353
    assert q["faces"] != q["internal_faces"]


def test_mesh_broken_verdict():
    q = cm.parse_checkmesh(CHECKMESH.replace("Mesh OK.", "Mesh broken."))
    assert q["mesh_ok"] is False


def test_last_match_wins_across_time_dirs():
    # an older base-mesh block (8 cells) printed before the snapped mesh
    text = "Mesh stats\n    cells:            8\n" + CHECKMESH
    q = cm.parse_checkmesh(text)
    assert q["cells"] == 506009  # the snapped (newest) mesh, not the base 8


def test_empty_text_gives_empty_block():
    assert cm.parse_checkmesh("") == {}


def test_main_writes_block(tmp_path):
    log = tmp_path / "checkmesh.log"
    log.write_text(CHECKMESH)
    case = tmp_path / "case"
    case.mkdir()
    cm.main(["--case", str(case), "--checkmesh-log", str(log)])
    q = json.loads((case / "mesh_quality.json").read_text())
    assert q["cells"] == 506009
    assert q["mesh_ok"] is True
    assert q["max_skewness"] == pytest.approx(0.705893)


def test_main_missing_log_errors(tmp_path):
    case = tmp_path / "case"
    case.mkdir()
    with pytest.raises(SystemExit):
        cm.main(["--case", str(case),
                 "--checkmesh-log", str(tmp_path / "nope.log")])


def test_main_unparseable_log_errors(tmp_path):
    case = tmp_path / "case"
    case.mkdir()
    log = tmp_path / "garbage.log"
    log.write_text("no mesh stats in this file\n")
    with pytest.raises(SystemExit):
        cm.main(["--case", str(case), "--checkmesh-log", str(log)])
