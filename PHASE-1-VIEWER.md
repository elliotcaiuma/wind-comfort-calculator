# Phase 1 — 3D Viewer (working plan)

Plan saved per standing instruction: implement stage by stage, fact-check each
stage, commit each stage. Stages below are the commit boundaries.

## What exists

- `app/` Vite 8 + three.js 0.186 scaffold (placeholder `main.ts`), port **5174**
  (5173 = RTWT, never kill it). vitest configured (`--passWithNoTests` today).
- Cache contract (written by `scripts/convert_building_cfd.py`):
  - `<key>.npz` (zip of `.npy`, zlib): `velocity (N,3) f32`, `pressure (N,) f32`,
    `velocity_magnitude (N,) f32`, `EXTENT_MIN (3,) i32`, `EXTENT_MAX (3,) i32`.
    C-order, x-fastest. **Voxels inside the building are zero-filled** (the
    `array` sample set drops them) — the viewer must mask the building bbox.
  - `<key>.json` sidecar: `{prim_path, requested_outputs, app_state
    (omni:rtwt:app_state:*), created, grid: {origin, spacing, dims}, forces:
    {Fd_N, Fl_N, Fside_N, Ftotal_N, Cd, Cl, Cs, q_Pa, rho_kgm3, U_inf_mps,
    Aref_m2, lRef_m, CofR, theta_deg, phi_deg, dragDir, liftDir, sideDir,
    iterations_total, iterations_averaged, convergence, momentum_balance}}`.
  - Key = 16-char SHA256 (recipe in `scripts/convert_building_cfd.py`,
    mirrored in `app/src/data/cachekey.ts` — must byte-match).
- Meshes: `data/building_meshes/<building>_<facade>.ply` (binary PLY, no
  vertex colors — Cp PLY deferred).
- One real case lands from the running E2E (tower smooth, 10 m/s, az 270,
  el 0): key + npz + sidecar in `data/building_cache/`.
- **ParaView 6.2.0** GUI installed (`/usr/bin/paraview`, launch with
  `QT_QPA_PLATFORM=xcb` — the Wayland Qt plugin is missing). NO `pvbatch` /
  `pvpython` in this build → interactive GUI + `foamToVTK`/`objToVTK`
  (OpenFOAM bin) only, no headless scene export.

## ParaView role (user directive 2026-10-31: "reference to paraview or
directly use it")

The product is a static site, so ParaView cannot BE the viewer. It is used:
1. **Design reference** — colormaps (RdBu/cool-warm), streamline and slice
   interaction conventions, glyph-style force arrows; our LUT stops and UI
   behavior follow ParaView's where it has a convention.
2. **Fact-check oracle** — for every stage that draws flow (S5, S8): run
   `foamToVTK` on the solved case, open in ParaView, and compare our three.js
   output (streamline paths, slice values, Cp colors). Disagreement = bug in
   us until proven otherwise.
3. **Marketing stills** — Phase 4 launch-post images can be rendered from
   the ParaView GUI (manual; no batch mode available).

## Conventions (single source of truth in code)

- **Coordinate map** FOAM → three (both right-handed, three is y-up):
  `(x, y, z)_foam → (x, z, -y)_three`. One `foamToThree(v)` helper; every
  geometry builder goes through it.
- **Colors**: velocity = existing speed LUT (blue→green→yellow→red); Cp =
  diverging RdBu, stops −1 `#053061`, −0.5 `#4393c3`, 0 `#f7f7f7`,
  +0.5 `#d6604d`, +1 `#67001f`, clamped ±1. Force arrows: drag `#d62728`,
  lift `#1f77b4`, side `#9467bd`.
