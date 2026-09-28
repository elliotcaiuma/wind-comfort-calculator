# PHASE 0 — Foundations (detailed implementation plan)

_Parent: `IMPLEMENTATION_PLAN.md` §4. Budget: ~10–13 h across 4–5 sessions at 5–10 h/week._

## Verified facts (2026-09-27 — no re-verification needed unless a step fails)

| Fact | Value |
|---|---|
| OpenFOAM runtime | **Docker** (Docker Desktop, currently not running — user must start it). Image `wcc-foam:14` = `ubuntu:24.04` + `openfoam14` from official apt repo (`dl.openfoam.org`; key at `https://dl.openfoam.org/gpg.key`; installs to `/opt/openfoam14`, source `/opt/openfoam14/etc/bashrc`). Supersedes the WSL plan. |
| OpenFOAM version | **v14** (current stable; apt has openfoam11–14 for noble). Inherited RTWT case was built with v2412 (v12); `simpleFoam` cases are forward-compatible — if the template case misbehaves on v14, fall back to an older image tag |
| Container resources | `--memory 8g` cap in `foam.sh`; host has 11 GB RAM — decompose to **12–16 procs**, keep peak RAM < 8 GB (mesh ≤ ~2–3 M cells) |
| Disk | **C: 100% full (1.8 GB free)** — Docker container disk must be moved to D: (795 GB free) before `docker build` |
| Windows toolchain | Node v24.18.0 ✓, `python3` 3.14.6 (broken `python` alias), **`gh` CLI NOT installed**, Git present (`C:\Program Files\Git`) |
| Building geometry | tower = **30 m × 20 m × 50 m** box, origin-centered, base at z=0 (`make_building(1.0)` in RTWT `generate_building_ply.py`); other variants are scaled/modified versions |
| Inherited case pattern | `simpleFoam`, `snappyHexMesh`, 16-proc decomposed run, 1500 iterations at Δt=1, sample → CSV |
| **Converter quirk** | The inherited `convert_building_cfd.py` *raw-numpy* path stores `.tobytes()` blobs via `np.savez` (object arrays). The real cache fixture (`6d9abafad49af3d8.npz`) contains **genuine float32 arrays** (`velocity (N,3)`, `pressure (N,)`, `velocity_magnitude (N,)`, `EXTENT_MIN/MAX (3,) int32`) — that was made by the Warp/DAV path. **Our port must write real float32 arrays** (match the fixture), Warp/DAV branch dropped entirely (no CUDA needed). |
| GitHub | `gh` CLI absent → repo creation is either a manual step or `winget install --id GitHub.cli` + `gh auth login` |

## Tasks

### T0.1 — Repo init & tooling (~1 h)
1. `git init` (main), `.gitignore`: `node_modules/`, `dist/`, `public-site/`, `data/cases/`, `build-verify.log`, `*.log`, `.DS_Store`, `__pycache__/`.
2. `LICENSE` (MIT, © Elliot Cai) + short `README.md` stub ("in progress" — full README is Phase 4).
3. Root `package.json` with **npm workspaces** `["app", "server", "scripts"]`; per-workspace `package.json` (scripts/ is Python-only → no package.json, referenced via root scripts instead).
4. `app/`: Vite + vanilla TS scaffold (`npm create vite@latest app -- --template vanilla-ts`), three.js + fflate deps.
5. `server/`: stub `package.json` + `tsconfig` (Express added in Phase 3; stub keeps workspaces valid).
6. Lint/format: ESLint (flat config, TS) + Prettier at root; `ruff` config in `pyproject.toml` for `scripts/*.py`.
7. Root scripts (final names, see `IMPLEMENTATION_PLAN.md` §5): `dev`, `dev:server`, `build`, `build-verify`, `health`, `prebake`, `test`.

**Exit:** `npm install && npm run lint && npm test` all green on the empty skeleton; first commit; GitHub repo created (public) and pushed.

### T0.2 — OpenFOAM on native Ubuntu (updated 2026-09-28: Docker → native Ubuntu dual boot, per Elliot)
The machine dual-boots into a native Ubuntu install; **that is now the primary dev environment**. Everything (Node, Python, OpenFOAM) runs natively there — no Docker, no WSL. The Windows side stays available for IDE use; `Dockerfile` + `scripts/foam.sh` remain in-repo as a portable fallback but are no longer on the critical path.
1. On the Ubuntu side: `bash <repo>/scripts/setup-native-ubuntu.sh` (detects codename, adds the official apt repo — key `https://dl.openfoam.org/gpg.key` — installs `openfoam14` + `python3-numpy`/`python3-pytest`, sources `/opt/openfoam14/etc/bashrc` from `~/.bashrc` idempotently).
2. Record exact `simpleFoam --version` string in the Progress log — it becomes part of `build-verify` output.
3. **GPL check** (PLAN.md system check): license file under `/opt/openfoam14/etc/` shows GPLv3; the health module asserts its presence.
4. Smoke: run OpenFOAM's `cavity` tutorial end-to-end to prove the toolchain.

