# IMPLEMENTATION_PLAN.md — Building Wind Comfort Web App

_Detailed build plan · 2026-09-27 · complements `PLAN.md` (top-level spec) · budget: 5–10 hrs/week_

## 0. Confirmed decisions (2026-09-27)

| Decision | Choice |
|---|---|
| OpenFOAM runtime | **Native Ubuntu (dual-boot install) — primary dev environment** (final, 2026-09-28; chain was WSL → Docker → native). OpenFOAM v14 via official apt repo (`scripts/setup-native-ubuntu.sh`). OpenFOAM has no native Windows build, which is why the dev host is the Linux side. `Dockerfile` + `scripts/foam.sh` remain as a portable fallback. |
| Phasing | **Viewer-first**: pre-baked cache + viewer ships before any live OpenFOAM upload path. |
| Frontend | **three.js + Vite**, plain TypeScript, no framework. |
| Deployment | **Static, free tier** (GitHub Pages or Cloudflare Pages). Live-CFD stays local-only until first freelance income (money guardrail in `../CLAUDE.md`). |
| Pre-bake matrix | **19 meshes × {5, 10, 15} m/s** = 57 cases (idempotent via cache key) |
| License / visibility | **MIT**, GitHub **public from day 1** |
| Public brand | Short brand separate from repo name — **proposals pending Elliot's pick** (see §7) |

Non-goals (explicit, per parent CLAUDE.md "one product, one niche"): no accounts, no billing, no SaaS, no multi-tenant, no cloud-GPU hosting this year.

## 1. Target architecture

```
┌────────────── Browser (static) ──────────────┐
│ three.js viewer                               │
│  · PLY building mesh (from public/meshes/)    │
│  · streamlines, vertex-colored by |U|         │
│  · OrbitControls (rotate/zoom)                │
│ metrics panel (TS port of wind_metrics.py)    │
│ case picker (variant + wind speed)            │
└──────────────┬────────────────────────────────┘
               │ fetch .npz + .json + .ply (static files)
   GitHub Pages / Cloudflare Pages
        ↑ built by:
┌───────────────── Build pipeline (local) ─────────────────┐
│ Node.js backend (Express, local dev only)                 │
│  · Phase A: not needed (files served statically)          │
│  · Phase B: upload velocity+mesh → generate OpenFOAM case │
│    → `simpleFoam` (native Ubuntu) → sample → cache        │
│ scripts/convert_building_cfd.py (ported, open license)    │
│ scripts/health + build-verify.log pipeline (PLAN.md)      │
└───────────────────────────────────────────────────────────┘
```

Key consequence of the static decision: **the browser never runs OpenFOAM**. The Node backend exists only to *produce cache files* (build-time tooling + optional local live mode). The deployed site is 100% static.

## 2. Inherited formats (contract — do not change)

Source of truth: `D:\Project_Archive\digital-twins-for-fluid-simulation/` (**NVIDIA-proprietary headers — port the formulas & formats into this repo under an open license; do not copy source verbatim**).

- **Cache `.npz`** (all float32 unless noted): `velocity (N,3)`, `pressure (N,)`, `velocity_magnitude (N,)`, `EXTENT_MIN (3,) int32`, `EXTENT_MAX (3,) int32`. Points lie on a regular grid (spacing/origin recorded in the `.json` sidecar at conversion).
- **Cache `.json` sidecar**: `prim_path` (`/World/Inference`), `requested_outputs`, `app_state` (keys prefixed `omni:rtwt:app_state:` — `windDirection`, `windSpeed`, `terrainType`, `buildingConfig`, `velocity`), `created` (ISO-8601).
- **Cache key**: SHA256 over `"/World/Inference"` + sorted app-state values + sorted output names (`nvdb_pressure`, `nvdb_velocity`, `nvdb_velocity_magnitude`), **hexdigest truncated to 16 hex chars** → `data/building_cache/<key>.npz|.json`. Keep this exact recipe so existing entries (`6d9abafad49af3d8`) remain valid.
- **Meshes**: PLY, name `{building}_{facade}_{setting}_{azimuth}.ply`; building ∈ tower|lowrise|block, facade ∈ smooth|balconies|fins, setting ∈ isolated|street|plaza, azimuth 000–315/45°. 19 exist in RTWT `data/building_meshes/` (full 81-combo grid not generated). Azimuth is baked into the geometry.
- **Metrics** (from `wind_metrics.py`):
  - `Cp = (p − p_mean) / (0.5 · 1.225 · u_ref²)` → report max/min/mean + reference & dynamic pressure.
  - Pedestrian wind = **10th percentile of |U|**; Lawson LDDC thresholds (m/s): sitting 2.5, standing 4.0, strolling 6.0, fast-walking 8.0, uncomfortable 10.0; category = most restrictive category whose threshold is **not** exceeded.
  - Facade pressure: max, min, mean|p|, std, p95.
