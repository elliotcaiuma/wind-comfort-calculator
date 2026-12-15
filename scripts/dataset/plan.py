#!/usr/bin/env python3
"""Deterministic WCC-Aero v1 dataset plan: shapes + wind conditions + solver
settings.

  python3 scripts/dataset/plan.py --out data/dataset/wcc-aero-v1/plan.json \\
      [--seed 0] [--n-shapes 24] [--speeds 5 10 20] [--no-existing]

Writes `plan.json` (full manifest: settings, unique shapes with their fixed
domain offsets + mesh zones, and the (shape, azimuth, speed) sample list) and
`samples.jsonl` (one line per sample) next to it.

Determinism: procedural shape params are a Cranley-Patterson-shifted Halton
sequence over each family's PARAM_RANGES (pure stdlib — no scipy in the
container); families are assigned round-robin so the shape count per family is
balanced. One mesh serves every (azimuth, speed) of a shape, so each shape's
domain is the UNION world AABB over its own azimuth set
(`canonical.domain_offsets_union_for_bbox`). Existing buildings come from
`data/buildings.json` + `data/building_meshes/*.ply` unchanged.

The content-hash `sample_id` (`wcc-aero-v1-<hash16>`) is assigned at EXPORT
time (export_sample), because it hashes the solved STL's geometry_hash, which
only exists after make_case transforms the geometry. Plan rows identify a
sample by `(shape_id, azimuth_deg, wind_speed_mps)`.
"""
from __future__ import annotations

import argparse
import json
import random
import sys
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent.parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

from dataset import canonical as C  # noqa: E402
from dataset import shapes as S  # noqa: E402

REPO = Path(__file__).resolve().parents[2]

FAMILIES = S.SHAPE_FAMILIES
DEFAULT_AZIMUTHS = tuple(float(a) for a in range(0, 360, 45))
# Cylinder has 180-degree rotational symmetry → 0/45/90/135 cover 0..315.
SYMMETRIC_AZIMUTHS = {"cylinder": (0.0, 45.0, 90.0, 135.0)}
DEFAULT_SPEEDS = (5.0, 10.0, 20.0)

BASE_CELL_H_FRACTION = 1.0 / 8.0   # dataset base cell = H/8
WAKE_LEVEL = 1                     # wake cell = H/16
SURFACE_LEVEL = 2                  # surface cell = H/32
DEFAULT_ITERS = 1000

_PRIMES = (2, 3, 5, 7, 11, 13, 17, 19)


# ------------------------------------------------------------ Halton

def halton(index: int, base: int) -> float:
    """Radical-inverse Halton value for a 1-based index."""
    if index < 1:
        raise ValueError("halton index must be >= 1")
    f, r = 1.0, 0.0
    while index > 0:
        f /= base
        r += f * (index % base)
        index //= base
    return r


def _sample_params(family: str, seq: int, offsets: dict[str, float]) -> dict:
    """Halton sample of one family's params at 1-based sequence `seq`."""
    spec = S.PARAM_RANGES[family]
    names = sorted(spec)
    out: dict = {}
    for dim, name in enumerate(names):
        lo, hi = spec[name]
        u = (halton(seq, _PRIMES[dim]) + offsets[name]) % 1.0
        if name in S.INT_PARAMS:
            n = int(hi - lo) + 1
            out[name] = int(min(int(lo) + int(u * n), int(hi)))
        else:
            out[name] = round(float(lo + (hi - lo) * u), 6)
    return out


def _family_offsets(seed: int) -> dict[str, dict[str, float]]:
    """Cranley-Patterson shift per (family, param), deterministic for `seed`."""
    rng = random.Random(int(seed))
    offs: dict[str, dict[str, float]] = {}
    for family in FAMILIES:
        offs[family] = {
            name: rng.random() for name in sorted(S.PARAM_RANGES[family])
        }
    return offs


# ------------------------------------------------------------ shape records

def azimuths_for(family: str, azimuths=DEFAULT_AZIMUTHS) -> tuple[float, ...]:
    """Azimuth set for a shape family (4 for rotationally symmetric families
    when using the default 45-degree grid; a custom grid is used as given)."""
    if tuple(float(a) for a in azimuths) == DEFAULT_AZIMUTHS \
            and family in SYMMETRIC_AZIMUTHS:
        return SYMMETRIC_AZIMUTHS[family]
    return tuple(float(a) for a in azimuths)


def _bbox_list(bbox):
    (x0, y0, z0), (x1, y1, z1) = bbox
    return [[float(x0), float(y0), float(z0)], [float(x1), float(y1), float(z1)]]