**Exit:** `simpleFoam --version` prints v14.x in a login shell; cavity converges; `python3 -c "import numpy"` works; `npm run test:py` (now plain `python3 -m pytest tests/python -q` — no container wrapper) green.

**Env note (Ubuntu side):** the repo lives on the shared D: (NTFS) mount. That's fine for a repo this size; if Vite's file-watching misbehaves on the NTFS mount, copy the repo to `~/wind-comfort-calculator` and sync via git, and keep CFD cases in `~/wind-comfort/cases/` (ext4) with final `.npz`/`.json` copied back into the repo.

### T0.3 — Port `convert_building_cfd.py` → `scripts/convert_building_cfd.py` (~2 h)
Re-implement under MIT header (no RTWT code copied — re-implemented from the documented format):
- **Keep identical**: CLI flags & defaults (`--input-format {openfoam,npz,vtk}`, `--origin`, `--spacing`, `--extent`, `--wind-direction`, `--wind-speed`, `--terrain {Urban,Suburban,Open}`, `--building-config`, `--output-dir`); 16-char SHA256 key recipe (`/World/Inference` + sorted app-state values incl. fixed `spoiler=On`, `rims=Standard`, `mirrors=On` + `velocity` + sorted nvdb output names); `.json` sidecar schema.
- **Fix vs inherited**: raw path writes **real float32 arrays** via `np.savez` (fixture format), not `.tobytes()` blobs. Drop Warp/DAV.
- **Robustness**: `read_openfoam_csv` must handle **both** with-header and headerless CSV (OpenFOAM `samplePositionsCSV` writes headerless; inherited code assumed a header).
- **New flag** `--web W`: additionally emit a downsampled web copy (trilinear downsample to ≤ W³ voxels, ≤ 15 MB) into a `--web-output-dir` — this is what gets published (Cloudflare 25 MB/file limit).
- `resample_to_grid` currently assumes data is already on-grid (nearest-neighbor stub) — keep behavior, but validate: input N must equal grid voxel count, else exit with a clear error (silent misalignment is the #1 data-corruption risk in this pipeline).

**Tests** (`tests/python/`): golden-fixture test — feed a known input through the ported converter, assert (a) cache key matches the inherited recipe (hand-computed vector), (b) output `.npz` arrays match fixture `6d9abafad49af3d8.npz` shapes/dtypes and values where input is identical, (c) sidecar JSON schema, (d) `--web` output size cap. Run: `bash scripts/foam.sh python3 -m pytest tests/python -q` — wired into root `npm run test:py`.

### T0.4 — TS port of `wind_metrics.py` (~2 h)
`app/src/metrics/windMetrics.ts` (+ `tests/ts/windMetrics.test.ts`):
- `computePressureCoefficient(pressure: Float32Array, uRef: number)` → `{cpMax, cpMin, cpMean, referencePressurePa, dynamicPressurePa, windSpeedMps}` — formula `(p − mean p)/(0.5·1.225·u²)`, guard `q < 0.01 → null`.
- `computeWindComfort(velocity: Float32Array /* (N,3) */, uRef)` → pedestrian speed = **10th percentile of |U|**; Lawson thresholds `{sitting 2.5, standing 4.0, strolling 6.0, fast_walking 8.0, uncomfortable 10.0}`; category = most restrictive category **not** exceeded.
- `computeFacadePressure(pressure)` → `{max, min, meanAbs, std, p95}` (percentile = linear interpolation, must match numpy's default to pass golden comparison).
- **Golden test**: fixture `.npz` + fixture's known outputs (computed once by the Python port, committed as `tests/fixtures/expected.json`) — TS and Python must agree to 3 decimals.

### T0.5 — build-verify pipeline + health module (~2 h)
`scripts/build-verify.mjs` (Node, no deps) implementing PLAN.md's sequence; every stage appends one JSON line to `build-verify.log`:
```json
{"ts":"...","stage":"machine","ok":true,"detail":"win32 / 10.0.26200"}
```
1. **machine**: `process.platform === "win32"` && `os.release()` starts with `10.0.26`.
2. **system**: `bash scripts/foam.sh simpleFoam --version` → parse version; verify GPLv3 license file exists in the image (`/opt/openfoam14`).
3. **log**: (the append itself) — then re-read the last 5 lines and JSON-parse them (self-test of the "log parser").
4. **health** → runs `scripts/health.mjs`: checks (a) `node_modules` present, (b) `data/building_meshes/*.ply` count ≥ 1, (c) `data/building_cache/` has ≥ 1 matched `.npz`+`.json` pair, (d) converter `--help` exits 0 in-container (`scripts/foam.sh python3 scripts/convert_building_cfd.py --help`), (e) last 3 log lines all `ok:true`. Non-zero exit on any failure; `npm run health` alias.

### T0.6 — Case template + first end-to-end run (~3–4 h, expect iteration)
`data/case_template/` (OpenFOAM case skeleton, parameterized by a tiny `scripts/make_case.py` that fills values):
- **Domain**: x −60…120 m, y −60…60 m, z 0…100 m (2×H upstream, 2.4×H downstream of the 50 m tower; matches building at origin, base z=0).
- `system/controlDict`: `simpleFoam`, `endTime` = **500** (see §Open Q3), `deltaT 1`, `writeInterval 100`, + `functionObjects { sample { ... samplePositionsCSV ... } }` sampling **U and p** on the web grid (96×64×64 box set, spacing 1.875 m? — final grid pinned in T0.6.4).
- `system/fvSchemes`/`fvSolution`: copy structure from inherited `cube_vel25` (GAMG/PBiCGStab, steady).
- `constant/turbulenceProperties`: `pow2` (standard for building wind); `transportProperties`: `laminar` nu (pow2 supplies turbulence).
- `constant/triSurface`: tower PLY — **OpenFOAM triSurface may not read .ply** → include `scripts/ply2stl.py` (binary PLY→binary STL, ~30 lines) and use STL in `triSurface`.
- `0/U`: uniform inlet `(10 0 0)` (000° case = wind along +x), outlet/atmosphere `freestream`/zeroGradient; `0/p`: inlet `fixedValue 0`, outlet `zeroGradient`; walls `noSlip` (building faces come from snappy geometry).
- `system/snappyHexMeshDict`: base cell 1 m, refinement box around building (level 2), building interior excluded via `inside (0 0 25); insideDistance -1;` (fluid = outside).
- `system/decomposeParDict`: `scotch`, 12 processors (leaves headroom under the container's 8 GB cap).

Run sequence (one script: `scripts/run_case.sh`, invoked via `scripts/foam.sh bash scripts/run_case.sh ...`):
1. `make_case.py --mesh tower_smooth_isolated_000 --speed 10 --dir data/cases/<key>`
2. `ply2stl` → `blockMesh` → `snappyHexMesh` (log cell count; **abort if > 2.5 M cells**)
3. `simpleFoam -parallel` (watch `log.simpleFoam`; Co < 0.5, residual drops)
4. `reconstructPar -latestTime` → sample CSVs → prepend header (`x,y,z,Ux,Uy,Uz`)
5. `python3 scripts/convert_building_cfd.py --input-format openfoam ... --output-dir <repo>/data/building_cache --web 96 --web-output-dir <repo>/app/public/cache`

**Web grid**: 96 × 64 × 64 voxels over the domain → 393,216 pts → ~7.9 MB raw → comfortably under 15 MB as `.npz`.

**Exit (Phase 0 overall):**
- `npm run build-verify` green end-to-end on a clean clone.
- One pipeline-produced case in `data/building_cache/` + its web copy, with sidecar `app_state` matching the inputs.
- All tests green (converter golden, TS metrics golden, build-verify self-test).
- Repo public on GitHub, CI (GitHub Actions) running lint + tests on push.

## Progress log

- **2026-09-27, T0.1 (mostly done):** git init (main); workspaces scaffolded (`app/` Vite 8 + three 0.186 + fflate, `server/` stub); ESLint flat config + Prettier + ruff (`pyproject.toml`); MIT `LICENSE`; README stub; dir skeleton; `npm install/build/test/lint` all green. Full-res `data/building_cache/` gitignored (100 MB binaries stay local; web copies in `app/public/cache/` are committed).
- **2026-09-27, WSL → Docker pivot (Elliot):** `Dockerfile` (ubuntu:24.04 + openfoam14 + python3) + `scripts/foam.sh` wrapper added; WSL setup script deleted. All Python would have run in-container.
- **2026-09-28, Docker → native-Ubuntu pivot (Elliot, final):** development moves to the machine's native Ubuntu install (dual boot). `scripts/setup-native-ubuntu.sh` added (native apt install of openfoam14). `Dockerfile`/`foam.sh` demoted to portable fallback. Docker image was **never built** (pivot happened first). Docker Desktop's WSL data was moved to `D:\docker` that morning (C: freed from 1.8 GB → ~110 GB) but Docker is now unused by this project. Test scripts switched back to plain `python3 -m pytest`.
- **State at handoff:** T0.1 complete and committed (`378a61b`, `10f00c6` + this commit). No remote yet — **GitHub repo creation + first push is the first task on the Ubuntu side** (needs `gh auth login` there). T0.2–T0.7 pending, all to run on Ubuntu.

## Resume on Linux (checklist for the Ubuntu session)

1. Boot into Ubuntu; confirm the D: drive is mounted (e.g. `/mnt/d` or an fstab entry) and `cd` to this repo.
2. `bash scripts/setup-native-ubuntu.sh` (asks sudo password once; ~10 min).
3. T0.2 smoke: record `simpleFoam --version`; run the `cavity` tutorial.
4. GitHub: install `gh` (apt/snap), `gh auth login`, create the **public** repo, push, enable CI (GitHub Actions: lint + tests on push).
5. Continue T0.3 (converter port + golden tests) → T0.4 (TS metrics) → T0.5 (build-verify/health) → T0.6 (case template + first E2E at `endTime 500`) → T0.7 (tag `phase-0`).
6. If file-watching on the NTFS mount is flaky: work from a `~/wind-comfort-calculator` copy synced by git; keep CFD cases in `~/wind-comfort/cases/`.

## Session plan (at 5–10 h/week)

| Session | ~h | Tasks |
|---|---|---|
| 1 | 2–3 | T0.1 (scaffold, GitHub push) + start T0.2 apt install (long download; review code meanwhile) |
| 2 | 3 | T0.2 finish (cavity smoke) + T0.3 converter port + tests |
| 3 | 3 | T0.4 metrics port + golden test, T0.5 build-verify/health |
| 4 | 3–4 | T0.6 case template + snappy + first simpleFoam run + convert (budget extra debug time) |
| 5 | 1–2 | T0.7: CI, polish, update `CLAUDE.md`/`IMPLEMENTATION_PLAN.md` status, tag `phase-0` |

## Decisions log (confirmed with Elliot, 2026-09-27)

- **Q1 (superseded)** — Python env: was "WSL Python only"; after the WSL→Docker switch, **all Python runs inside the `wcc-foam:14` container** via `scripts/foam.sh` (same container as OpenFOAM — one pinned env, numpy/pytest included in the image).
- **Q2 (superseded)** — Case location: was "WSL `$HOME`"; now cases live in **repo `data/cases/`** (gitignored), mounted into the container at `/work` — visible in Windows Explorer, single location. Accept the slower cross-OS I/O; final `.npz`/`.json` still land in `data/building_cache/` (+ web copies to `app/public/cache/`).
- **Q3** — Phase 0 E2E run: **`endTime 500`** (steady simpleFoam, near-converged); Phase 2 pre-bake matrix re-runs at 1500 — idempotent via cache key.
- **Q4** — `gh` CLI for GitHub push/CI. On the Ubuntu side: `sudo apt install gh` (GitHub's apt repo) or `snap install gh`, then `gh auth login`. (Windows `winget` route is moot now that dev moved to Ubuntu; the earlier in-session binary download was blocked by the permission classifier anyway.)
- **Runtime (2026-09-28, final)** — **native Ubuntu (dual boot) is the primary dev environment.** Chain: WSL → Docker → native Ubuntu. Trigger: user develops on the Ubuntu install; native OpenFOAM = simplest + fastest pipeline. `Dockerfile`/`scripts/foam.sh` kept as portable fallback (also documents the apt recipe). Docker Desktop's WSL data was moved to `D:\docker` on 2026-09-28 (C: had 1.8 GB free → now ~110 GB free) but Docker is no longer used by this project.
- **Machine check adaptation** — PLAN.md's "Win11/win32" check was written for a Windows build host. On the Ubuntu dev host, `build-verify` asserts the dev OS generically (linux + expected distro) instead; the web app builds identically on both. PLAN.md itself (Elliot's spec) is left untouched.
