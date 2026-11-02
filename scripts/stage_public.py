"""Stage the building cache + meshes into app/public for the static site.

Copies data/building_cache/*.{npz,json} -> app/public/cache/,
data/building_meshes/*.ply -> app/public/meshes/, and writes
app/public/cache/manifest.json — one entry per sidecar, derived from the
sidecar's app_state (so the key byte-matches the converter) plus its grid
and forces blocks. Re-running is idempotent: staged files are replaced.

Usage:
    python3 scripts/stage_public.py [--cache-dir DIR] [--mesh-dir DIR] [--out DIR]
                                    [--template-dir DIR]
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
APP_STATE_PREFIX = "omni:rtwt:app_state:"


def _wind_component(part: str, prefix: str, default: float = 0.0) -> float:
    """Parse `<prefix><float>` (e.g. 'az=270'); a missing/empty/malformed
    value degrades to `default` instead of raising, so one malformed sidecar
    can't abort staging of every case."""
    try:
        return float(part.removeprefix(prefix).strip())
    except ValueError:
        return default


def entry_from_sidecar(path: Path) -> dict:
    s = json.loads(path.read_text())
    attrs = {
        k[len(APP_STATE_PREFIX):]: v
        for k, v in s["app_state"].items()
        if k.startswith(APP_STATE_PREFIX)
    }
    building, _, facade = attrs.get("buildingConfig", "").partition("_")
    az_s, _, el_s = attrs.get("windDirection", "az=0;el=0").partition(";")
    entry = {
        "key": path.stem,
        "building": building,
        "facade": facade,
        "speed": float(attrs.get("windSpeed", 0)),
        "az": _wind_component(az_s, "az="),
        "el": _wind_component(el_s, "el="),
        "grid": s.get("grid"),
    }
    # Present only for floating cases (a distinct cache-key dimension).
    if "floatHeight" in attrs:
        entry["floatHeight"] = float(attrs["floatHeight"])
    if "forces" in s:
        entry["forces"] = s["forces"]
    if "mesh_quality" in s:
        entry["mesh_quality"] = s["mesh_quality"]
    return entry


# ---------------------------------------------------------------------------
# Solver block: derive what the pre-baked cases were actually solved with from
# data/case_template/ (the single template every bake is generated from). It is
# computed once and stamped per-entry into the manifest, so the block can later
# be overridden per case. Best-effort: a missing template or unparseable model
# degrades to no block rather than asserting a setting we didn't read.
# ---------------------------------------------------------------------------


def _strip_comments(text: str) -> str:
    # OpenFOAM line comments start with //; none of the values we parse
    # contain //, so a per-line cut is safe for these controlled files.
    return "\n".join(line.split("//", 1)[0] for line in text.splitlines())


def _foam_value(text: str, key: str) -> str | None:
    """First `<key>  <value> ;` in an OpenFOAM dict (whitespace-tolerant)."""
    m = re.search(rf"^\s*{re.escape(key)}\s+([^\s;/][^;\n]*?)\s*;\s*$", text, re.M)
    return m.group(1).strip() if m else None


def _body_from_brace(text: str, brace_idx: int) -> str | None:
    """Text inside the braces opened at `brace_idx`, by counting, or None."""
    depth, i = 1, brace_idx + 1
    while i < len(text) and depth:
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
        i += 1
    return text[brace_idx + 1 : i - 1] if depth == 0 else None


def _balanced_block(text: str, opener: str, start: int = 0) -> str | None:
    """Body of `opener { ... }` (searching from `start`), or None."""
    m = re.search(re.escape(opener) + r"\s*\{", text, start)
    return _body_from_brace(text, m.end() - 1) if m else None


