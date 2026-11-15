#!/usr/bin/env bash
# Run a make_case.py case end-to-end and convert it to the RTWT cache format.
#
# Usage:
#   scripts/run_case.sh CASE_DIR [--cache-dir DIR] [--skip-mesh]
#                       [--mesh-from DIR] [--no-convert]
#                       [--mesh-key KEY] [--mesh-only]
#
# Steps:
#   1. blockMesh                 (only if constant/polyMesh is missing)
#   2. snappyHexMesh             (skipped with --skip-mesh; --mesh-from copies
#                                 a previously snapped mesh — valid for the
#                                 same building, any direction/speed)
#   3. checkMesh                 (cell-count guard; full output -> checkmesh.log,
#                                 then check_mesh.py -> mesh_quality.json)
#   4. make_case.py --finalise   (real wall patch names from polyMesh/boundary)
#   5. decomposePar
#   6. mpirun -np <procs> simpleFoam -parallel > log.simpleFoam 2>&1
#   7. reconstructPar -latestTime
#   8. foamToVTK + sample_grid.py -> postProcessing/grid/<t>/{grid_U,grid_p[,grid_k,grid_omega]}.csv
#   9. postprocess_forces.py     -> forces.json + grid.json
#  10. convert_building_cfd.py   -> <key>.npz + <key>.json (+ <key>_cp.ply later)
#
# All OpenFOAM calls go through scripts/foam_env.sh (sources v2412 bashrc).

set -euo pipefail

CASE="${1:?usage: run_case.sh CASE_DIR [--cache-dir DIR] [--skip-mesh] [--mesh-from DIR] [--no-convert]}"
shift
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FOAM_ENV="$REPO/scripts/foam_env.sh"
PY="$REPO/.venv/bin/python"
# Prefer the repo venv, but only if it can actually import numpy. The host's
# .venv leaks into the container through the bind mount and may be a Windows
# Python 3.14 venv (no numpy); the container's own python3 has it via apt.
{ [ -x "$PY" ] && "$PY" -c "import numpy" 2>/dev/null; } || PY="$(command -v python3)"
MAX_CELLS=2500000

CACHE_DIR=""
SKIP_MESH=0
MESH_FROM=""
NO_CONVERT=0
MESH_KEY=""
MESH_ONLY=0
while [ $# -gt 0 ]; do
    case "$1" in
        --cache-dir)  CACHE_DIR="$2"; shift 2 ;;
        --skip-mesh)  SKIP_MESH=1; shift ;;
        --mesh-from)  MESH_FROM="$2"; shift 2 ;;
        --no-convert) NO_CONVERT=1; shift ;;
        --mesh-key)   MESH_KEY="$2"; shift 2 ;;
        --mesh-only)  MESH_ONLY=1; shift ;;
        *) echo "unknown arg: $1" >&2; exit 2 ;;
    esac
done
[ -n "$CACHE_DIR" ] || CACHE_DIR="$REPO/data/building_cache"

cd "$CASE" || { echo "case dir not found: $CASE" >&2; exit 2; }
CASE="$(pwd)"  # absolute, so --case / --case-dir / --checkmesh-log resolve correctly
[ -f case_info.json ] || {
    echo "not a make_case.py case (no case_info.json): $CASE" >&2; exit 2; }

step() { echo; echo "=== $* ==="; }

# 1. background mesh ---------------------------------------------------------
if [ ! -d constant/polyMesh ]; then
    step "blockMesh"
    bash "$FOAM_ENV" blockMesh
fi