- **Lawson LDDC** (pedestrian, exceeded <5%): sitting 2.5 / standing 4.0 /
  strolling 6.0 / fast-walking 8.0 / uncomfortable 10.0 m/s. Pedestrian
  speed = **10th percentile** of |U| on grid voxels with 0 ≤ z ≤ 2.5 m and
  |x|,|y| ≤ 60 m (documented approximation of RTWT's pedestrian zone).
  Badge = most restrictive category whose threshold is NOT exceeded.
- **Facade Cp stats** (viewer-side, documented approximation): Cp =
  (p − p_ref)/(0.5·ρ·U∞²), p_ref = mean of freestream-region p (|x|>40 or
  |y|>40 or z>40 voxels), over the 1-voxel outer shell of the building bbox.
  Report max/min/mean-abs/std/p95.
- **Streamlines**: seed on a 10×10 plane upstream at 30 m from the building
  center (perpendicular to d), RK2, dt = 0.5 m, stop at |U| < 0.1 m/s,
  out-of-domain, or 2000 steps. 100 seeds.

## Stages (one commit each; TDD seams marked ★ get vitest suites first)

### S1 ★ — NPZ parser (`app/src/data/npz.ts`)
Parse `.npy` (magic, v1.0/v2.0 header, `descr`/`shape`/`fortran_order`),
unzip with `fflate.unzipSync`, into typed arrays. `loadCaseNpz(bytes) →
{velocity, pressure, mag, extent, grid}` where grid comes from a passed-in
sidecar. **Tests:** fixture tiny npz generated in Python
(`np.savez_compressed`, f32+i32, 2x3x4) checked in as
`app/tests/fixtures/tiny.npz`; values/extent round-trip vs `np.load`;
zlib path; rejection of truncated input.

### S2 ★ — cache key + case manifest (`app/src/data/cachekey.ts`, `cases.ts`)
TS port of the key recipe (hand-computed vector from
`tests/python/test_convert.py` must match); manifest model:
`{key, building, facade, speed, az, el, grid, forces}` parsed from the
sidecar `app_state`. New `scripts/stage_public.py`: copy
`data/building_cache/*` → `app/public/cache/`, `data/building_meshes/*.ply`
→ `app/public/meshes/`, write `app/public/cache/manifest.json`.
**Tests:** key byte-match; manifest parse of a real sidecar fixture.
**Fact-check:** `stage_public.py` run → `manifest.json` valid; key for the
E2E case reproduced by `cachekey.ts` from the sidecar's app_state.

### S3 ★ — metrics + color (`app/src/data/metrics.ts`, `viewer/color.ts`)
Lawson category + p10/p95, facade Cp stats, LUTs (speed + RdBu) as pure
functions. **Tests:** golden values on a synthetic grid (hand-computed
p10 → category; LUT endpoints/monotonicity; RdBu stops at ±1/±0.5/0).

### S4 — three.js scene + building + case picker
`viewer/scene.ts` (renderer, camera, OrbitControls, ground grid + axes),
`viewer/building.ts` (PLYLoader for `meshes/<cfg>.ply`), `ui/casePicker.ts`
(fetches `cache/manifest.json`, lists cases, loads npz+sidecar+mesh).
Replace the placeholder in `index.html`/`main.ts`.
**Fact-check (browser, :5174):** tower renders centered at origin, ground
plane at z=0, orbit/zoom work, case loads without console errors.

### S5 ★(geometry) — streamlines
`viewer/geometry.ts` (foamToThree, trilinear sample, seed plane) —
unit-tested (sample at grid node returns exact value; midpoint = average).
`viewer/streamlines.ts` (line segments, per-vertex color by |U|, fade in
wake). **Fact-check:** freestream lines uniform upstream, bend around the
tower, wake region slow (red→blue transition), no lines inside the building;
**cross-check paths against ParaView** (foamToVTK → stream tracer on the same case).

**S5 fact-check findings (2026-10-31, tower smooth 10 m/s az=270 el=0):**
Two real defects surfaced on production-shaped data and were fixed:
1. **Streamlines dipped through the mesh.** The grid zeroes the building
   interior, but trilinear sampling within one cell of a wall still reads
   fluid values, so 55 path points landed strictly inside the bbox.
   Fix: `integrateStreamline` now takes `solid?: BBox` and stops a path
   before it would append a point strictly inside the solid. `main.ts` and
   the fact-check pass the building bbox. Regression test in `flow.test.ts`
   (path ends AT the face, never past it; unguarded control keeps going).
   `factcheck-real-case.test.ts` now asserts **0** inside points.
2. **Grid sampler phantom/missing voxels.** The native polyMesh containment
   test used the 3-vertex cross-product plane fit; snappy mid-edge
   refinement makes (v0,v1,v2) near-collinear, so the tiny cross product's
   direction is set by sub-mm vertex jitter (an x=const face normal came out
   18° off, plane deviating up to 1.1 m from its own vertices). Fix:
   `scripts/sample_grid.py::face_planes` now fits the least-squares plane
   through ALL face vertices (SVD of the per-face vertex covariance,
   centered on the face mean first; degenerate ⟺ smallest-area singular
   value ≈ 0). Verified on the 4.66 M-face tower mesh: 0 fluid holes >3 m
   from the building, 0/2016 interior voxels nonzero, 128 west-corner-column
   voxels populated with sane recirculation/jet/far-field values.

**S5 status: DONE, fact-check passed on the 3000-iter data.** The in-flight
3000-iter run (task bm3szmtzg) superseded the staged 500-iter cache
`dc799526c5707992` in place (same key — the key does not depend on iteration
count). Re-staged via `scripts/stage_public.py`; `factcheck-real-case.test.ts`
passes clean: 0 inside points, seed |U| 6.46–14.91 m/s, **wake |U| max at
y=−30 = 6.03 m/s (< 7, threshold NOT loosened)**, far-field 11.43 m/s (> 9.5).
Full suite green: 58 TS + 50 Python tests.

**Validation gates judged on this case (tower smooth, 10 m/s, az=270, el=0,
3000 iters, time-averaged over the last 500):**
- **T0A.4 Cd gate [0.9, 1.5]: PASS** — Cd = 1.4633 (forceCoeffs surface
  integral; relaxed from ~1.60 at 1500 iters as the wake settled). Within
  gate and near the RTWT-cube anchor (1.54). Fd = 134.4 kN, Ftotal =
  136.2 kN = √(Fd²+Fl²+Fs²) to 0.01%; Aref = 1500 m² (Lx·Lz for y-flow).
- **T0A.5b momentum-balance ratio ∈ [0.75, 1.3]: NOT a passing validation
  on this domain — documented, not waived.** The single-face momentum-flux
  deficit on the outflow plane (y=−110, ~2 body-heights downstream) reads
  ratio = −1.49: the wake is not fully recovered there, so corner jets make
  ∫(u·d)² exceed ∫U∞² and the velocity-flux term goes negative (a full
  CV balance incl. the pressure term is still −0.88). This is a domain
  limitation, not a solver or code error — the authoritative drag is the
  forceCoeffs surface integral above. `postprocess_forces.py` now writes
  `momentum_balance.passed` + a `note` so the sidecar states this instead of
  `valid: true` (which only means "el=0, applicable") reading as a pass. A
  clean T0A.5b cross-check would need a longer downstream domain (Phase 2+).

**S5 remaining (carried to S9):** ParaView streamline cross-check (foamToVTK
→ stream tracer on the same case — manual GUI, no headless export in this
build). Next stage: **S6 — wind direction indicator**.

### S6 — wind direction indicator
`viewer/windIndicator.ts`: freestream arrow ~30 m upstream along d +
ground compass ring with 45° ticks and the current-θ marker; repositions
from the case's az/el (static per case in Phase 1; live controls come with
more pre-baked cases). **Fact-check:** arrow points −y for az=270 (three:
+x→+y is FOAM −y… verify visually + unit-test `foamToThree(d)`).