def _shape_record(kind, shape_id, family, params, height, bbox, ply, source,
                  azs, settings) -> dict:
    offsets = C.domain_offsets_union_for_bbox(bbox, height, azs)
    return {
        "shape_id": shape_id,
        "kind": kind,
        "family": family,
        "params": params,
        "height_m": float(height),
        "bbox": _bbox_list(bbox),
        "ply": ply,
        "geometry_source": source,  # "out" = under dataset root, "repo" = repo path
        "azimuths_deg": [float(a) for a in azs],
        "domain_offsets": offsets,
        "mesh_zones": {
            "baseCell": float(height) * settings["base_cell_h_fraction"],
            # whole legacy levels (0..4) — make_case._refine_level accepts them
            # directly; 1 -> 50 %, 2 -> 25 % of baseCell (DATASET-SPEC §1).
            "wake": int(settings["wake_level"]),
            "surface": int(settings["surface_level"]),
        },
    }


def _procedural_shape(family: str, params: dict, azimuths, settings) -> dict:
    clean = S.validate_params(family, params)
    sid = S.shape_id_for(family, clean)
    bbox = S.shape_bbox(family, clean)
    return _shape_record(
        "procedural", sid, family, clean, clean["height"], bbox,
        f"shapes/{sid}.ply", "out", azimuths_for(family, azimuths), settings,
    )


def _existing_shapes(registry_path: Path, azimuths, settings) -> list[dict]:
    reg = json.loads(Path(registry_path).read_text())
    repo_root = Path(registry_path).resolve().parent.parent
    out: list[dict] = []
    for building, dims in reg["buildings"].items():
        Lx, Ly, Lz = float(dims["Lx"]), float(dims["Ly"]), float(dims["Lz"])
        for facade in reg["facades"]:
            rel = f"data/building_meshes/{building}_{facade}.ply"
            if not (repo_root / rel).exists():
                print(f"plan: skipping existing {building}_{facade} "
                      f"(missing {rel})", file=sys.stderr)
                continue
            params = {
                "facade": facade, "ply": rel, "Lx": Lx, "Ly": Ly, "Lz": Lz,
            }
            sid = S.content_shape_id(
                f"{building}_{facade}",
                {"kind": "existing", "family": building, "params": params},
            )
            bbox = ((-Lx / 2, -Ly / 2, 0.0), (Lx / 2, Ly / 2, Lz))
            out.append(_shape_record(
                "existing", sid, building, params, Lz, bbox, rel, "repo",
                azimuths_for(building, azimuths), settings,
            ))
    return out


# ------------------------------------------------------------ plan builder

def build_plan(
    *,
    seed: int = 0,
    n_shapes: int = 24,
    speeds=DEFAULT_SPEEDS,
    include_existing: bool = True,
    azimuths=DEFAULT_AZIMUTHS,
    iters: int = DEFAULT_ITERS,
    registry_path: Path | str | None = None,
) -> dict:
    """Build the deterministic WCC-Aero v1 plan dict (see module docstring)."""
    if n_shapes < 0:
        raise ValueError("n_shapes must be >= 0")
    speeds = [float(s) for s in speeds]
    if not speeds or any(s <= 0 for s in speeds):
        raise ValueError("speeds must be positive m/s values")
    azimuths = [float(a) for a in azimuths]
    if not azimuths:
        raise ValueError("azimuths must not be empty")
    settings = {
        "iters": int(iters),
        "omega_ref": float(C.INLET_OMEGA_REF),
        "base_cell_h_fraction": BASE_CELL_H_FRACTION,
        "wake_level": WAKE_LEVEL,
        "surface_level": SURFACE_LEVEL,
        "speeds_mps": speeds,
        "azimuths_deg": azimuths,
    }
    offs = _family_offsets(seed)
    shapes: list[dict] = []
    seq = {f: 0 for f in FAMILIES}
    for i in range(int(n_shapes)):
        family = FAMILIES[i % len(FAMILIES)]
        seq[family] += 1
        params = _sample_params(family, seq[family], offs[family])
        shapes.append(_procedural_shape(family, params, azimuths, settings))
    if include_existing:
        reg = (Path(registry_path) if registry_path is not None
               else REPO / "data" / "buildings.json")
        shapes.extend(_existing_shapes(reg, azimuths, settings))

    samples: list[dict] = []
    for sh in shapes:
        for az in sh["azimuths_deg"]:
            for u in speeds:
                samples.append({
                    "shape_id": sh["shape_id"],
                    "shape_family": sh["family"],
                    "azimuth_deg": float(az),
                    "wind_speed_mps": float(u),
                })

    plan = {
        "name": "wcc-aero-v1",
        "schema_version": C.SCHEMA_VERSION,
        "seed": int(seed),
        "settings": settings,
        "shapes": shapes,
        "samples": samples,
        "counts": {
            "shapes": len(shapes),
            "samples": len(samples),
        },
    }
    validate_plan(plan)
    return plan