# 2. snappyHexMesh -----------------------------------------------------------
if [ -n "$MESH_FROM" ]; then
    step "copy polyMesh from $MESH_FROM (latest time dir)"
    # The source case's SNAPPED mesh lives in its newest time dir
    # (snappyHexMesh never overwrites constant/polyMesh, which keeps the
    # base blockMesh). Copy it INTO this case's constant/polyMesh so the
    # solve starts cleanly from time 0.
    SRC_PM="$MESH_FROM/constant/polyMesh"
    # no numeric time dirs in the source is a valid state (mesh already
    # promoted) — do NOT let the failed ls kill the script (pipefail)
    LATEST_SRC="$(ls -d "$MESH_FROM"/[0-9]* 2>/dev/null | sort -n | tail -1 || true)"
    if [ -n "$LATEST_SRC" ] && [ -d "$LATEST_SRC/polyMesh" ]; then
        SRC_PM="$LATEST_SRC/polyMesh"
    fi
    rm -rf constant/polyMesh
    cp -r "$SRC_PM" constant/polyMesh
elif [ "$SKIP_MESH" = 1 ]; then
    step "snappyHexMesh (skipped — using existing mesh)"
else
    step "snappyHexMesh"
    bash "$FOAM_ENV" snappyHexMesh
fi

# 2b. promote snapped mesh -> constant/polyMesh ------------------------------
# snappyHexMesh writes the refined mesh into NEW time dirs (castellated in
# 1/, snapped in 2/) and leaves the base blockMesh in constant/polyMesh.
# The solver + decomposePar want the mesh in constant/ and fields in 0/ —
# with the mesh only in time dirs, parallel solve dies with
# "cannot find file processorN/2/p" (no field at that time). Promote the
# newest MESH-ONLY time dir into constant/polyMesh and delete the mesh-only
# time dirs. Solved time dirs (which contain fields) are left untouched, so
# this is safe on restarts too.
for t in $(ls -d [0-9]* 2>/dev/null | sort -n); do
    [ "$(ls -A "$t")" = "polyMesh" ] && NEWEST_MESH_DIR="$t"
done
if [ -n "${NEWEST_MESH_DIR:-}" ]; then
    step "promote snapped mesh ($NEWEST_MESH_DIR) -> constant/polyMesh"
    rm -rf constant/polyMesh
    mv "$NEWEST_MESH_DIR/polyMesh" constant/polyMesh
    # delete ALL mesh-only time dirs — including the one just promoted,
    # which is now EMPTY. An empty numeric dir is still listed by OpenFOAM's
    # findTimes, so leaving it would make the solver start at that time.
    for t in $(ls -d [0-9]* 2>/dev/null | sort -n); do
        case "$(ls -A "$t" 2>/dev/null)" in
            "" | polyMesh) rm -rf "$t" ;;
        esac
    done
fi
# leftover EMPTY numeric time dirs (e.g. from a promotion done by an older
# run_case.sh) are listed by OpenFOAM's findTimes and can make the solver
# start there — sweep them on every run
for t in $(ls -d [0-9]* 2>/dev/null | sort -n); do
    [ "$t" = "0" ] && continue
    [ -z "$(ls -A "$t" 2>/dev/null)" ] && rm -rf "$t"
done

# 2c. polyhedral conversion (8B) ----------------------------------------------
# When the case's mesh_method is "polyhedral", convert the freshly-snapped hex
# mesh to polyhedra in place (polyDualMesh -overwrite rewrites constant/polyMesh
# as the dual of the hex mesh — a different cell topology at a similar cell
# count). This runs BEFORE the cell-count guard below, so the guard + quality
# check measure the FINAL polyhedral mesh the solver actually runs on. Gated on
# a FRESH snap: on --mesh-from reuse (or --skip-mesh) constant/polyMesh is
# ALREADY the polyhedral dual (it was cached after the previous conversion), so
# running polyDualMesh again would compute the dual-of-dual — a different mesh.
MESH_METHOD="$("$PY" -c "import json; print(json.load(open('case_info.json')).get('mesh_method','snappy'))")"
if [ "$MESH_METHOD" = "polyhedral" ] && [ -z "$MESH_FROM" ] && [ "$SKIP_MESH" != 1 ]; then
    step "polyDualMesh (polyhedral)"
    bash "$FOAM_ENV" polyDualMesh -overwrite
fi