- **CFD case pattern** (from `data/cfd_cases/cube_vel25`): `simpleFoam` (v2412), `snappyHexMesh` meshing, decomposed run, post-processed to **regular-grid CSV** (`x,y,z,Ux,Uy,Uz` / `x,y,z,p`) that the converter consumes.

## 3. Folder structure

```
wind-comfort-calculator/
├─ CLAUDE.md
├─ PLAN.md                      # top-level spec (untouched)
├─ IMPLEMENTATION_PLAN.md       # this file — keep updated as phases land
├─ build-verify.log             # generated, gitignored
├─ .gitignore                   # node_modules/, data/cases/, data/*.log, dist/
├─ package.json                 # npm workspaces: app/, server/, scripts/
├─ README.md                    # results-first README (public, Phase 4)
│
├─ app/                         # ── PHASE A: Vite + three.js frontend (static build) ──
│  ├─ index.html
│  ├─ vite.config.ts            # build.outDir = ../public-site
│  ├─ public/
│  │  ├─ meshes/                # *.ply  (copied from data/building_meshes)
│  │  └─ cache/                 # web-resolution *.npz + *.json (see §7 sizing)
│  └─ src/
│     ├─ main.ts                # bootstrap, case picker wiring
│     ├─ viewer/
│     │  ├─ scene.ts            # three.js scene, lights, PLY mesh, OrbitControls
│     │  ├─ streamline.ts       # seeding + RK4 integration + LineSegments
│     │  └─ color.ts            # velocity → color LUT (viridis-like)
│     ├─ data/
│     │  ├─ npz.ts              # .npz = zip → fflate unzip + DataView float32
│     │  └─ cases.ts            # case manifest, fetch, cache-key util
│     ├─ metrics/
│     │  └─ windMetrics.ts      # TS port: cp, lawson, facade (unit-tested)
│     └─ ui/
│        ├─ controls.ts         # variant/speed pickers
│        └─ metricsPanel.ts     # Lawson badge, Cp stats, facade stats
│
├─ server/                      # ── PHASE B: Node backend (local only) ──
│  ├─ index.ts                  # Express app
│  ├─ routes/{upload,cases}.ts
│  └─ pipeline/
│     ├─ casegen.ts             # template → OpenFOAM case dir (system/0/constant)
│     ├─ runOpenfoam.ts         # child_process → `simpleFoam -parallel` (native)
│     └─ convert.ts             # child_process → python3 scripts/convert_building_cfd.py
│
├─ scripts/
│  ├─ convert_building_cfd.py   # ported, open license, CLI identical to RTWT version
│  ├─ prebake.py                # batch: case template × mesh grid → run → convert
│  ├─ health.mjs                # health module (PLAN.md check #4), `npm run health`
│  └─ build-verify.mjs          # machine+system checks, writes build-verify.log
│
├─ data/
│  ├─ building_cache/           # full-res <sha256>.npz + .json (source of truth)
│  ├─ building_meshes/          # *.ply
│  ├─ case_template/            # OpenFOAM case skeleton (controlDict, fvSchemes, …)
│  └─ cases/                    # generated cases — gitignored (or ~/wind-comfort/cases on ext4)
│
├─ tests/
│  ├─ python/                   # pytest for converter + prebake (golden .npz fixture)
│  └─ ts/                       # vitest: windMetrics.ts, npz.ts, cache-key
│
└─ public-site/                 # static build output (deploy artifact), gitignored
```

Native-Ubuntu note: development happens on the dual-boot Ubuntu install. Repo lives on the shared D: (NTFS) mount — fine at this size; if Vite file-watching misbehaves on NTFS, work from a `~/wind-comfort-calculator` git copy and keep CFD cases in `~/wind-comfort/cases/` (ext4), copying final `.npz`/`.json` back into the repo.

## 4. Phases

### Phase 0 — Foundations (≈1 wk, ~8 h)
1. `git init`, `.gitignore`, npm workspaces scaffold (`app/`, `server/`, `scripts/`), ESLint + Prettier (TS), `ruff` (py).
2. **OpenFOAM on native Ubuntu** (`scripts/setup-native-ubuntu.sh`: codename check + `openfoam14` from the `dl.openfoam.org` apt repo + python3-numpy/pytest + bashrc sourcing):
   - run on the Ubuntu install, verify `simpleFoam --version`
   - record version + confirm **GPL** license (PLAN.md system check) — health module asserts this
   - (`Dockerfile` at repo root remains as the portable fallback for Windows/cloud use.)
