# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this project is

"Building wind comfort in your browser" — a standalone public demo: user uploads a velocity + mesh file, a Node.js backend runs it through OpenFOAM, output is converted to the RTWT NanoVDB cache format, and the web GUI shows streamlines colored by velocity with rotate/zoom, plus wind-comfort metrics.

Business context: this is Phase 2 of Elliot's career plan — the business rules (positioning, scope discipline, honest claims, money guardrails) live in the parent `D:\Project_Archive\bussiness\CLAUDE.md`. This is a *demo product*, not a SaaS: success = one public URL + one LinkedIn post.

## Environment facts (verified 2026-09-27 — re-verify before relying on them)

- Windows 11 Home (10.0.26200), win32 — matches the required build target.
- **OpenFOAM runs in Docker** (decision 2026-09-27; OpenFOAM has no native Windows build). Image `wcc-foam:14` is built from the repo `Dockerfile` (ubuntu:24.04 + `openfoam14` from the official `dl.openfoam.org` apt repo + python3-numpy/pytest); invoke anything via `bash scripts/foam.sh <cmd>` (auto-builds, mounts repo at `/work`, 8 GB memory cap). No host install of OpenFOAM exists; `D:\Project_Archive\OpenFOAM\` is just an old case working dir. Docker Desktop is installed but its engine may be stopped — start it first. **C: drive is 100% full (≈1.8 GB free)** — the Docker container disk must live on D: (Docker Desktop → Settings → Resources → Advanced).
- All Python (converter, prebake, pytest) runs **in-container** via `scripts/foam.sh` — the Windows `python3` (3.14.6) is only for ad-hoc use; `python` itself is not on PATH (broken Store alias). Node.js v24.18.0 is available.
- Not a git repository yet.

## Build sequence convention (from PLAN.md)

Before building, run the top-level checks in order: (1) machine check (Win11/win32), (2) system check (OpenFOAM present + GPL), (3) create/append `build-verify.log` and parse it back, (4) confirm the `health` module (tracks build health) exists, then build. Keep these as real, verifiable steps rather than narrative.

## Inherited code (source of truth lives in the RTWT repo)

Everything physics-related is inherited from `D:\Project_Archive\digital-twins-for-fluid-simulation/` (the customized NVIDIA RTWT blueprint). Do not fork blindly — those files contain `LicenseRef-NvidiaProprietary` headers (see that repo's `PRODUCT_TERMS_OMNIVERSE`). Port the *formulas and file formats* into this repo under an open license rather than copying the proprietary sources verbatim.

- **Metrics** — `source/extensions/omni.rtwt.controller/python/wind_metrics.py`:
  - Cp = `(p − p_ref) / (0.5 · ρ · u_ref²)`, ρ = 1.225 kg/m³, p_ref = field mean.
  - Lawson LDDC comfort categories (pedestrian wind m/s, exceeded <5% of time): sitting 2.5 / standing 4.0 / strolling 6.0 / fast-walking 8.0 / uncomfortable 10.0. Pedestrian speed estimated as the **10th percentile** of velocity magnitude; category = most restrictive category whose threshold is *not* exceeded.
  - Facade pressure: max, min, mean-abs, std, p95.
- **Cache conversion** — `scripts/convert_building_cfd.py`: accepts OpenFOAM-sampled CSV (`x,y,z,Ux,Uy,Uz` / `x,y,z,p`), raw NPZ, or VTK; writes `data/building_cache/<sha256>.npz` + `.json`.
  - Cache key = SHA256 over `"/World/Inference"` + **sorted** app-state attr values (`windDirection`, `windSpeed`, `terrainType`, `buildingConfig`, + fixed `spoiler=On`, `rims=Standard`, `mirrors=On`, `velocity`) + sorted output names (`nvdb_pressure`, `nvdb_velocity`, `nvdb_velocity_magnitude`), **hexdigest truncated to 16 chars**. Keep keys 16-char-compatible with existing cache entries.
  - `.npz` layout (all float32): `velocity (N,3)`, `pressure (N,)`, `velocity_magnitude (N,)`, plus `EXTENT_MIN`/`EXTENT_MAX (3,)` int32.
  - `.json` sidecar: `prim_path` (`/World/Inference`), `requested_outputs`, `app_state` dict (keys use the `omni:rtwt:app_state:` prefix), `created` (ISO timestamp).
  - Note: fields are stored as float32 bytes; the RTWT runtime reinterprets uint32→float32 (NanoVDB transport format). The offline/conversion path uses raw numpy float32 directly.
- **Meshes** — `data/building_meshes/*.ply`, naming `{building}_{facade}_{setting}_{azimuth}.ply` where building ∈ `tower|lowrise|block`, facade ∈ `smooth|balconies|fins`, setting ∈ `isolated|street|plaza`, azimuth 000–315 in 45° steps (19 files currently exist; the full 81-combo grid is not generated yet).

## Architecture (target, per PLAN.md)

```
Web form (HTML/JS, streamline view)
        │  velocity file + mesh file upload
Node.js backend
        │  drives case + post-processing
OpenFOAM  →  sampled U/p on regular grid (CSV)
        │
convert (port of convert_building_cfd.py) → data/building_cache/<sha256>.npz + .json
        │
view: streamlines colored by |U|, rotate/zoom + Lawson category / Cp readout
```