# 3. cell-count guard + mesh quality -----------------------------------------
step "mesh guard (max $MAX_CELLS cells) + quality"
# checkMesh prints mesh stats per time dir; the LAST `cells:` line is the
# newest (snapped) mesh — the one the solver actually runs on. (Summing the
# "cells of each type" section instead also picked up points/faces lines and
# repeated sections: 8.49M phantom on a 647k mesh.) Run checkMesh ONCE and keep
# the full output in checkmesh.log, then reuse it for the mesh-quality block
# (check_mesh.py) instead of running checkMesh a second time.
bash "$FOAM_ENV" checkMesh > checkmesh.log 2>&1
CELLS="$(grep -E '^[[:space:]]+cells:' checkmesh.log | tail -1 | awk '{print $2}')"
[ -n "$CELLS" ] || { echo "ABORT: could not parse cell count from checkMesh" >&2; exit 3; }
echo "cells: $CELLS"
[ "$CELLS" -le "$MAX_CELLS" ] || {
    echo "ABORT: mesh has $CELLS cells (> $MAX_CELLS)" >&2; exit 3; }
step "check_mesh.py (quality stats -> mesh_quality.json)"
"$PY" "$REPO/scripts/check_mesh.py" --case "$CASE" --checkmesh-log "$CASE/checkmesh.log"

# 4. finalise wall patches ---------------------------------------------------
step "make_case.py --finalise"
"$PY" "$REPO/scripts/make_case.py" --case-dir "$CASE" --finalise

# 4b. building-surface extraction (Phase 7 S2) — runs in BOTH modes (with a
# --mesh-key) so a full solve also produces the surface for a later Build/
# Preview. `--mesh-only` stops here, before decomposePar: the mesh is final,
# nothing else runs.
if [ -n "$MESH_KEY" ]; then
    step "postprocess_mesh.py (building surface + stats)"
    "$PY" "$REPO/scripts/postprocess_mesh.py" --case "$CASE" --key "$MESH_KEY" --out-dir "$CASE"
fi
if [ "$MESH_ONLY" = 1 ]; then
    step "mesh built"
    echo
    echo "done: mesh key $MESH_KEY"
    exit 0
fi

# 5-7. solve -----------------------------------------------------------------
PROCS="$("$PY" -c "import json; print(json.load(open('case_info.json'))['procs'])")"
step "decomposePar ($PROCS subdomains)"
# drop stale processor dirs from a previous failed/partial run
rm -rf processor[0-9]*
bash "$FOAM_ENV" decomposePar
step "mpirun -np $PROCS simpleFoam -parallel"
bash "$FOAM_ENV" mpirun -np "$PROCS" simpleFoam -parallel > log.simpleFoam 2>&1
step "reconstructPar -latestTime"
bash "$FOAM_ENV" reconstructPar -latestTime

if [ "$NO_CONVERT" = 1 ]; then
    echo
    echo "done (conversion skipped with --no-convert)"
    exit 0
fi

# 8. grid sampling + forces --------------------------------------------------
# v2412 has no `sample` function object: sample_grid.py reads the solved case
# DIRECTLY (native points/faces/owner/neighbour + U/p, ascii or binary) and
# resamples onto the viewer grid (96x96x64 over the case domain) in Python.
# foamToVTK stays only as the input for ParaView fact-checks
# (QT_QPA_PLATFORM=xcb paraview, open constant/foamToVTK/<t>/).
TS="$(ls -d [0-9]* 2>/dev/null | sort -n | tail -1)"
[ -n "$TS" ] || { echo "ABORT: no solved time dir found" >&2; exit 3; }
step "foamToVTK -latestTime (ParaView fact-check only)"
bash "$FOAM_ENV" foamToVTK -latestTime
step "sample_grid.py (time $TS)"
# No solid-bbox zero-fill: voxels with no CFD cell are zeroed by sample_grid
# itself, and a cell-bearing voxel inside the bbox is hole flow — real data.
"$PY" "$REPO/scripts/sample_grid.py" --case "$CASE" --time "$TS"
step "postprocess_forces.py"
"$PY" "$REPO/scripts/postprocess_forces.py" --case "$CASE"

