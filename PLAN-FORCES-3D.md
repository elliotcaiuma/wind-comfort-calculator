# Plan — Aerodynamic forces + 3D flow direction + 3D viewer scope

## Stage status (updated per commit)

| Stage | Task | Status | Commit |
|---|---|---|---|
| 0A.1 | Mesh generator + 9 PLYs (`generate_building_ply.py`) | ✅ done | `8eb876f` |
| 0 (T0.2) | v2412 env wrapper (`foam_env.sh`) | ✅ done | `1e908d7` |
| 0 (T0.3) | Cache converter (forces + Cp PLY flags) | ✅ done | `23e4401` |
| 0A.3 | Case template + `make_case.py` | ✅ done | `d943f9a` |
| 0A.4 | **First forced E2E** (tower 10 m/s az 270 el 0, 500 iters; gate: Cd ∈ [0.9, 1.5]) | 🔄 in progress | — |
| 0A.5 | Validation anchors (θ=90 equivalence, momentum balance, φ=±45) | ⬜ | — |
| 0A.6 | Docs: CLAUDE.md rewrite + decision log + `phase-0a` tag | ⬜ | — |
| 1 | Viewer (T1.1–T1.10: parser, streamlines, Cp surface, arrows, slices, direction controls) | ⬜ | — |
| 2 | Pre-bake (`prebake.py`, pilot, 72-run tower batch) | ⬜ | — |
| 3 | Live local server | ⬜ | — |
| 4 | Deploy + launch post | ⬜ | — |

## Context

The user wants the wind-comfort demo to go beyond comfort metrics: **compute total drag force, lift force, and drag coefficient** per simulation, let the user **specify the flow direction in 3D** (spherical: azimuth θ + elevation φ), and **visualize the results in 3D** (force vectors, Cp-colored building, slices, wind-direction indicator).

Findings from exploration (all verified on this machine):

