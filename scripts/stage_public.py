"""Stage the building cache + meshes into app/public for the static site.

Copies data/building_cache/*.{npz,json} -> app/public/cache/,
data/building_meshes/*.ply -> app/public/meshes/, and writes
app/public/cache/manifest.json — one entry per sidecar, derived from the
sidecar's app_state (so the key byte-matches the converter) plus its grid
and forces blocks. Re-running is idempotent: staged files are replaced.

Usage:
    python3 scripts/stage_public.py [--cache-dir DIR] [--mesh-dir DIR] [--out DIR]
"""
from __future__ import annotations

import argparse
import json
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


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Stage cache + meshes into app/public (+ manifest.json)"
    )
    ap.add_argument("--cache-dir", default=str(REPO / "data/building_cache"))
    ap.add_argument("--mesh-dir", default=str(REPO / "data/building_meshes"))
    ap.add_argument("--out", default=str(REPO / "app/public"))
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

    cases = []
    for jf in sorted(cache_src.glob("*.json")):
        if jf.name == "manifest.json":
            continue
        if not (cache_src / f"{jf.stem}.npz").exists():
            print(f"skip {jf.name}: no matching .npz", file=sys.stderr)
            continue
        shutil.copy2(jf, cache_dst / jf.name)
        cases.append(entry_from_sidecar(jf))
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