**S6 status: implemented + geometry unit-verified; in-browser visual confirm
pending.** `viewer/windIndicator.ts` exposes the pure FOAM-space geometry
(`arrowSpec`, `compassTicks`, `compassTick`, `azimuthMarker`, `ringPoints`) +
a `buildWindIndicator` three.js Group (ArrowHelper + ring LineLoop + 8 tick
LineSegments + accent θ marker). Wired into `main.ts` (built per case from
`entry.az/el` + the building bbox center, disposed on case change). 12
headless tests pass: arrow base sits upstream against the flow and points
along d (az=270 → base at +y, dir (0,−1,0)); compass ticks/marker on the
ground at the right azimuths; **`foamToThree(az=270 flow) = three +z`**
(the "arrow points −y for az=270" anchor through the coordinate map).
`tsc` clean, `vite build` compiles (20 modules). The pixel-level visual
check (arrow/compass appearance on screen) needs the browser — run
`npm run dev` (:5174) and confirm the arrow points toward −y (three +z) and
the accent compass marker sits at −y for the tower case.

### S7 — force arrows + metrics panel
`viewer/forceArrows.ts` (3 ArrowHelpers at CofR along dragDir/liftDir/
sideDir, log-scaled, sprite labels, toggle); `ui/metricsPanel.ts` (Fd/Fl/
Fs/Ftotal kN, Cd/Cl/Cs, q, Aref, U∞, θ/φ, Lawson badge, Cp stats,
convergence: iters averaged + cd_drift). **Fact-check:** panel values match
the sidecar to 3 decimals; arrow directions match the sidecar's
dragDir/liftDir/sideDir (az=270: drag −y, lift +z, side −x).

