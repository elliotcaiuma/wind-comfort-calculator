#!/usr/bin/env python3
"""Post-process a finished case into the `forces` sidecar block.

Reads:
  case/postProcessing/forces/<t>/coefficient.dat          (forceCoeffs output —
                                                           v2412 writes no force.dat;
                                                           the dir holding the
                   NEWEST last-row Time is picked, since forceCoeffs appends
                   each run's rows under the time the run STARTED from)
  case/log.simpleFoam                                     (solver residuals)
  case/postProcessing/grid/<latest>/grid_U.csv            (momentum balance;
                                                           written by
                                                           scripts/sample_grid.py
                                                           from foamToVTK output —
                                                           v2412 has no `sample`
                                                           function object)
  case/case_info.json                                     (direction, Aref, ...)

Force coefficients: forceCoeffs in v2412 writes only `coefficient.dat`
(columns Time, Cd, Cd(f), Cd(r), Cl, Cl(f), Cl(r), CmPitch, CmRoll, CmYaw, Cs,
Cs(f), Cs(r)). Cd/Cl/Cs are in the solver's coordinate system, built as
`cartesian(origin, e3=liftDir, e1=dragDir)` (E3_E1, right-hand rule), so the
solver's sideDir = e2 = liftDir × dragDir — the EXACT NEGATION of the
project convention side = drag × lift (PLAN-FORCES-3D.md, D2). The axis check
compares against the solver convention; Cs is sign-flipped so that Fside_N
points along our sideDir. Independence check (design D1): the coefficient.dat
HEADER records the solver's own dragDir/sideDir/liftDir — we verify they match
make_case.py's reference_frame() (a guard against axis mix-ups anywhere in the
chain). Fd/Fl/Fs are then reconstructed as Cd/Cl/Cs · q · Aref.

Momentum balance: at el = 0 only, drag by momentum deficit on the main
outflow face (the pressure anchor): deficit = rho * int (Uinf*ud - ud^2) dA,
ud = U.d (clamped at 0). ratio = deficit / Fd is expected in [0.75, 1.3]
(validation gate T0A.5). Invalid (flagged) for el != 0 because the flow also
leaves through other faces.

Emits forces.json with exactly the sidecar shape from PLAN-FORCES-3D.md, plus
a `grid` block (origin/spacing/dims of the sampled grid) so run_case.sh can
drive the converter without re-deriving it.

Usage:
    python3 scripts/postprocess_forces.py --case DIR [--forces-out DIR/forces.json]
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from make_case import reference_frame  # noqa: E402


def _dat_rows(path: Path, n: int) -> list[list[float]]:
    """Last n data rows of a forceCoeffs .dat file (lines starting # skipped)."""
    rows = []
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        rows.append([float(x) for x in line.split()])
    return rows[-n:]


def pick_coeff_file(case: Path) -> Path:
    """coefficient.dat with the newest last-row Time.

    forceCoeffs appends a run's rows to postProcessing/forces/<time the run
    STARTED from>/coefficient.dat — a restarted case (500 -> 1500) writes its
    tail into the `500/` dir while `0/` still holds the first run's stale
    rows. Reading `0/` (the old hardcode) silently reports the previous
    run's Cd for the new field.
    """
    root = case / "postProcessing" / "forces"
    best_path, best_last = None, -1.0
    for f in sorted(root.glob("*/coefficient.dat")):
        last = _dat_rows(f, 1)
        if last and last[0][0] > best_last:
            best_path, best_last = f, last[0][0]
    if best_path is None:
        sys.exit(f"no {root}/*/coefficient.dat — did simpleFoam finish?")
    return best_path


def parse_residuals(log: Path, window: int) -> tuple[dict, int]:
    """Scrape solver residuals from log.simpleFoam.

    v2412 prints one line per solve:
        `DILUPBiCGStab:  Solving for Ux, Initial residual = 1, Final residual = ...`
    with the iteration number only on the preceding `Time = N` line. (The old
    `residuals` function object is "Unknown function type" in v2412 — the RTWT
    cube case's own log says so — so we parse the solver's native output.)

    Returns ({field: {"start": r0, "final": r_last, "min": rmin}}, max_iter)
    restricted to the last `window` entries per field (fields are vector
    components: Ux/Uy/Uz, p, k, omega).
    """
    if not log.exists():
        return {}, 0
    time_pat = re.compile(r"^\s*Time\s*=\s*(\d+)")
    sol_pat = re.compile(
        r"Solving for\s+(\w+),\s+Initial residual = ([\d.eE+-]+)"
    )
    per: dict[str, list[tuple[int, float]]] = {}
    max_iter = 0
    cur_iter = 0
    for line in log.read_text(errors="replace").splitlines():
        m = time_pat.match(line)
        if m:
            cur_iter = int(m.group(1))
            max_iter = max(max_iter, cur_iter)
            continue
        m = sol_pat.search(line)
        if m:
            field, res = m.group(1), float(m.group(2))
            per.setdefault(field, []).append((cur_iter, res))
    out: dict[str, dict] = {}
    for field, pts in per.items():
        pts = pts[-window:]
        out[field] = {
            "start": pts[0][1],
            "final": pts[-1][1],
            "min": min(r for _, r in pts),
        }
    return out, max_iter


def momentum_balance(
    u_csv: Path, anchor: str, d: tuple, u_inf: float, rho: float
) -> dict:
    """Deficit integral on the anchor face from the sampled grid."""
    pts = np.loadtxt(u_csv, comments="#", ndmin=2)
    x, y, z, ux, uy, uz = pts.T
    lo = np.array([x.min(), y.min(), z.min()])
    hi = np.array([x.max(), y.max(), z.max()])
    # which end of which axis is the anchor face
    face = {"inlet": (0, 0), "outlet": (0, 1), "side1": (1, 0),
            "side2": (1, 1), "top": (2, 1)}
    ax, end = face[anchor]
    # the face row = the unique coordinate closest to the face plane. Picking
    # the actual data row (not the exact domain boundary) works for both
    # vertex grids and OpenFOAM sample-box cell-centre grids.
    vals = np.unique(pts[:, ax])
    plane = vals[-1] if end else vals[0]
    sel = np.isclose(pts[:, ax], plane)
    ud = ux * d[0] + uy * d[1] + uz * d[2]
    ud = np.clip(ud, 0.0, None)[sel]
    # dA from the two in-plane spacings ((hi-lo)/(n-1) = point spacing)
    n_pts = np.array([len(np.unique(x)), len(np.unique(y)), len(np.unique(z))])
    sp = (hi - lo) / (n_pts - 1)
    sp_in_plane = [sp[i] for i in range(3) if i != ax]
    deficit = rho * float(np.sum(ud * (u_inf - ud)) * sp_in_plane[0] * sp_in_plane[1])
    return {"deficit_N": deficit, "n_points": int(sel.sum())}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--case", required=True, type=Path)
    ap.add_argument("--forces-out", type=Path, default=None)
    ap.add_argument("--avg-rows", type=int, default=10,
                    help="coefficient.dat rows to average (writeInterval 50 -> last 500 iters)")
    args = ap.parse_args(argv)

    case = args.case
    info = json.loads((case / "case_info.json").read_text())
    d, lift, side = reference_frame(info["az_deg"], info["el_deg"])
    u_inf = info["speed_mps"]
    rho = info["rho_kgm3"]
    aref = info["Aref_m2"]
    q = 0.5 * rho * u_inf * u_inf

    coeff_path = pick_coeff_file(case)
    all_rows = _dat_rows(coeff_path, 10**9)
    if not all_rows:
        sys.exit(f"no data rows in {coeff_path}")
    crows = all_rows[-args.avg_rows:]
    # stale-data guard: the newest coefficient rows must reach the solved
    # time (writeInterval 50 -> the last write is within 50 of endTime;
    # allow 100). Without this, a wrong file selection fails SILENTLY.
    latest = max(
        (int(p.name) for p in case.iterdir() if p.is_dir() and p.name.isdigit()),
        default=0,
    )
    if latest and all_rows[-1][0] < latest - 100:
        sys.exit(
            f"stale forces: {coeff_path} ends at Time={all_rows[-1][0]:.0f} "
            f"but the case solved to {latest} — forceCoeffs wrote to an "
            f"unexpected time dir; inspect postProcessing/forces/"
        )
    print(f"forces: {coeff_path} ({len(all_rows)} rows, last Time={all_rows[-1][0]:.0f})")

    # Independence check: the coefficient.dat header records the solver's own
    # dragDir/sideDir/liftDir. NOTE: the solver's sideDir follows forceCoeffs'
    # cartesian system (e2 = e3 × e1 = liftDir × dragDir), which is the negation
    # of our documented side = drag × lift — compare against the SOLVER's
    # convention here, then flip Cs below.
    solver_side = (
        lift[1] * d[2] - lift[2] * d[1],
        lift[2] * d[0] - lift[0] * d[2],
        lift[0] * d[1] - lift[1] * d[0],
    )
    header = coeff_path.read_text()
    axis_pat = re.compile(r"#\s+(dragDir|sideDir|liftDir)\s*:\s*\(([^)]*)\)")
    for m in axis_pat.finditer(header):
        name = m.group(1)
        got = tuple(float(x) for x in m.group(2).split())
        ref = {"dragDir": d, "sideDir": solver_side, "liftDir": lift}[name]
        err = math.sqrt(sum((a - b) ** 2 for a, b in zip(got, ref, strict=True)))
        if err > 1e-6:
            sys.exit(f"axis mismatch: solver {name}={got} vs ours {ref} (err {err:.2e})")

    # coefficient.dat columns, mapped by header name (robust to column order):
    #   Time Cd Cd(f) Cd(r) Cl Cl(f) Cl(r) CmPitch CmRoll CmYaw Cs Cs(f) Cs(r)
    col_line = next(
        (ln for ln in header.splitlines() if ln.strip().startswith("# Time")),
        "",
    )
    col_idx = {n: i for i, n in enumerate(col_line.replace("#", "").split())}

    Cd = float(np.mean([r[col_idx["Cd"]] for r in crows]))
    Cl = float(np.mean([r[col_idx["Cl"]] for r in crows]))
    cs_solver = float(np.mean([r[col_idx["Cs"]] for r in crows]))
    Fd = Cd * q * aref
    Fl = Cl * q * aref
    # solver's Cs is along lift×drag = −(our side) → flip to publish Fside_N
    # along the documented sideDir (side = drag × lift)
    Fs = -cs_solver * q * aref
    Ftot = math.sqrt(Fd * Fd + Fl * Fl + Fs * Fs)

    residuals, iters_total = parse_residuals(case / "log.simpleFoam", args.avg_rows * 50)
    iters_averaged = int(crows[-1][0])
    cxs = [r[col_idx["Cd"]] for r in crows]
    cd_drift = (max(cxs) - min(cxs)) / abs(sum(cxs) / len(cxs)) if cxs else None

    # momentum balance (el = 0 only) + grid info from the latest sample
    mb = {"deficit_N": None, "ratio": None, "valid": abs(info["el_deg"]) < 1e-9}
    grid = {"origin": None, "spacing": None, "dims": None}
    # NUMERIC sort — lexicographic would pick '900' over '1000'
    grid_root = case / "postProcessing" / "grid"
    grid_dirs = sorted(
        (p for p in grid_root.glob("*") if p.is_dir() and p.name.isdigit()),
        key=lambda p: int(p.name),
    )
    grid_dir = grid_dirs[-1] if grid_dirs else None
    if grid_dir is not None and (grid_dir / "grid_U.csv").exists():
        u_csv = grid_dir / "grid_U.csv"
        # Grid geometry: derived from the sampled CSV for EVERY elevation (the
        # viewer + converter need it for all cases, el included) — independent
        # of the momentum-balance diagnostic below (el = 0 only).
        pts = np.loadtxt(u_csv, comments="#", ndmin=2)
        mn, mx = pts[:, :3].min(axis=0), pts[:, :3].max(axis=0)
        dims = [int(len(np.unique(pts[:, i]))) for i in range(3)]
        spacing = (mx - mn) / np.array([n - 1 for n in dims])
        grid = {
            "origin": [float(v) for v in mn],
            "spacing": [float(v) for v in spacing],
            "dims": dims,
        }
        if mb["valid"]:
            mb.update(momentum_balance(u_csv, info["pressure_anchor"], d, u_inf, rho))
            if mb["deficit_N"] is not None and Fd:
                mb["ratio"] = mb["deficit_N"] / Fd
    # The single-face momentum-flux deficit is a DIAGNOSTIC, not the drag
    # authority (that is the forceCoeffs surface integral, Cd above). It only
    # cross-checks drag when the wake is fully recovered at the outflow plane;
    # at ~2 body-heights downstream a bluff body still has corner jets, so
    # int(u.d^2) can exceed int(Uinf^2) and the ratio leaves [0.75, 1.3].
    # Flag that explicitly instead of letting `valid: true` (which only means
    # "el=0, applicable") read as a passing validation.
    if mb["ratio"] is not None:
        mb["passed"] = 0.75 <= mb["ratio"] <= 1.3
        if not mb["passed"]:
            mb["note"] = (
                "single-face momentum-flux deficit on the outflow plane; a "
                "passing drag cross-check requires a fully recovered wake. "
                "This outflow plane (~2 body-heights downstream) still carries "
                "corner jets, so the ratio is a diagnostic, not a validation; "
                "the forceCoeffs surface integral (Cd) is the drag authority."
            )
    else:
        print("warning: no postProcessing/grid/<time>/grid_U.csv found — "
              "momentum balance and grid info skipped", file=sys.stderr)

    out = {
        "Fd_N": Fd,
        "Fl_N": Fl,
        "Fside_N": Fs,
        "Ftotal_N": Ftot,
        "F_pressure": None,   # forceCoeffs default writes the combined force only
        "F_viscous": None,
        "Cd": Fd / (q * aref),
        "Cl": Fl / (q * aref),
        "Cs": Fs / (q * aref),
        "q_Pa": q,
        "rho_kgm3": rho,
        "U_inf_mps": u_inf,
        "Aref_m2": aref,
        "lRef_m": info["lRef_m"],
        "CofR": info["CofR"],
        "theta_deg": info["az_deg"],
        "phi_deg": info["el_deg"],
        "dragDir": list(d),
        "liftDir": list(lift),
        "sideDir": list(side),
        "iterations_total": iters_total,
        "iterations_averaged": iters_averaged,
        "convergence": {
            "cd_drift": cd_drift,
            "residuals": residuals,
        },
        "momentum_balance": mb,
    }
    # The converter stores the whole --forces file as the sidecar `forces`
    # block, so forces.json must be the forces object itself. Grid params go
    # to a separate grid.json consumed by run_case.sh.
    dest = args.forces_out or case / "forces.json"
    dest.write_text(json.dumps(out, indent=2) + "\n")
    if grid["origin"] is not None:
        (case / "grid.json").write_text(json.dumps(grid, indent=2) + "\n")
    print(f"wrote {dest}")
    print(
        f"  Fd={Fd:.1f} N  Fl={Fl:.1f} N  Fs={Fs:.1f} N  Ftot={Ftot:.1f} N  "
        f"(avg over iters -> {iters_averaged})"
    )
    print(f"  Cd={out['Cd']:.4f}  Cl={out['Cl']:.4f}  Cs={out['Cs']:.4f}   "
          f"q={q:.1f} Pa  Aref={aref:.0f} m^2")
    if mb["ratio"] is not None:
        print(f"  momentum balance: deficit={mb['deficit_N']:.1f} N  "
              f"ratio={mb['ratio']:.3f} (expect 0.75-1.3)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
