"""Tests for scripts/postprocess_forces.py (dat parsing, balance, sidecar)."""
from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import postprocess_forces as pp  # noqa: E402

# ------------------------------------------------------------------ dat rows

def test_dat_rows_last_n(tmp_path):
    p = tmp_path / "force.dat"
    lines = ["# Force Coefficient Data", "#  Time  Fx  Fy  Fz  Mx  My  Mz"]
    for i in range(1, 21):  # 20 data rows
        lines.append(f"{i * 50} 1.0 2.0 3.0 0 0 0")
    p.write_text("\n".join(lines))
    rows = pp._dat_rows(p, 10)
    assert len(rows) == 10
    assert rows[0][0] == 550.0  # last 10 of 20 -> times 550..1000
    assert rows[-1][0] == 1000.0


def test_parse_residuals(tmp_path):
    log = tmp_path / "log.simpleFoam"
    lines = []
    for it in range(100, 501, 10):
        lines.append(f"Time = {it}")
        lines.append(
            f"DILUPBiCGStab:  Solving for Ux, Initial residual = {1e-5 * it:.3e}, "
            "Final residual = 1e-06, No Iterations 1"
        )
        lines.append(
            f"GAMG:  Solving for p, Initial residual = {1e-6 * it:.3e}, "
            "Final residual = 2e-07, No Iterations 2"
        )
    log.write_text("\n".join(lines))
    res, max_iter = pp.parse_residuals(log, 500)
    assert max_iter == 500
    assert set(res) == {"Ux", "p"}
    assert res["Ux"]["final"] == 5e-03
    assert res["Ux"]["start"] == 1e-03
    assert res["p"]["min"] == 1e-04
    # missing log -> empty, no crash
    assert pp.parse_residuals(tmp_path / "nope", 500) == ({}, 0)


# ------------------------------------------------------------- main (synthetic)

def _synthetic_case(case: Path) -> None:
    """A finished az=270 el=0 tower case with uniform flow and F = (0,-1200,30) N."""
    (case / "postProcessing" / "forces" / "0").mkdir(parents=True)
    # q = 0.5 * 1.225 * 10^2 = 61.25 Pa; Aref = 1500 m^2
    cd = 1200.0 / (61.25 * 1500.0)
    cl = 30.0 / (61.25 * 1500.0)
    # solver-side Cs (along lift×drag = +x here); we publish Fside_N =
    # -Cs*q*Aref along our side = drag×lift = (-1, 0, 0) -> -200 N
    cs_s = 200.0 / (61.25 * 1500.0)
    # v2412 forceCoeffs writes ONLY coefficient.dat (no force.dat), columns:
    #   Time Cd Cd(f) Cd(r) Cl Cl(f) Cl(r) CmPitch CmRoll CmYaw Cs Cs(f) Cs(r)
    cols = ("Time Cd Cd(f) Cd(r) Cl Cl(f) Cl(r) "
            "CmPitch CmRoll CmYaw Cs Cs(f) Cs(r)")
    # HEADER uses the SOLVER's frame: cartesian(origin, e3=liftDir,
    # e1=dragDir) => e2 = e3 × e1 = lift × drag = (+1, 0, 0) at az=270 —
    # the negation of our documented sideDir (-1, 0, 0).
    c_lines = [
        "# Force and moment coefficients",
        "# dragDir     : (0.000000e+00 -1.000000e+00 0.000000e+00)",
        "# sideDir     : (1.000000e+00 0.000000e+00 0.000000e+00)",
        "# liftDir     : (0.000000e+00 0.000000e+00 1.000000e+00)",
        "# " + cols,
    ]
    for i in range(1, 11):
        t = i * 50
        # Cd(f)=Cd, Cd(r)=0, Cl(f)=Cl, Cl(r)=0, Cs(f)=Cs, moments = 0
        c_lines.append(
            f"{t} {cd:.10e} {cd:.10e} 0.0 {cl:.10e} {cl:.10e} 0.0 "
            f"0.0 0.0 0.0 {cs_s:.10e} {cs_s:.10e} 0.0"
        )
    (case / "postProcessing" / "forces" / "0" / "coefficient.dat").write_text(
        "\n".join(c_lines)
    )
    # v2412 solver log: "Time = N" then "Solving for ... Initial residual = ..."
    log_lines = []
    for t in range(100, 501, 50):
        log_lines.append(f"Time = {t}")
        log_lines.append(
            "DILUPBiCGStab:  Solving for Ux, Initial residual = 1e-05, "
            "Final residual = 1e-06, No Iterations 1"
        )
    (case / "log.simpleFoam").write_text("\n".join(log_lines))
    # 8^3 grid over the domain, uniform (0, -10, 0) flow
    fs = case / "postProcessing" / "grid" / "500"
    fs.mkdir(parents=True)
    xs = [-60.0 + i * 180.0 / 7.0 for i in range(8)]
    ys = [-60.0 + i * 120.0 / 7.0 for i in range(8)]
    zs = [0.0 + i * 100.0 / 7.0 for i in range(8)]
    with open(fs / "grid_U.csv", "w") as f:
        for z in zs:
            for y in ys:
                for x in xs:  # x-fastest
                    f.write(f"{x} {y} {z} 0.0 -10.0 0.0\n")
    (case / "case_info.json").write_text(json.dumps({
        "az_deg": 270.0, "el_deg": 0.0, "speed_mps": 10.0, "rho_kgm3": 1.225,
        "Aref_m2": 1500.0, "lRef_m": 50.0, "CofR": [0.0, 0.0, 25.0],
        "pressure_anchor": "side1",
    }))