def _solver_groups(fv_solution: str) -> list[dict]:
    """The solvers{} sub-dicts (equation name -> solver/tolerance/relTol).
    The `*Final` corrector groups run at relTol 0 by design and are not the
    run tolerances, so they are excluded from the readout."""
    body = _balanced_block(_strip_comments(fv_solution), "solvers")
    groups = []
    if not body:
        return groups
    for gm in re.finditer(r'(?:"([^"]+)"|([A-Za-z0-9_]+))\s*\{', body):
        name = gm.group(1) or gm.group(2)
        # quoted names are OpenFOAM regex forms — strip the wrapper parens so
        # the manifest carries the plain equation set (U|k|omega|nut)
        if name.startswith("(") and name.endswith(")"):
            name = name[1:-1]
        if name.endswith("Final"):
            continue
        gbody = _body_from_brace(body, body.index("{", gm.start())) or ""
        g = {"equations": name}
        for k in ("solver", "tolerance", "relTol"):
            v = _foam_value(gbody, k)
            if v is not None:
                g[k] = float(v) if k != "solver" else v
        groups.append(g)
    return groups


def solver_info(template_dir: Path) -> dict | None:
    """Solver/model/tolerance block for the manifest, from the case template.
    Returns None when the template (or the application/model line) can't be
    read — the viewer omits the Solver section rather than show blanks."""
    sys_dir = template_dir / "system"
    const_dir = template_dir / "constant"
    ctrl = sys_dir / "controlDict"
    fv = sys_dir / "fvSolution"
    turb = const_dir / "turbulenceProperties"
    if not (ctrl.is_file() and fv.is_file() and turb.is_file()):
        return None
    application = _foam_value(_strip_comments(ctrl.read_text()), "application")
    turb_text = _strip_comments(turb.read_text())
    model = _foam_value(_balanced_block(turb_text, "RAS") or "", "RASModel")
    if not application or not model:
        return None
    info = {"application": application, "model": model}
    turbulence = _foam_value(turb_text, "simulationType")
    if turbulence is not None:
        info["turbulence"] = turbulence
    info["solvers"] = _solver_groups(fv.read_text())
    return info


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Stage cache + meshes into app/public (+ manifest.json)"
    )
    ap.add_argument("--cache-dir", default=str(REPO / "data/building_cache"))
    ap.add_argument("--mesh-dir", default=str(REPO / "data/building_meshes"))
    ap.add_argument("--out", default=str(REPO / "app/public"))
    ap.add_argument(
        "--template-dir",
        default=str(REPO / "data/case_template"),
        help="case template the bakes were generated from (solver block source)",
    )
    args = ap.parse_args(argv)

    cache_src, mesh_src, out = (
        Path(args.cache_dir),
        Path(args.mesh_dir),
        Path(args.out),
    )
    cache_dst, mesh_dst = out / "cache", out / "meshes"
    cache_dst.mkdir(parents=True, exist_ok=True)
    mesh_dst.mkdir(parents=True, exist_ok=True)

    # fresh stage: drop previously staged artifacts so deleted cases vanish
    for f in list(cache_dst.glob("*.npz")) + list(cache_dst.glob("*.json")):
        f.unlink()
    for f in list(mesh_dst.glob("*.ply")):
        f.unlink()

    # Solver block (per entry — see solver_info): derived once from the
    # template the bakes were generated from; None when it can't be read.
    solver = solver_info(Path(args.template_dir))

    cases = []
    for jf in sorted(cache_src.glob("*.json")):
        if jf.name == "manifest.json":
            continue
        if not (cache_src / f"{jf.stem}.npz").exists():
            print(f"skip {jf.name}: no matching .npz", file=sys.stderr)
            continue
        shutil.copy2(jf, cache_dst / jf.name)
        entry = entry_from_sidecar(jf)
        if solver is not None:
            entry["solver"] = solver
        cases.append(entry)
    for nf in sorted(cache_src.glob("*.npz")):
        if (cache_src / f"{nf.stem}.json").exists():
            shutil.copy2(nf, cache_dst / nf.name)
    for mf in sorted(mesh_src.glob("*.ply")):
        shutil.copy2(mf, mesh_dst / mf.name)

    # ground (floatHeight 0/absent) sorts before its float counterpart
    cases.sort(
        key=lambda c: (
            c["building"], c["facade"], c["speed"], c["az"], c["el"],
            c.get("floatHeight", 0.0),
        )
    )
    (cache_dst / "manifest.json").write_text(
        json.dumps({"cases": cases}, indent=2) + "\n"
    )
    print(
        f"staged {len(cases)} cases, "
        f"{len(list(cache_dst.glob('*.npz')))} npz, "
        f"{len(list(mesh_dst.glob('*.ply')))} meshes -> {out}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