**S7 status: implemented + real-data fact-check passed.** `viewer/forceArrows.ts`
(pure FOAM `forceArrowSpecs`/`forceArrowLengths` + a `buildForceArrows`
THREE.Group: 3 ArrowHelpers at CofR along the sidecar basis, log-scaled
minLen 4 m / maxLen 24 m so the 134 kN drag and 0.16 kN side force both stay
readable, DOM-guarded canvas sprite labels) and `ui/metricsPanel.ts` (pure
`computeMetrics` + thin DOM `renderMetricsPanel`) are wired into `main.ts`
(arrows toggle in the controls bar; panel in a new `#metrics` side column).
Arrow lengths are monotonic in |F| and sign-independent; the signed force
lives in the label, so each arrow marks its frame axis. 20 unit tests pass:
arrows sit at CofR along the sidecar dirs and map via `foamToThree` to the
az=270 anchors (drag→three +z, lift→+y, side→−x); the panel formats the real
tower sidecar to 3 decimals (Fd 134.440 / Fl 21.585 / Fs −0.163 / Ftotal
136.161 kN; Cd 1.463 / Cl 0.235 / Cs −0.002; momentum −1.494 flagged
"(diagnostic)"). `factcheck-s7.test.ts` runs the ACTUAL staged NPZ through the
pipeline and confirms the panel == sidecar to 3 decimals, **Lawson standing
(p10 3.70 m/s)**, Cp max +1.041 / min −0.963 (windward +, leeward −) — values
recomputed under the S9 first-center grid convention (see S9 below).
`tsc` clean, `vite build` compiles; full suite 91 TS + 50 Python green.
In-browser visual confirm (arrows + panel layout on screen) pending :5174.

### S8 — slice planes
`viewer/slice.ts` (client-side trilinear slice, unit-tested) +
`viewer/slicePlane.ts` (three.js plane mesh, axis + position sliders,
|U| or Cp color, opacity, building-bbox interior transparent).
**Fact-check:** slice far from building shows |U| = U∞ uniform; slider
round-trip < 16 ms; Cp mode shows red windward / blue leeward; **values match
ParaView's slice of the same case** (point probe in GUI).

**S8 status: implemented + real-data fact-check passed.** `viewer/slice.ts`
(pure `sliceField`/`sliceNodeCoord`: trilinear node gather over the uniform
grid, exact-grid-node + midpoint interpolation, out-of-domain → `null`) and
`viewer/slicePlane.ts` (`buildSlicePlane` → THREE.Mesh: per-vertex
`vcolor`/`valpha` attributes, a small `ShaderMaterial` carrying a global
`uOpacity` uniform, `|U|` via the speed LUT or Cp via the RdBu LUT, and
alpha 0 on nodes strictly inside the building bbox so the solid shows
through) are wired into `main.ts` (axis x/y/z select, position slider scaled
to the axis domain and centered on the building, `|U|`/Cp mode select,
opacity slider; the mesh is rebuilt on each change). 5 slice unit tests pass
(exact node, midpoint, in-plane x-fastest layout, out-of-domain null, node
coord). `factcheck-s8.test.ts` runs the ACTUAL staged NPZ through the slice
(values recomputed under the S9 first-center grid convention — see S9 below):
upstream `y=+80` is uniform freestream (|U| 9.69–10.06, within 0.6 of
U∞=10.0), downstream `y=−30` shows the wake deficit (|U| 0.62–14.06 — core
well below freestream, corner jets above it, consistent with the
momentum-balance finding), a plane through the building `x=0` shows Cp
+1.908 / −0.787 (windward +, leeward −), and a full 96×96 horizontal slice
computes in ~2.0 ms (< 16 ms slider budget). `tsc` clean, `vite build`
compiles (25 modules); full suite 101 TS + 50 Python green. In-browser visual
confirm (slice on screen, slider round-trip, ParaView cross-check) pending
:5174.