def test_postprocess_main_synthetic(tmp_path):
    case = tmp_path / "case"
    _synthetic_case(case)
    pp.main(["--case", str(case)])

    out = json.loads((case / "forces.json").read_text())
    assert abs(out["Fd_N"] - 1200.0) < 1e-6      # Cd*q*Aref (drag toward -y)
    assert abs(out["Fl_N"] - 30.0) < 1e-6        # Cl*q*Aref (lift +z)
    # solver Cs is along +x (lift×drag); published Fside_N is along our
    # sideDir (-1,0,0): -Cs*q*Aref = -200 N
    assert abs(out["Fside_N"] - (-200.0)) < 1e-6
    assert abs(out["Ftotal_N"] - (1200.0**2 + 30.0**2 + 200.0**2) ** 0.5) < 1e-6
    assert abs(out["Cd"] - 1200.0 / (61.25 * 1500.0)) < 1e-12
    # published sideDir keeps the documented convention (drag × lift)
    assert out["sideDir"] == [-1.0, 0.0, 0.0]
    assert abs(out["Cs"] - (-200.0 / (61.25 * 1500.0))) < 1e-12
    assert out["q_Pa"] == 61.25
    assert out["iterations_averaged"] == 500
    assert out["iterations_total"] == 500
    assert out["convergence"]["residuals"]["Ux"]["final"] == 1e-05
    # uniform flow -> zero momentum deficit
    mb = out["momentum_balance"]
    assert mb["valid"] is True
    assert mb["deficit_N"] == 0.0
    assert mb["ratio"] == 0.0
    assert mb["n_points"] == 64  # 8 x 8 points on the side1 face

    grid = json.loads((case / "grid.json").read_text())
    assert grid["dims"] == [8, 8, 8]
    assert abs(grid["spacing"][0] - 180.0 / 7.0) < 1e-12
    assert grid["origin"] == [-60.0, -60.0, 0.0]


def test_axis_check_rejects_project_convention_sideDir(tmp_path):
    """The header's sideDir is the SOLVER's (lift×drag). A header written in
    our convention (drag×lift) is an axis mix-up and must abort."""
    case = tmp_path / "case"
    _synthetic_case(case)
    p = case / "postProcessing" / "forces" / "0" / "coefficient.dat"
    p.write_text(p.read_text().replace(
        "# sideDir     : (1.000000e+00 0.000000e+00 0.000000e+00)",
        "# sideDir     : (-1.000000e+00 0.000000e+00 0.000000e+00)",
    ))
    with pytest.raises(SystemExit, match="axis mismatch"):
        pp.main(["--case", str(case)])


def test_grid_dir_numeric_sort(tmp_path):
    """'1000' must beat '900' — lexicographic sort would pick the other way."""
    case = tmp_path / "case"
    _synthetic_case(case)
    fs = case / "postProcessing" / "grid"
    shutil.move(str(fs / "500"), str(fs / "1000"))  # the 8^3 grid
    d900 = fs / "900"
    d900.mkdir(parents=True)
    # tiny 2^3 grid — recognizable if wrongly selected
    with open(d900 / "grid_U.csv", "w") as f:
        for z in (0.0, 100.0):
            for y in (-60.0, 60.0):
                for x in (-60.0, 120.0):
                    f.write(f"{x} {y} {z} 0.0 -10.0 0.0\n")
    pp.main(["--case", str(case)])
    grid = json.loads((case / "grid.json").read_text())
    assert grid["dims"] == [8, 8, 8]  # from '1000', not '900'


def test_momentum_balance_with_wake(tmp_path):
    """Freestream 10 m/s toward -y, half the side1 face slowed to 5 m/s.

    deficit = rho * n_wake * ud*(U-ud) * dA
            = 1.225 * 16 * 5*5 * (180/7)*(100/7)
    """
    case = tmp_path / "case"
    (case / "postProcessing" / "grid" / "500").mkdir(parents=True)
    xs = [-60.0 + i * 180.0 / 7.0 for i in range(8)]
    ys = [-60.0 + i * 120.0 / 7.0 for i in range(8)]
    zs = [0.0 + i * 100.0 / 7.0 for i in range(8)]
    with open(case / "postProcessing" / "grid" / "500" / "grid_U.csv", "w") as f:
        for z in zs:
            for y in ys:
                for x in xs:
                    wake = xs[2] <= x < xs[6] and zs[2] <= z < zs[6]
                    uy = -5.0 if wake else -10.0
                    f.write(f"{x} {y} {z} 0.0 {uy} 0.0\n")
    res = pp.momentum_balance(
        case / "postProcessing" / "grid" / "500" / "grid_U.csv",
        "side1", (0.0, -1.0, 0.0), 10.0, 1.225,
    )
    expected = 1.225 * 16 * 5.0 * 5.0 * (180.0 / 7.0) * (100.0 / 7.0)
    assert abs(res["deficit_N"] - expected) / expected < 1e-9
    assert res["n_points"] == 64
