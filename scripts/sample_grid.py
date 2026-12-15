#!/usr/bin/env python3
"""Resample a solved case onto the viewer's regular grid.

v2412 has NO `sample` function object (src/sampling contains only
probes/patchProbes), so the grid for the cache converter is produced
after the solve, directly from the native OpenFOAM files — no VTK round
trip (foamToVTK v2412 remaps axes, writes snapped polyhedra in a lossy
hex/wedge encoding, and downcasts to float32; its output is kept only
for ParaView fact-checks):

    python3 scripts/sample_grid.py --case DIR --time T [--dims 96 96 64]

Reads (pure numpy — no OpenFOAM or VTK needed at post-process time):
  constant/polyMesh/{points,faces,owner,neighbour}
      (a v2412 polyMesh has no `cells` file — the cell->face list is
      derived by inverting owner/neighbour, as OpenFOAM does internally)
  <case>/<time>/{U,p}                     (ascii or binary internalField)
  <case>/<time>/{k,omega}                 (OPTIONAL — the k-ω SST turbulence
                                           scalars; sampled alongside U/p when
                                           the case carries them, the B3
                                           turbulence-viz feed)

and writes postProcessing/grid/<time>/ (or --out):

    grid_U.csv     `# x y z Ux Uy Uz` header + one row per voxel, x-fastest
    grid_p.csv     `# x y z p`
    grid_k.csv     `# x y z k`     (only when the case has a k field)
    grid_omega.csv `# x y z omega` (only when the case has an omega field)

Grid convention: `--dims` voxels span the case domain (case_info.json
`domain`), voxel centers at `origin + (i + 0.5) * span / N` per axis.
postprocess_forces.py derives origin/spacing from the CSV itself, so the
converter's `_grid_indices` (rint((xyz-origin)/spacing)) lands on exact
integers. Voxels with no containing CFD cell (inside the solid) are written
as 0 — the physically sensible solid fill. A voxel strictly inside the
building's bbox that DOES have a cell is NOT zero-filled: that is air
passing through a hole in the object, and its solved flow is real data the
viewer must keep (the old `--solid-stl` blanket bbox zero-fill erased
exactly this — removed 2026-11-06; the no-cell rule above is the only solid
mask, and the viewer's integrator additionally stops lines whose sampled
speed collapses to the wall-band noise floor).

Interpolation: a voxel gets the trilinear combination of the cell-center
values of the cells sharing the corner of its containing cell nearest to
the voxel (the center-lattice scheme VTK's GeneralDataSetInterpolator
uses). The containing cell is found by testing the voxel against every
face plane of the cell's polyhedron; the expected sign of each face
distance is taken from the cell centroid (winding-agnostic — OpenFOAM
face windings are owner-relative, so raw face normals are mixed inside
a cell). Works for hex/wedge/penta/snapped cells alike. The "min vs
max" center grouping along each axis is a midpoint split (NOT isclose):
cell centers are face-centroid averages and carry ~1e-4 float jitter,
larger than isclose's tolerance, so an isclose split matched no cell and
made every weight the max-side weight — the weights summed to ~N instead
of 1 and the value was extrapolated ~N×. Degenerate candidate sets
(refinement transitions, more/fewer than 2 cells at the corner, query
outside the candidate-center box, or weights that don't sum to 1) fall
back to the containing cell's own value.

The pure readers/interpolator live in `scripts/dataset/grid_sampling.py`
(shared with the WCC-Aero dataset exporter); this module re-exports every
name so existing callers (`postprocess_mesh.py`, the pytest suite) are
unchanged.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from dataset.grid_sampling import (  # noqa: E402,F401  (re-exported names)
    _NUM,
    _TOL,
    _cell_bboxes,
    _cell_vertex_pairs,
    _read_count_body,
    _read_faces,
    _read_field,
    _read_intlist,
    _read_points,
    _strip_comments,
    _vertex_csr,
    assign_cells,
    bbox_voxel_range,
    cell_centers,
    cell_faces,
    face_planes,
    grid_points,
    internal_face_labels,
    sample_values,
)


# ------------------------------------------------------------------ main

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--case", required=True, type=Path)
    ap.add_argument("--time", required=True, type=str,
                    help="solved time dir (e.g. 500)")
    ap.add_argument("--dims", type=int, nargs=3, default=(96, 96, 64),
                    metavar=("NX", "NY", "NZ"),
                    help="viewer grid resolution (default 96 96 64)")
    ap.add_argument("--out", type=Path, default=None,
                    help="output dir (default <case>/postProcessing/grid/<time>)")
    args = ap.parse_args(argv)

    case: Path = args.case
    for f in (
        case / "case_info.json",
        case / "constant" / "polyMesh" / "points",
        case / "constant" / "polyMesh" / "faces",
        case / "constant" / "polyMesh" / "owner",
        case / "constant" / "polyMesh" / "neighbour",
        case / "constant" / "polyMesh" / "boundary",
        case / args.time / "U",
        case / args.time / "p",
    ):
        if not f.exists():
            sys.exit(f"missing {f} — is this a finished make_case.py case?")

    out = args.out or case / "postProcessing" / "grid" / args.time
    out.mkdir(parents=True, exist_ok=True)

    pm = case / "constant" / "polyMesh"
    points = _read_points(pm / "points")
    # domain from case_info (make_case.py); older cases fall back to the
    # point cloud's bbox (== the background blockMesh box)
    info = json.loads((case / "case_info.json").read_text())
    dom_info = info.get("domain")
    if dom_info:
        dom = {ax: tuple(dom_info[ax]) for ax in "xyz"}
    else:
        lo, hi = points.min(axis=0), points.max(axis=0)
        dom = {"x": (float(lo[0]), float(hi[0])),
               "y": (float(lo[1]), float(hi[1])),
               "z": (float(lo[2]), float(hi[2]))}
    face_off, face_flat = _read_faces(pm / "faces")
    owner = _read_intlist(pm / "owner")
    neighbour = _read_intlist(pm / "neighbour")
    U = _read_field(case / args.time / "U")
    p = _read_field(case / args.time / "p")

    int_labels = internal_face_labels(pm / "boundary", face_off.size - 1)
    cell_off, cf, n_cells = cell_faces(owner, neighbour, int_labels)
    if U.shape[0] != n_cells or p.shape[0] != n_cells:
        sys.exit(f"mesh has {n_cells} cells but U has {U.shape[0]}, p has {p.shape[0]}")
    # k-ω SST turbulence scalars, sampled alongside U/p when the case carries
    # them (the B3 turbulence-viz feed). Optional per field: a laminar /
    # non-k-ω case has no k or omega, so its grid_k / grid_omega CSVs are simply
    # not written (no hard failure — the viewer omits the turbulence data).
    tdir = case / args.time
    turb_fields = []  # (tag, cell-field (n_cells,))
    for name in ("k", "omega"):
        fpath = tdir / name
        if fpath.exists():
            field = _read_field(fpath)
            if field.shape[0] != n_cells:
                sys.exit(f"mesh has {n_cells} cells but {name} has {field.shape[0]}")
            turb_fields.append((name, field))
    print(f"mesh: {points.shape[0]} points, {face_off.size - 1} faces, "
          f"{n_cells} cells"
          + (f", sampling {', '.join(t for t, _ in turb_fields)}" if turb_fields else ""))

    face_a, face_n = face_planes(points, face_off, face_flat)
    pv_cells, pv_verts = _cell_vertex_pairs(
        face_off, face_flat, owner, neighbour, int_labels
    )
    cv_off, cv, vc_off, vc = _vertex_csr(pv_cells, pv_verts)
    cmin, cmax = _cell_bboxes(points, pv_cells, pv_verts, n_cells)
    centers = cell_centers(points, face_off, face_flat, cf, cell_off, n_cells)

    dims = tuple(args.dims)  # type: ignore[arg-type]
    pts, origin, h = grid_points(dom, dims)
    print(f"grid: {pts.shape[0]} points, origin={origin}, spacing={h}")

    assigned = assign_cells(
        pts, cmin, cmax, face_a, face_n, cf, cell_off, centers, origin, h, dims
    )
    u = sample_values(pts, points, cv_off, cv, vc_off, vc, centers, U, assigned)
    pv_ = sample_values(pts, points, cv_off, cv, vc_off, vc, centers, p, assigned)
    turb_grid = [(tag, sample_values(pts, points, cv_off, cv, vc_off, vc,
                                     centers, field, assigned))
                 for tag, field in turb_fields]
    n_missing = int((assigned < 0).sum())
    print(f"zero-filled {n_missing}/{pts.shape[0]} voxels "
          f"(no containing cell / building interior)")

    np.savetxt(out / "grid_U.csv",
               np.column_stack([pts, u]),
               header="x y z Ux Uy Uz", comments="# ", fmt="%.6f")
    np.savetxt(out / "grid_p.csv",
               np.column_stack([pts, pv_]),
               header="x y z p", comments="# ", fmt="%.6f")
    print(f"wrote {out / 'grid_U.csv'} and {out / 'grid_p.csv'}")
    for tag, vals in turb_grid:
        csv = out / f"grid_{tag}.csv"
        np.savetxt(csv, np.column_stack([pts, vals]),
                   header=f"x y z {tag}", comments="# ", fmt="%.6f")
        print(f"wrote {csv}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