### S9 — build + full pass
`npm run test:all` (TS + Python), `npm run build` → `public-site/` smoke via
`vite preview`, visual checklist (everything above in one case), then
**/code-review** and final commit.

**S9 status: build + full pass + code review done; committed in two parts.**
`npm run test:all` green (104 TS across 14 files, 52 Python). `npm run build`
→ `public-site/` (index.html + a ~607 kB JS bundle, plus the staged cache and
9 meshes); a static smoke test (an in-process HTTP server over the built dir —
`vite preview` backgrounds get killed in the sandbox) confirms every endpoint
200 — `/`, the JS bundle, `cache/manifest.json`, the tower `.npz` (10.3 MB) +
sidecar, and a mesh — the manifest resolves the tower case, and the sidecar's
forces block is intact (Cd 1.463, Fd 134 439 N, U∞ 10.0).

**Code review (Phase 1 viewer, `d943f9a..5892ba5`) found 8 issues; all fixed.**
The most important — **#1, the grid-origin convention** — the viewer sampled the
uniform grid on the *corner* convention (`center[i] = origin + (i+0.5)·spacing`),
but the pipeline writes `origin` as the **first voxel center**
(`center[i] = origin + i·spacing`; proven in `sample_grid.py grid_points` and
`postprocess_forces.py mn`). Every sample / metric coordinate was off by half a
spacing (~1.2 m on the tower) — hidden because the fact-check tolerances are
~1 % of the 115 m domain and the synthetic unit tests built fields at the same
wrong offset. Fixed in `geometry.ts sampleField`, `metrics.ts gridCoordArrays`,
and `slice.ts` (removed the stray `+0.5`), with unit tests pinning first-center
and the real-data fact-checks re-passing at the corrected values (quoted in the
S7/S8 notes above). Committed on its own as `5ded7c8`.

The other 7 (committed together with this note):
- **#2** `postprocess_forces.py`: grid geometry (origin/spacing/dims) was only
  derived inside the el=0 momentum-balance branch, so 16 of 24 pre-bake
  directions would get no `grid.json` → `run_case.sh` crash. Grid derivation now
  runs for every elevation; the momentum balance stays el=0-only.
- **#3** `convert_building_cfd.py`: the `--web` downsample resamples with
  `linspace(0, n−1, e−1)` (keeps first+last), so the resampled spacing is
  `a·(d−1)/(e−1)`, not `a·d/e`.
- **#4** `main.ts`: a slow earlier case fetch could clobber a newer case's scene
  after both `await`s. A load-generation counter (`myGen`/`current()`) now bails
  after each await and on a stale failure.
- **#5** `main.ts`: switching building disposed the geometry but not the per-mesh
  material; now disposed too.
- **#6** `stage_public.py`: one sidecar with a malformed `windDirection` (empty
  `az=`) raised in `float()` and aborted staging of *every* case.
  `_wind_component` now degrades to 0.0 (unit + end-to-end tested).
- **#7** `geometry.ts makeSeedPlane`: `(i/(n−1))` yielded NaN seeds for n=1. Now
  n=1 → the single center seed, n<1 → none (tested).
- **#8** `main.ts`: the wind-indicator teardown hand-rolled a `traverse` dispose
  that duplicated the shared `disposeGroup` helper; now uses it.

**Open (manual, headless-invisible):** in-browser visual confirm on :5174 —
wind indicator (S6), force arrows + metrics-panel layout (S7), slice planes +
slider round-trip (S8) — and the ParaView cross-check. All headless-verified
logic (tsc, 104 TS + 52 Python, the real-data fact-checks, the static smoke) is
green; this is the on-screen / visual layer only.

## Verification (end-to-end, per user rule: fact-check every stage)

1. Per stage: `npx tsc --noEmit` + that stage's vitest file (S9: full suite).
2. `npm run dev` → :5174 → pick the tower case → visual checklist in each
   stage's **Fact-check** line.
3. S9: metrics panel == sidecar to 3 decimals; `npm run build` output
   contains staged cache + meshes; page loads the case from `public-site/`.

## Explicit non-goals this phase

Live direction controls (off-grid θ/φ — Phase 3), Cp-vertex PLY (needs
foamToVTK path), multiple pre-baked cases (Phase 2), accounts/billing (never).