def validate_plan(plan: dict) -> None:
    """Structural + consistency checks on a plan dict (raises ValueError)."""
    shapes = plan.get("shapes")
    samples = plan.get("samples")
    if not isinstance(shapes, list) or not isinstance(samples, list):
        raise ValueError("plan needs 'shapes' and 'samples' lists")
    ids = [s.get("shape_id") for s in shapes]
    if len(ids) != len(set(ids)):
        raise ValueError("duplicate shape_id in plan")
    if any(not isinstance(i, str) or not i for i in ids):
        raise ValueError("every shape needs a non-empty shape_id")
    by_id = {s["shape_id"]: s for s in shapes}
    for s in shapes:
        if s.get("kind") not in ("procedural", "existing"):
            raise ValueError(f"{s['shape_id']}: bad kind {s.get('kind')!r}")
        if float(s.get("height_m", 0.0)) <= 0:
            raise ValueError(f"{s['shape_id']}: height must be > 0")
        if s.get("geometry_source") not in ("out", "repo"):
            raise ValueError(f"{s['shape_id']}: bad geometry_source")
        offs = s.get("domain_offsets")
        if not isinstance(offs, dict) or set(offs) != {
            "px", "nx", "py", "ny", "pz", "nz"
        } or any(float(v) < 0 for v in offs.values()):
            raise ValueError(f"{s['shape_id']}: bad domain_offsets {offs!r}")
        zones = s.get("mesh_zones")
        if not isinstance(zones, dict) or float(zones.get("baseCell", 0)) <= 0:
            raise ValueError(f"{s['shape_id']}: bad mesh_zones {zones!r}")
        for zk in ("wake", "surface"):
            if zk not in zones:
                raise ValueError(f"{s['shape_id']}: mesh_zones missing {zk!r}")
            zv = zones[zk]
            if not isinstance(zv, (int, float, str)) or isinstance(zv, bool):
                raise ValueError(f"{s['shape_id']}: bad mesh_zones {zk}={zv!r}")
        if s["kind"] == "procedural":
            S.validate_params(s["family"], s["params"])
        if not s.get("azimuths_deg"):
            raise ValueError(f"{s['shape_id']}: empty azimuths")
    seen = set()
    for row in samples:
        sid = row.get("shape_id")
        if sid not in by_id:
            raise ValueError(f"sample references unknown shape {sid!r}")
        az = float(row.get("azimuth_deg", -1))
        u = float(row.get("wind_speed_mps", 0))
        if az < 0 or az >= 360:
            raise ValueError(f"bad azimuth {az} for {sid}")
        if u <= 0:
            raise ValueError(f"bad speed {u} for {sid}")
        key = (sid, az, u)
        if key in seen:
            raise ValueError(f"duplicate sample {key}")
        seen.add(key)


def write_plan(plan: dict, out_path: Path | str) -> Path:
    """Write plan.json + samples.jsonl (same directory)."""
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(plan, indent=2) + "\n")
    rows = out_path.parent / "samples.jsonl"
    with open(rows, "w", encoding="utf-8") as fh:
        for row in plan["samples"]:
            fh.write(json.dumps(row, separators=(",", ":")) + "\n")
    return out_path


def load_plan(path: Path | str) -> dict:
    plan = json.loads(Path(path).read_text())
    validate_plan(plan)
    return plan


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--out", type=Path,
                    default=REPO / "data" / "dataset" / "wcc-aero-v1" / "plan.json")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--n-shapes", type=int, default=24)
    ap.add_argument("--speeds", type=float, nargs="+", default=list(DEFAULT_SPEEDS))
    ap.add_argument("--no-existing", action="store_true")
    ap.add_argument("--iters", type=int, default=DEFAULT_ITERS)
    args = ap.parse_args(argv)
    plan = build_plan(
        seed=args.seed, n_shapes=args.n_shapes, speeds=args.speeds,
        include_existing=not args.no_existing, iters=args.iters,
    )
    path = write_plan(plan, args.out)
    n_proc = sum(1 for s in plan["shapes"] if s["kind"] == "procedural")
    n_exist = len(plan["shapes"]) - n_proc
    print(f"wrote {path}: {n_proc} procedural + {n_exist} existing shapes, "
          f"{len(plan['samples'])} samples")
    return 0


if __name__ == "__main__":
    sys.exit(main())