1. **Tooling is sufficient — no new tools needed.** OpenFOAM **v2412 is already installed** at `/usr/lib/openfoam/openfoam2412` (the plan docs' "install v14 via apt" is obsolete). `simpleFoam` + the standard `forceCoeffs` function object is the industry-standard way to get drag/lift/Cd; a working recipe already exists in the RTWT repo's `data/cfd_cases/cube_vel25/system/controlDict` (Cd = 1.5403 for a wall-mounted cube, stable to ~0.25% over the last 500 iters — a free validation anchor). The 22-core / 22 GB box handles 0.5–2 M-cell building cases at ~35 min/run estimated.
2. **RTWT's web-side "drag" was an explicit approximation** (`mean(|p|)·Aref` — its own docstring says so). Real force integration only ever happened inside OpenFOAM via `forceCoeffs`. We inherit the *recipe*, not the approximation.
3. **The files the old plan said we'd "port" are lost** (verified absent from disk everywhere): RTWT's `wind_metrics.py`, `convert_building_cfd.py`, the 19 building PLYs, and golden fixture `6d9abafad49af3d8`. What survives: the format contract documented in this repo's `CLAUDE.md`, RTWT's `cube_vel25` case (OpenFOAM headers, freely reusable), `scripts/convert_cube_cfd.py` (cache-format reference), and `.claude/BUILDING_MODE_PLAN.md` (history). → "Port X" tasks become "re-implement from the documented contract"; the golden-fixture test becomes a hand-computed key vector.
4. The three.js viewer, Node server, and converter don't exist yet — this plan builds the force feature *into* the existing Phase 0–4 structure rather than as a separate phase.

### Tooling assessment (user asked: is the current tool enough?)

**Yes.** OpenFOAM v2412 (`simpleFoam`, `snappyHexMesh`, `forceCoeffs`, `sample`) covers the physics end-to-end; three.js covers all 3D needs (PLYLoader reads vertex colors natively; ArrowHelper for forces; client-side slicing of a ≤96³ grid is a few ms in JS). The only gaps were documentation drift (fixed in the CLAUDE.md updates below) — not tooling. The RTWT Omniverse/Kit viewer cannot be reused (proprietary headers, and its building mode never shipped), so the from-scratch three.js viewer stays the right call.

## Key decisions (user-confirmed where marked)

| # | Decision | Detail |
|---|---|---|
| D1 | **Forces via `forceCoeffs`** | Surface integral of pressure + viscous stress on the building patch → Fd, Fl, Fs, moments, Cd, Cl, Cs directly. Independent double-check: parse `force.dat` full force vector, recompute projections with our own axes, assert agreement < 5%. |
| D2 | **3D direction, rotate the flow not the mesh** (user: spherical θ/φ, 45° steps + continuous) | θ = azimuth the wind blows *toward* (0° = +x, toward +y), φ = elevation (+ = up). Pre-bake grid: θ ∈ {0…315°}, φ ∈ {−45, 0, +45} → 24 dirs. Live local runs: any angle. |
| D3 | **Full 3D viz** (user: "Full") | Force arrows + metrics panel + **Cp surface** on the building + **interactive slice planes** (velocity & pressure). Plus a **wind-direction indicator** in the scene (freestream arrow + ground compass ring) — user requirement. |
| D4 | **Meshes: reduced set, one face of detail** (user-confirmed) | 9 meshes `{building}_{facade}.ply` (3 buildings × {smooth, balconies, fins}), isolated only, **no azimuth in filenames** (direction is a case parameter). Facade detail on the **+y face only** (snappy robustness). New generator script (old PLYs lost). |
| D5 | **Start with one box building** (user: "start with a cube first") | First mesh, first E2E, and first pre-bake batch use the **tower (30 × 20 × 50 m)** — the spec's flagship box. An actual 1:1:1 cube is a one-line `buildings.json` entry if preferred. Expansion (lowrise, block, facades, full 216/648-run matrices) is Phase 5. |
| D6 | **Cache contract extension** | `.npz` layout **unchanged**. Sidecar `.json` gains `forces` + `grid` blocks. `windDirection` attr value = `"az=<θ>;el=<φ>"` (e.g. `"az=270;el=0"`; one decimal for live runs) so θ+φ never collide in the 16-char SHA256 key. New artifact per case: `<key>_cp.ply` (same geometry, vertex-colored by Cp). |

## Direction & reference-frame conventions (design)

For flow speed U∞ and direction d(θ,φ) = (cosφ·cosθ, cosφ·sinθ, sinφ):

- **liftDir** l = (−sinφ·cosθ, −sinφ·sinθ, cosφ) (vertical component ⊥ d; = +z at φ=0)
- **sideDir** s = d × l = (sinθ, −cosθ, 0) (unit, horizontal, ⊥ d)
- {d, l, s} orthonormal for all (θ, φ) — unit-tested in `make_case.py`. At θ=0, φ=0: d=(1,0,0), l=(0,0,1), s=(0,−1,0) → matches the RTWT cube case exactly (positive side force = −y for +x flow; document, don't flip).
- **Aref(θ,φ)** = projected building area onto the plane normal to d. For a box Lx×Ly×Lz: `Aref = |d_x|·Ly·Lz + |d_y|·Lx·Lz + |d_z|·Lx·Ly` (tower @ θ=0 → 20·50 = 1000 m² — the windward face).
- **lRef** = building height (tower 50 m) — only affects moment coefficients.
- **Inlet BC**: rotate the vector, domain stays axis-aligned: `0/U` inlet `fixedValue uniform (U∞·d)`, outlet `inletOutlet`, ground `noSlip`, top/sides `slip`, building `noSlip`. k/ω from I = 1%. `magUInf = U∞` in forceCoeffs.
- **Known pitfall (document, don't "fix")**: at φ = +45° the wake exits through the top slip wall before the outlet plane — physically fine (slip = free outflow), but the momentum-balance validation is only valid at φ = 0.

## What gets built

### Python pipeline (`scripts/`, numpy-only where possible)

- `generate_building_ply.py` — binary PLY generator from `data/buildings.json` registry: tower 30×20×50, lowrise 40×24×12, block 45×30×30 (base at z=0, origin-centered). Facades on +y face: balconies = 1.5 m-projection slabs, 3 m floor spacing; fins = 0.3 m-thick plates, 3.75 m spacing. Inner faces of detail boxes are **coplanar** with the building face (standard multi-body snappy practice).
- `make_case.py` — fills `data/case_template/` (`@PLACEHOLDER@` substitution) → computes d/l/s, Aref, CofR from the registry; asserts orthonormality.
- `postprocess_forces.py` — parses `postProcessing/forces/0/{force,coefficient}.dat` (last 10 rows = last 500 iters at `writeInterval 50`), recomputes Fd/Fl/Fs/Ftotal/Cd/Cl/Cs with its own axes (independent of the solver's), scrapes residuals from `log.simpleFoam`, computes momentum deficit at φ=0 from the outlet-plane grid cut; emits `forces.json` (the sidecar block shape).
- `convert_building_cfd.py` (new, from documented contract) — 16-char SHA256 key recipe per CLAUDE.md (values of mirrors/rims/spoiler/velocity/**windDirection/windSpeed/terrainType/buildingConfig** + 3 output names, truncated to 16 hex; divergence from RTWT runtime recipe documented, no consumer impact). Flags: `--wind-direction "az=270;el=0"`, `--forces forces.json` (merged into sidecar), `--surface-ply/--cp-ply/--surface-p-csv` (Cp-color PLY writer), `--grid-origin/--grid-spacing/--grid-dims`, existing `--web` downsample.
- `run_case.sh` — blockMesh → snappyHexMesh (abort > 2.5 M cells) → **mesh reuse** (snap once per building, copy `polyMesh` for other directions/speeds) → decomposePar → `mpirun -np 16 simpleFoam -parallel` → reconstructPar → postprocess → convert.
- `prebake.py` — matrix driver, **skips by existing key** (kill & resume), writes `data/prebake_state.json` per-run report.
- `foam_env.sh` — `source /usr/lib/openfoam/openfoam2412/etc/bashrc && exec "$@"` (replaces stale v14/Docker `foam.sh` on the critical path; Docker kept as documented fallback).
- `ply2stl.py` — ~30-line fallback if snappy chokes on PLY triSurfaces.

### Case template (`data/case_template/`, modeled on RTWT `cube_vel25`)

- `system/controlDict`: `simpleFoam`, `endTime @END_TIME@` (500 proof / 1500 final), plus function objects: `residuals` (per step); **`forces` = forceCoeffs** with `patches` (building wall patch names — runner detects actual names post-snappy, wildcard `bldg*` if stable), `rhoInf 1.225`, `magUInf @U@`, `lRef @LREF@`, `Aref @AREF@`, `CofR @COFR@`, `dragDir/liftDir/pitchAxis` = d/l/s, `writeInterval 50`; `sample` object writing two CSV sets at writeTime: (a) `box` 96×96×64 regular grid over x −60…120, y −60…60, z 0…100 (→ velocity/pressure fields for streamlines + slices), (b) `surface` = the building PLY/STL (→ p at every vertex → Cp colors).
- `0/U, 0/p, 0/k, 0/omega, 0/nut`: per D2 above; kOmegaSST, wall functions, `nu = 1.5e-5` (all from the cube case, which carries plain OpenFOAM headers).
- `blockMeshDict`: same domain, **base cell 2 m** (~270k base cells; old plan's 1 m base was the source of the inflated 1–3 M estimate) → final ~0.5–2 M after refinement.
- `snappyHexMeshDict`: geometry = building triSurface (single mesh for all directions) + `searchableBox` wake region; refinement level (3 3) on building, (1 1) in wake; `addLayers false`; `locationInMesh` computed per direction (always in the fluid).
- `decomposeParDict`: scotch, 16 subdomains.

### Web viewer (`app/src/`, three.js + Vite)

Existing Phase 1 work (npz parser, streamlines, OrbitControls, case picker, Lawson metrics) stands. New/extended modules:

| File | Content |
|---|---|
| `data/cachekey.ts` | TS port of the key recipe — must byte-match Python (unit-tested against hand-computed vectors) |
| `data/cases.ts` | manifest entries gain `theta, phi, cpPly, forces{…}`; (building, facade, θ, φ, speed) → key resolution |
| `viewer/building.ts` | plain PLY (geometry) + `<key>_cp.ply` (vertex colors) via PLYLoader; Cp-surface toggle |
| `viewer/forceArrows.ts` | 3 ArrowHelpers at CofR along d/l/s — drag `#d62728`, lift `#1f77b4`, side `#9467bd` — log-scaled length, sprite labels, toggle |
| `viewer/windIndicator.ts` | freestream arrow (~30 m, upstream, along d) + ground compass ring with 45° ticks and current-θ marker; repositions live on direction change (user requirement) |
| `viewer/slicePlane.ts` | **client-side** trilinear slice of the grid (≤96×96 = 9216 pts per slice, few ms): axis + position sliders, \|U\| or Cp color mode, opacity; building-bbox interior made transparent |
| `viewer/color.ts` | existing velocity LUT + diverging RdBu LUT for Cp (stops shared with Python: −1 `#053061`, −0.5 `#4393c3`, 0 `#f7f7f7`, +0.5 `#d6604d`, +1 `#67001f`; Cp clamped ±1) |
| `ui/directionControls.ts` | θ slider 0–359 (45° snap + "pre-baked" badge), φ slider −45…45, speed select; off-grid values only in live mode |
| `ui/metricsPanel.ts` | new rows: Fd, Fl, Fside, Ftotal (kN), Cd, Cl, Cs, q (Pa), Aref (m²), U∞, θ/φ, convergence (iters averaged, Cd drift, residuals); keeps Lawson badge + Cp stats |

Cp definition: `Cp = (p − p_ref)/(0.5·ρ·U∞²)`, p_ref = freestream (gauge p from the solver is already referenced to it).

### Sidecar `.json` — new blocks (full shape in `convert_building_cfd.py`)

`grid: {origin, spacing, dims}` and `forces: {Fd_N, Fl_N, Fside_N, Ftotal_N, F_pressure, F_viscous, Cd, Cl, Cs, q_Pa, rho_kgm3, U_inf_mps, Aref_m2, lRef_m, CofR, theta_deg, phi_deg, dragDir, liftDir, iterations_total, iterations_averaged, convergence{cd_drift, residuals}, momentum_balance{deficit_N, ratio, valid}}`.

## Ordered tasks (integrated into existing phasing; 5–10 h/wk budget)

**Phase 0 — revised (≈ 2 sessions)**
- T0.2 → *no install*: record `simpleFoam` = 2412, GPL check under `/usr/lib/openfoam/openfoam2412/etc/`, cavity tutorial smoke, add `foam_env.sh`, point `build-verify` system check at it.
- T0.3 → converter with the new flags above; key test = hand-computed vector (golden fixture lost — documented).
- T0.4 → TS metrics port unchanged (Lawson/Cp formulas fully specified in CLAUDE.md).
- T0.5 → build-verify/health adjusted (assert v2412, ≥1 mesh, ≥1 cache pair).

**Phase 0A — direction & force core (new, ≈ 4 sessions / 16–20 h)**
1. **T0A.1** `generate_building_ply.py` + `buildings.json` → generate all 9 PLYs (tower is the gate; the other 8 are cheap to include). Acceptance: PLYs load in three.js PLYLoader, vertex counts sane.
2. **T0A.2** Snappy validation on **tower_smooth** (expect iteration; other 8 verified when their batch lands). Acceptance: snaps clean, 0.5–2.5 M cells. Fallback chain: 5 cm feature overlap → drop thinnest features → ship that facade as smooth. Decide PLY-direct vs `ply2stl.py`.
3. **T0A.3** Case template + `make_case.py` (incl. forceCoeffs, sample sets, direction math). Acceptance: generated tower case (10 m/s, az 270, el 0) passes `checkMesh`; template-diff test on BC/force values.
4. **T0A.4** **First forced E2E** at endTime 500: run → `postprocess_forces.py` → converter → `<key>.npz/.json/_cp.ply`. Acceptance: **Cd ∈ [0.9, 1.5]** (isolated high-Re box, ground effect; RTWT cube hit 1.54, open boxes ≈ 1.05–1.25), Ftotal = √(Fd²+Fl²+Fs²) within 1%, forces block present, key reproducible from TS.
5. **T0A.5** Validation anchors: (a) **θ=90 equivalence** — generic parameterized run vs hand-written dedicated axis-aligned case, Cd agrees < 1% (proves the whole direction parameterization); (b) momentum-balance ratio ∈ [0.75, 1.3] at φ=0; (c) qualitative: Fd(φ=±45) ∈ [0.6, 1.7]× Fd(φ=0); Cp surface shows windward +red / leeward −blue; (d) at 1500 iters, Cd drift < 2%.
6. **T0A.6** Docs + `phase-0a` tag — the **CLAUDE.md rewrite** (list below) + IMPLEMENTATION_PLAN.md decision log + fix stale PHASE-0.md facts.

**Phase 1 — viewer (≈ 3 sessions / 15 h)**
Existing T1.1–T1.6 (npz parser, streamlines, scene, metrics, case picker) + T1.7 `building.ts`/Cp surface, T1.8 force arrows + panel + `directionControls.ts`, T1.9 `windIndicator.ts`, T1.10 `slicePlane.ts`.
Acceptance: pick (tower, smooth, 10 m/s, az 270, el 0) → Cp-colored building, 3 force arrows, wind indicator, working slices, metrics matching the sidecar to 3 decimals, Lawson badge correct.

**Phase 2 — pre-bake (single-building first, user-confirmed)**
- T2.1 `prebake.py` + mesh-reuse. Acceptance: dry-run lists correct keys; kill mid-batch, re-run, skip count correct.
- T2.2 **Pilot batch: 12–24 runs** (tower, φ=0, all θ, 3 speeds) → measure real per-run time/RAM/cells; re-plan from measurements.
- T2.3 **Tower batch: 1 × smooth × 8θ × 3φ × 3 speeds = 72 runs** (~42 h ≈ 2 days unattended, resume-safe; ship a 500-iter first pass ~14 h if the user wants the site sooner, then supersede in place at 1500 iters) → `--web` copies + `manifest.json` → README + GIF. Acceptance: all 72 browsable; site < 300 MB; spot-check 10 cases + all 8 θ at φ=0 for force correctness.

**Phase 3 — live local (≈ 3 sessions)**: Express server as planned (upload → casegen with continuous θ/φ → SSE log streaming → convert); off-grid direction values simply aren't in the static manifest.

**Phase 4 — deploy**: unchanged (static site, GitHub/Cloudflare Pages, launch post).

**Phase 5 — expansion (unscheduled)**: lowrise + block (smooth), then facades (9-mesh matrix → 216 runs ≈ 130 h, then full 648-run matrix ≈ 400 h), optional 1:1:1 cube entry, cloud CFD (gated on first freelance income per business rules).

## Verification (end-to-end)

1. `npm run test:all` (Python: key-vector, Aref/d-l-s orthonormality, key-collision tests — 24 (θ,φ) pairs → 24 distinct keys; TS: cachekey byte-match, metrics golden values).
2. T0A.4 acceptance run (above) — the single most important gate: **correct Cd on a known geometry**.
3. T0A.5 anchors (θ=90 equivalence < 1%, momentum balance 0.75–1.3).
4. `npm run dev` → pick case → visual checklist: streamlines, force arrows (right directions for each θ), Cp surface windward-red/leeward-blue, slices (a slice far from the building shows |U| = U∞; slider round-trip < 16 ms), metrics panel == sidecar to 3 decimals.
5. Pilot batch → compare measured run time against the 35 min estimate; adjust Phase 2.3 wall-clock.

## CLAUDE.md updates (T0A.6)

1. Environment: OpenFOAM **v2412 native** at `/usr/lib/openfoam/openfoam2412` (source `etc/bashrc`); mark `setup-native-ubuntu.sh` + v14 references obsolete; machine = 22 cores / 22 GB; `foam_env.sh` is the critical-path wrapper, Docker = fallback only.
2. Lost-files reality: `wind_metrics.py`, RTWT `convert_building_cfd.py`, 19 PLYs, fixture `6d9abafad49af3d8` **no longer on disk**; contract survives via this CLAUDE.md + `cube_vel25` + `convert_cube_cfd.py`; golden test → hand-computed vector.
3. Mesh naming: `{building}_{facade}.ply`, isolated only, no azimuth in filenames; 9 meshes; `scripts/generate_building_ply.py` + `data/buildings.json`.
4. Cache key: `windDirection = "az=<θ>;el=<φ>"`; building attrs **are** hashed in this repo's recipe (divergence from RTWT runtime documented).
5. New `forces` + `grid` sidecar blocks, `<key>_cp.ply` artifact, RdBu LUT stops.
6. Direction conventions (D2 table above, Aref formula, lRef = height, sign rule).
7. Pre-bake re-scope: 72-run tower batch first; 216/648 matrices in Phase 5.
8. Stop referencing the absent `PLAN.md` (IMPLEMENTATION_PLAN.md is the spec); reconcile the `scripts/` workspace note; fix stale PHASE-0.md "verified facts".

## Risks

| Risk | Mitigation |
|---|---|
| Snappy fails on coplanar facade detail | Test-first on tower_smooth (T0A.2); fallback chain (overlap → drop thinnest → ship smooth); facades deferred to Phase 5 anyway |
| OpenFOAM v2412 PLY-as-triSurface quirks | `ply2stl.py` fallback (~30 lines) |
| `surface` sample-set friction in v2412 | Accept `surfaceSample`/`samplePositionsCSV` equivalents, or `foamToVTK` + pyvista (accepted dependency) for vertex p |
| RAM at 16 procs on 22 GB | ≤ 2.5 M cells hard abort; fallback 12 procs; measure in pilot (T2.2) |
| 42 h unattended batch | Resume-safe by key; `prebake_state.json` progress; run overnight |
| Cache-key recipe diverges from RTWT runtime | Documented (D1); no consumer impact — our viewer resolves keys via `manifest.json` |