# 9. convert -----------------------------------------------------------------
step "convert to cache ($CACHE_DIR)"
# The building-config string keys the cache: registry "building_facade", or
# "uploaded_<object-id>" for Phase 3B uploaded geometry (object_id is the only
# identity there). Computed once and shared by the cache-key heredoc below and
# the --building-config arg, so the two can't drift.
CFG="$("$PY" -c "import json; i = json.load(open('case_info.json')); print(('uploaded_' + i['object_id']) if i.get('object_id') else (i['building'] + '_' + i['facade']))")"
# one snippet emits: KEY  AZ_FMT  EL_FMT  SPEED_FMT  FLOAT_H  OX OY OZ  SX SY SZ  NX NY NZ
read -r KEY AZF ELF SPF FH OX OY OZ SX SY SZ NX NY NZ < <("$PY" - "$REPO" "$CFG" <<'EOF'
import json
import sys

sys.path.insert(0, sys.argv[1] + "/scripts")
import convert_building_cfd as c

info = json.load(open("case_info.json"))
grid = json.load(open("grid.json"))
speed_s = c._fmt_num(info["speed_mps"])
az_s = c._fmt_num(info["az_deg"])
el_s = c._fmt_num(info["el_deg"])
fh = float(info.get("float_height", 0.0))
# key from the shared helper (same one prebake.py / convert_building_cfd use)
# so the recipe can't drift between the three call sites.
key = c.cache_key(c.app_state_for(
    speed=info["speed_mps"], wind_direction=f"az={az_s};el={el_s}",
    building_config=sys.argv[2], float_height=fh))
print(key, az_s, el_s, speed_s, c._fmt_num(fh), *grid["origin"], *grid["spacing"], *grid["dims"])
EOF
)

CONV_ARGS=(
    --input-format openfoam
    --u-csv "postProcessing/grid/$TS/grid_U.csv"
    --p-csv "postProcessing/grid/$TS/grid_p.csv"
    --origin "$OX" "$OY" "$OZ"
    --spacing "$SX" "$SY" "$SZ"
    --extent "$NX" "$NY" "$NZ"
    --wind-direction "az=${AZF};el=${ELF}"
    --wind-speed "$SPF"
    --building-config "$CFG"
    --forces "$CASE/forces.json"
    --mesh-quality "$CASE/mesh_quality.json"
    --output-dir "$CACHE_DIR"
)
# k-ω SST turbulence scalars: carried in the .npz (non-keying — NOT in the cache
# key) when the solver produced them. sample_grid.py writes grid_k.csv /
# grid_omega.csv alongside grid_U/grid_p; absent on a non-k-ω / laminar case.
K_CSV="postProcessing/grid/$TS/grid_k.csv"
if [ -f "$K_CSV" ]; then
    CONV_ARGS+=(--k-csv "$K_CSV")
fi
OMEGA_CSV="postProcessing/grid/$TS/grid_omega.csv"
if [ -f "$OMEGA_CSV" ]; then
    CONV_ARGS+=(--omega-csv "$OMEGA_CSV")
fi
# floating building: distinct cache key via the floatHeight app_state attr
if [ "$FH" != "0" ]; then
    CONV_ARGS+=(--float-height "$FH")
fi
# Cp-colored surface PLY is deferred: the robust path is the same foamToVTK
# output resampled at the PLY's vertex positions (see sample_grid.py's
# docstring). When implemented, write postProcessing/grid/$TS/bldg_surf_p.csv
# and append the three --surface-* args below.
SURF_CSV="postProcessing/grid/$TS/bldg_surf_p.csv"
if [ -f "$SURF_CSV" ]; then
    CONV_ARGS+=(
        --surface-ply "$REPO/data/building_meshes/$CFG.ply"
        --cp-ply "$CACHE_DIR/${KEY}_cp.ply"
        --surface-p-csv "$SURF_CSV"
    )
fi
"$PY" "$REPO/scripts/convert_building_cfd.py" "${CONV_ARGS[@]}"

echo
echo "done: cache key $KEY in $CACHE_DIR"