3. Port `convert_building_cfd.py` → `scripts/` (open license, identical CLI & output format); port `wind_metrics.py` math → `app/src/metrics/windMetrics.ts`.
4. **Build-verify pipeline** (PLAN.md "Top-Level Checks"):
   - `npm run build-verify` → (a) machine check: assert dev OS (linux/Ubuntu on the primary host; win32 also accepted since the app builds on both); (b) system check: `simpleFoam --version` + GPLv3 license-file check; (c) append JSON-lines entry `{ts, stage, ok, detail}` to `build-verify.log`; (d) `scripts/health.mjs` parses the log + checks mesh/cache counts, node deps, converter import → exit code.
5. **First end-to-end proof**: one `simpleFoam` run in the container on `tower_smooth_isolated_000` (case from template, inlet 10 m/s) → CSV sample on regular grid → converter → new `.npz`+`.json`. This single artifact unblocks the whole viewer phase.

**Exit criteria:** `npm run build-verify` green; one valid cache entry produced by *our* pipeline; unit tests on cache-key + metrics green (golden fixture = RTWT's `6d9abafad49af3d8` pair: key reproducibility, array shapes/dtypes).

### Phase 1 — Viewer MVP (weeks 1–3, ~15 h)
1. Vite + TS + three.js scaffold in `app/`.
2. `npz.ts`: parse `.npz` in browser (it's a ZIP — `fflate` to unzip, `DataView` little-endian float32; arrays are C-order flat). Reconstruct the regular grid from `EXTENT_MIN/MAX` + sidecar spacing for trilinear interpolation.
3. `streamline.ts`: seed ~200–500 points on an upwind plane + low-height pedestrian band; RK4 through trilinear-interpolated |U|; render as `THREE.LineSegments` with per-vertex color from `color.ts` LUT; adaptive step (dt ≈ cellSize/2); cap integration length.
4. Load the PLY building (three.js `PLYLoader`), ground plane, fog/skybox-neutral background; `OrbitControls` (rotate/zoom/pan).
5. `windMetrics.ts` port + `metricsPanel.ts`: Lawson category badge (color-coded), Cp max/min/mean, facade stats, reference u and ratio.
6. Case picker: dropdown over `public/cache/manifest.json` (generated list of `{key, name, npz, ply, app_state}` entries).

**Exit criteria:** locally `npm run dev` → pick the Phase 0 case → streamlines colored by velocity, rotate/zoom, correct Lawson badge & Cp numbers (cross-checked against `wind_metrics.py` output on the same data).

### Phase 2 — Pre-bake matrix + selector UI (weeks 3–5, ~15 h)
1. `scripts/prebake.py`: iterate over a chosen mesh×speed matrix → generate case from `data/case_template/` → `simpleFoam` (12–16 cores, `decomposePar`) → `samplePositionsCSV`-style regular-grid export → converter → `data/building_cache/`. Idempotent: skip existing keys (16-char SHA key makes this free).
2. Downsample pass in converter (new `--web` flag): full-res stays in `data/`, web copy (≤96³, ≤~15 MB each — Cloudflare Pages 25 MB/file limit) lands in `app/public/cache/`.
3. UI: variant cards (building × facade × setting × azimuth from mesh filename) + wind-speed selector.
4. `README.md` draft + one results screenshot + 10-second GIF of the viewer (feeds LinkedIn post #1/#3).

**Exit criteria:** all pre-baked cases browsable locally; total site < 300 MB; page load < 5 s on broadband; metrics panel correct on every case.

**Pre-bake matrix (confirmed 2026-09-27):** all 19 existing meshes × wind speeds {5, 10, 15} m/s = **57 runs**. At ~5–15 min/run on 16 cores that's a weekend batch, not a blocker.

### Phase 3 — Live upload pipeline, local only (weeks 5–8, ~15 h)
1. `server/` Express app (dev only, `npm run dev:server`):
   - `POST /upload` — velocity file (CSV or NPZ) + mesh (PLY) → validate sizes/limits (free-tier discipline: 50 MB cap, 16-core-time cap).
   - `casegen.ts` — fill `case_template/` (bounds from mesh extent, inlet = user wind speed/direction) → `data/cases/<run-id>/`.
   - `runOpenfoam.ts` — `bash scripts/foam.sh bash -c "cd … && simpleFoam"`; stream `log.simpleFoam` to the browser over SSE; timeout + kill on budget exceeded.
   - `convert.ts` — invoke `scripts/convert_building_cfd.py` with the uploaded state → `data/building_cache/<sha256>.*`; register in manifest.
2. Frontend upload form; on completion the new case appears in the picker and streams like any pre-baked one.
3. Everything logged to `build-verify.log`; `npm run health` includes "last pipeline run ok".

**Exit criteria:** upload a sample velocity CSV + PLY locally → see a *new* simulation's streamlines + metrics within the UI, no restart.

### Phase 4 — Polish, deploy, launch (weeks 8–10, ~10 h)
1. Static deploy of `public-site/` (viewer + pre-baked cases only) → **GitHub Pages or Cloudflare Pages** (pick at deploy time; Cloudflare if we hit GH Pages bandwidth friction on multi-MB .npz files).
2. Landing copy (one paragraph, honest — no overclaims per parent rules), demo GIF, report link.
3. Playwright smoke test in CI (GitHub Actions): page loads, one case renders, metrics panel non-empty.
4. **Launch = one public URL + LinkedIn post #7** from the content queue.

### Phase 5 — Future (not scheduled; decision gates)
- Full 81-combo mesh grid (generate via port of `scripts/generate_building_ply.py`) + more wind speeds.
- Cloud live-CFD (RunPod/Lambda ~$0.3–0.8/h) — **only after first freelance income** (money guardrail).
- AI surrogate: swap `simpleFoam` for RTWT's DoMINO inference to make "live" feel instant (needs GPU + NVIDIA terms review).
- Custom building import (STL/STEP → snappyHexMesh) → this becomes the freelance funnel ("I built this, I can build yours" — parent CLAUDE.md Phase 3).
- API surface (JSON metrics endpoint) for the freelance case studies.

## 5. Commands (to be created; what `npm run` will mean)

| Command | Does |
|---|---|
| `npm run dev` | Vite dev server for `app/` |
| `npm run dev:server` | Express backend (Phase 3, local only) |
| `npm run build` | build-verify → static build → `public-site/` |
| `npm run build-verify` | machine check → system check → log append → health |
| `npm run health` | `scripts/health.mjs` only |
| `npm run prebake` | `python3 scripts/prebake.py` (native OpenFOAM, Ubuntu) |
| `npm test` | vitest (TS) + pytest (python) |
| `npx vitest run tests/ts/windMetrics.test.ts` | single test file |

## 6. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Dual-boot friction (NTFS repo mount, OS switches, divergent envs) | `.gitattributes` enforces LF; all tooling pinned by the repo (lockfiles, setup scripts); cases on ext4 `~/wind-comfort/cases` if the NTFS mount misbehaves; one OS at a time, state handoff recorded in `PHASE-0.md`. |
| Cloudflare 25 MB/file limit vs cache size | `--web` downsample cap (≤96³ ≈ ≤15 MB). Full-res stays local. |
| 5M-point RTWT cache is too big for browsers | Web copies downsampled; browser only ever loads ≤~15 MB .npz. |
| 9p filesystem I/O slow for CFD | Cases run inside WSL `$HOME`; only final `.npz` written to `/mnt/d`. |
| Proprietary code leakage into public repo | Port formulas/formats only; no RTWT source copies; header check in CI (grep for `NvidiaProprietary`). |
| Scope creep (it's one product) | Phase gates above are shippable states; anything new goes to Phase 5 backlog. |

## 7. Decisions log

- **2026-09-27** — WSL Ubuntu for OpenFOAM; viewer-first phasing; three.js + Vite; static free-tier deploy.
- **2026-09-27** — Pre-bake matrix: 19 meshes × {5, 10, 15} m/s. License: MIT. GitHub: public from day 1.
- **OPEN: public brand name** — proposals below, awaiting Elliot's pick.

### Brand proposals (pick one or name your own)

| Candidate | Slug | Feel |
|---|---|---|
| **PedWind** | `pedwind.dev` / `pedwind.app` | Technical, precise — "pedestrian wind". Reads like a real engineering tool; pairs well with "PedWind Studio". |
| **Walkable Wind** | `walkablewind.com` | Outcome-led, non-engineer friendly; great for the LinkedIn post hook. Slightly long as a UI wordmark. |
| **BreezeCheck** | `breezcheck.dev` | Friendly, short, memorable; risk: reads less "serious engineering" than PedWind. |

Tagline candidate (works with any): *"Pedestrian wind comfort in your browser — upload a building, see the Lawson category."*
