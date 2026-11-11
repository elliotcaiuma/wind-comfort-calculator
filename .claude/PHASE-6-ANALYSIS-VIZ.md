# Phase 6 — analysis & visualization: from comfort snapshots to engineering deliverables

**Status:** plan (research-grounded) · **Date:** 2026-11-08

**Provenance:** compiled from the 2026-11-08 wind-tunnel + CFD-post-processing research
(three passes — physical wind-tunnel practice, CFD post-processing tools, meshing-viz +
real-time) and a mapping of our own solve pipeline. **Companion to
`PHASE-3B-4-PLAN.md`** — that plan is the *interactive-geometry* axis (an AI surrogate that
places/moves an obstacle); this one is the *analysis-depth* axis (turn the fields we already
solve into the actual engineering deliverables). They are **orthogonal and independent** — this
plan ships without Phase 4, and Phase 4 ships without this.

The requirements tick-habit applies: a **✅ at the right** of a line means it has landed +
live-verified on :5174.

---

## 0. Where we are — the one-line gap

Today the Viewer shows **snapshots**: one comfort category (most-restrictive-not-exceeded,
at one point), a single Cd, a Cp at a probed point, a convergence plot. A real
**pedestrian-wind study** (Blocken 2016; Hågbo & Giljarhus 2022 — the latter is OpenFOAM RANS,
the same stack as us) delivers **maps and distributions**: comfort at pedestrian + rooftop
level expressed as **% time exceeded / hours per year** over a **wind rose × speed distribution
× gust factor**, a directional-sweep dashboard, surface Cp, and rich flow visualization. The
gap is **not** more solver power — the sweep already solves the per-direction × per-speed
fields — it is **post-processing + visualization** of fields we already have. That is what this
phase is.

## 0b. How real wind tunnels & CFD tools operate (condensed research)

**A real study combines three inputs:** (1) site meteorology — a wind rose (12–16 sectors) +
a speed distribution (Weibull) at a 10 m open-terrain reference; (2) an aerodynamic field —
the amplification `K = U/U₀` at each point, **for each direction** (tunnel turntable or a CFD
directional sweep); (3) a comfort criterion — a threshold speed + a maximum **exceedance
probability**.

**Gold-standard deliverables:**
- **Comfort maps** at pedestrian (~1.75 m AGL) and **rooftop** level, in **% time exceeded /
  hours per year** (never a single wind speed).
- **Criteria tables** (threshold + max % exceeded): **Lawson 5%** (sitting 2.5 / standing 4.0 /
  strolling 6.0 / fast-walking 8.0 / uncomfortable 10.0 m/s — *what we already use as a
  snapshot*); **AIJ 95%** (2.5 / 5.0 / 6.5 / 7.5); **Melbourne** (gust-based `U + 3.5σᵤ`);
  **Dutch NEN 8100**; a **safety/danger line** (~15 m/s @ 0.05%).
- **Gust vs mean:** effective speed `Uₑ = U + k·σᵤ`, peak factor `k ≈ 0–3.5`.
- **Directional sweep:** 12–16 sectors standard, 32 fine; **16 directions ≈ 96% of a
  64-direction map's area** (Hågbo & Giljarhus 2022) — a coarse sweep is defensible.
- **Two-stage method:** (a) area maps to find windy zones → (b) point anemometry at the
  critical spots.
- **Physical-tunnel evidence of flow physics:** tufts (direction + reattachment), sand-erosion
  (speed), smoke/PIV (vortices) — the *reason* we want streaks / vorticity viz.

**What the real-time / digital-twin tools show live** (our benchmark):
- **RTWT** (the blueprint this project ports): flow traces, **streamlines + animated-streaks
  toggle**, **volume-rendered |U|/pressure**, slice, **two-combo difference view**, a
  velocity/θ/φ slider. (RTWT's "real-time" = AI-surrogate inference, not a live CFD loop —
  that is Phase 4's axis.)
- **ParaView** (the post-processing reference): slice/contour, vector glyphs, streamlines,
  isosurfaces, Q / λ₂, warp-by-vector.
- **SimScale** (the in-browser subset): surface contours, vectors over cut planes, particle
  traces, probe points, force charts.

## 1. Our backend reality (grounds every effort estimate)

Mapped from the pipeline (re-verify before relying):

| Fact | Consequence |
|---|---|
| Solved in the case time dir: **U, p, k, ω, νₜ**. Exported to the viewer grid (`scripts/sample_grid.py`): **U + p only**. | k / ω are **already computed** — adding them to the grid is a small `sample_grid.py` change (**[field]**), **no re-solve**. |
| **No velocity gradients** anywhere. | Q-criterion / vorticity / wall-shear need a **finite-difference `grad(U)`** step — cheap numpy on the already-sampled grid (**[field/step]**). |
| **No boundary layers** (wall functions; `addLayers false`). | There is no y⁺ / BL to visualize. Mesh viz shows **refinement levels**, not a BL. |
| **Mesh = 3 clean refinement levels:** base 2 m hex → wake box 1 m (`refinementRegions`) → surface 0.25 m (`refinementSurfaces`); `maxGlobalCells 3 M` (the run-engine cap). | Mesh preview can be **color-coded by level** — clean, not noisy. Full `polyMesh` topology is readable at post-process time. |
| **`checkMesh` already runs**; `scripts/check_mesh.py` parses it into `mesh_quality.json` → sidecar → manifest → metrics panel. | Mesh-quality / cell-budget chips are mostly **surfacing data we already have** (**[have/step]**). |
| Forces: `forceCoeffs` → `coefficient.dat` → Cd / Cl / moments (`postprocess_forces.py`). **Per-surface Cp is not sampled** (a "deferred" note in `controlDict`). | Global Cd/Cl exist; **surface Cp** is a small new sampler (**[field/step]**). |
| The sweep already produces **per-direction × per-speed** solved fields, keyed per combo. | The **comfort map is post-processing over data that already exists** (**[have]**) — why it is the headline. |

**WebGL scale limits (honest):** mesh-line draw is ~1 px everywhere (no true line width); a
comfortable budget is ~1–3 M visible line-vertices, so **draw edges up to ~300–500k cells**
(Coarse/Medium) and fall back to a **refinement/quality heatmap** beyond. Mesh export ≈
144 B/cell → 100k cells ≈ 15 MB, 1 M ≈ 144 MB (so LOD + heatmap are required, not optional).
Volume rendering should run on a **≤ 256³ downsample** (our grid is 96×96×64 ≈ 590k voxels —
already within budget).

## 2. The feature menu

Legend — backend class: **[have]** = pure client-side, data already exported · **[field]** =
add a field to `sample_grid.py` / one small post step (**no re-solve**) · **[step]** = new
post-processing / export step · **[big]** = substantial new rendering or compute. Every line is
tick-ready (add ✅ at the right when it lands + live-verifies).

### Tier A — the engineering deliverable (highest value, data we already have)

- **A1. % time-exceeded comfort map — ground plane.** Color the ~1.75 m plane by **hours/yr
  (or % exceeded)** for a chosen criterion. The per-cell exceedance is computed **over the
  actually-solved (direction, speed) set, weighted by the wind rose × a Weibull speed
  distribution** — Σ over direction×class of `P(dir)·P(class)·[U > threshold]` (the Hågbo
  form). A **criteria legend** (Lawson 5% default; AIJ 95% / Melbourne / NEN 8100 / safety
  selectable). A sparse sweep → a coarse map, honestly flagged (§6). Seam: the integral +
  criteria tables are a **pure `data/metrics.ts` seam (TDD first)**; the rose a small store;
  the color-mapped ground plane a new `viewer/` module over the existing color LUT +
  `foamToThree`; menu entry in `ui/controls.ts`, state in `ui/displayConfig.ts`. ← **the
  headline.** **[have + a wind-rose input]**
- **A2. Wind-rose / climate input.** A named-city picker (a handful of built-in roses) **or**
  paste/CSV a 16-sector rose + a Weibull `k`/`A`. Stored per workbench. **[step]** (small data
  file + picker)
- **A3. Rooftop-deck comfort.** The same comfort logic on a preset plane just above the roof —
  a standard deliverable, nearly free once A1 exists (reuse the self-defined-plane mechanism +
  the A1 math). **[have]**
- **A4. Ground-plane comfort map — single condition (first cut of A1).** Color the 1.75 m
  plane by our *existing* Lawson category for one wind — **no wind rose needed**. The
  buildable-now first step that proves the color-mapped-plane rendering path before A1's
  integral. **[have]**
- **A5. Directional-sweep dashboard.** A 16-sector compass of max-K (or max speed) per sector +
  the combined exceedance — the classic consultant presentation figure. Post-processing over
  the stored per-direction combos. **[have]**

### Tier B — trust the mesh + solver (the "how is this computed" ask)

- **B1. Mesh preview.** Two layers (the *explicit user ask* "show how the object is meshed"):
  - **B1a — predicted refinement preview (SETUP, done 2026-11-08).** Client-side, no solve:
    the SETUP 3D preview draws the 3-zone structure `make_case.py` will generate — an amber
    **wake box** (placed bbox ± `WAKE_MARGIN_FACTOR` × the object dim, clamped to the domain) nested inside the blue
    domain box around the object — + a per-zone **cell-size readout** (base / wake / surface,
    m) beside the existing `~N cells` estimate. A "Mesh preview" toggle (session, on by
    default) shows/hides the box; it's the pre-solve analogue of the estimate. Seam:
    `data/meshPreview.ts` (`wakeBoxOf` — the box's POSITION; the cell SIZES reuse the
    calibrated `meshEstimate.meshCellBreakdown` directly, so the readout and the `~N cells`
    total can't drift) → `ui/preview.ts` (`setMeshPreview` + amber `Box3Helper`) →
    `ui/workbench.ts` (Mesh-section toggle + `.wb-meshplan` readout). **[done]**
  - **B1b — actual solved-mesh viz (Viewer, future).** A post step emits per-cell **center +
    refinement level** (+ optional skewness proxy) + an **edge list**; drawn as **one
    `LineSegments` call color-coded by level** (coarse → fine), with **LOD** + a
    **refinement/quality heatmap** past ~300–500k cells. The predicted preview (B1a) shows the
    *recipe*; this shows the *result* — *why* a job is 3 M cells vs 300k. (No BL layer — we
    use wall functions; say so.) Seam: `postprocess_mesh.py` → a new manifest block (type in
    `data/cases.ts`) → `viewer/meshViz.ts` (P: the level-coloring + LOD math) → menu entry.
    **[step]**
- **B2. Mesh-quality + cell-budget chips.** Max/mean **skewness, non-orthogonality, openness,
  aspect ratio** + **cells per refinement level**. `checkMesh` / `check_mesh.py` already
  produce this — surface it better (a per-level breakdown, not just the summary already in the
  metrics panel). **[have/step]**
- **B3. TKE / gust view.** Add **k** (and ω) to `sample_grid.py`; show **σᵤ ≈ √k** and
  **Uₑ = U + k_gust·σᵤ** as a view (a color field / a per-point readout), enabling
  **Melbourne-style gust criteria** and the physical gust-vs-mean story. **[field]**
- **B4. Vorticity |ω| + Q-criterion.** Finite-difference `grad(U)` on the sampled grid (cheap
  numpy); render **|ω|** on a slice first (easy), a **Q-isosurface** (marching cubes) later.
  Visualizes wake vortices / vortex shedding. **[field + step]**

### Tier C — CFD post-processing depth (the tool-parity layer)

- **C1. Surface Cp map on the building.** A small surface sampler (Cp at the PLY vertices,
  `p_ref` = field mean) → color the mesh by Cp. Roof-edge suction + per-facade pressure —
  standard in every tunnel report. **[field/step]**
- **C2. Probe-line |U|-vs-height profiles.** The classic upwind-vs-wake figure: a few vertical
  probe lines, sample |U| along each, plot |U| vs height. Pure seam `data/profiles.ts`
  (`probeProfiles` / `wakeProbeLayout` / `sampleProbeLines` over the trilinear `sampleField` +
  `flowDirection`) + a persistent aside canvas `ui/profileChart.ts` (single-hue sequential
  ramp by downwind station, dashed U∞ reference, legend, hover tooltip). Stations at
  −1H / 0H / +1H / +4H downwind of the building's crosswind centre; the z-window is clamped to
  the field's sampleable box. A new canvas (not the log-y convergence chart, which is
  iteration-bound and the wrong axes for this figure). **[have] ✅**
- **C3. Scalar-contour flow plane.** Texture the existing **self-defined plane** by |U| (or a
  component) instead of vectors only. Reuses `ui/flowPlane.ts` + the color LUT. **[have]** ✅ (2026-11-10)
  Additive **"Contour plane"** toggle (`.tgl`, off by default, hidden on "3d"): a semi-transparent
  vertex-colored quad grid on the active plane, textured by **|U|** through the SAME speed LUT the
  legend + quiver use (`slVMax` = U∞) so the on-plane color can't drift from the colorbar. Pure seam
  `viewer/planeScalar.ts` (`planeScalarGrid` regular vertex grid, trilinear `sampleField`, spanning the
  ROI's in-plane footprint via the shared `planeBasis`/`planeExtent` + the thin three.js
  `buildScalarPlaneMesh`); `main.ts` `rebuildContour` draws it on the SAME physical plane the flow
  does — the custom plane itself, or (for the XY/YZ/XZ presets) the flow's **snapped** voxel layer, so
  it never sits half a voxel off the vectors. **|U| only** (the "(or a component)" selector is a
  follow-up); all non-"3d" plane kinds via the shared `resolveFlowPlane` seam.
- **C4. Lagrangian particle tracing.** Seed points advected client-side by trilinear-U (RK
  stepping — the same integrator as streamlines) — shows debris/dust through corner jets.
  **[have]** ✅ (2026-11-10)
  A **"Particles"** `.tgl` (off by default) in the Flow section — a `THREE.Points` of dust, a
  **volume effect** (shown in every plane mode incl. "3d", unlike the C3 contour). Count tracks the
  density sub-control; seeded inside the ROI, reseeded out-of-domain / aged-out / slow-in-solid
  (velocity-aware hole rule). Pure seam `viewer/particles.ts` (`stepParticle` RK2-midpoint
  time-parameterized advection — the streamline integrator family; `makeParticles` /
  `advanceParticles`) + thin `viewer/particlesScene.ts`; `main.ts` `rebuildParticles` (mirrors
  `rebuildContour`) + `stepParticlesFrame` (clamped real-time dt). Colored by the SAME
  `speedLut` + `flowEmphasis` the streamlines bake, so the dust reads like the lines.
- **C5. Animated streaks on streamlines.** Time-offset seed + head fade — a cheap shader,
  straight from RTWT, big "alive" feel. **[have]**
- **C6. Two-combo difference view.** Signed-difference **|U|** (or Cp) of two combos (air vs
  water, fine vs coarse) — the RTWT "comparison view"; data exists per combo. **[have]**
- **C7. Volume rendering of |U|.** Raymarched density on the grid (already ≤ 256³), fullscreen
  shader. The strongest "wow"; desktop-GPU-bound, degrade gracefully. **[big]**
- **C8. Velocity / θ / φ quick-scrub chips.** One-tap **`.seg` chip groups** (Speed / φ / θ) in the
  Viewer's solved-mode top bar jump between the object's already-solved combos — one chip per solved
  value, the on-screen one highlighted; a click keeps the other two axes where still solved else
  cascades down via the pure **`resolveScrub`** seam (in `galleryCard.ts`) and loads that job's field
  immediately. Reuses the `solvedVariations` bridge + `speedsOf`/`azimuthsOf`/`elevationsOf` cascade
  (no drift vs the gallery hover panel) and the §3a segmented primitive (no new shape). ✅ (2026-11-10)
- **C9. "What a wind tunnel does" explainer.** Animated tuft lines on the pedestrian plane + a
  short panel (spire/trips, Froude vs Reynolds, why full-scale CFD skips model similarity, the
  honest RANS-sheltered caveat). Low effort, high trust-building. **[have + copy]**

### Skip / out of scope (honest)

- **Warp-by-vector** — gimmicky for comfort.
- **Wall shear stress** — low value for pedestrian comfort; needs wall gradients.
- **|U|/Q isosurfaces as a primary feature** — marching-cubes effort for medium-low value (Q
  stays as the later half of B4).
- **"TUL" pressure-film term** — not a standard technique (the real family is PSP/PSF); dropped.

## 3. Recommended phasing (build order + ship criteria)

Three waves, each a set of house-loop stages (implement → fact-check **:5174** →
`/code-review` Standards + Spec → commit → push). Order is by (value ÷ effort) × (data
readiness).

### Wave 1 — "Comfort maps" (the deliverable) — do first

The single highest-leverage work: it turns the product from "shows a comfort number" into
"delivers the engineering result."

1. **A4** single-condition ground-plane comfort map — proves the color-mapped 1.75 m plane
   rendering path. *Ship:* a solved case shows a ground comfort map in the Viewer, colorbar +
   Lawson category legend, toggle in Display ▾.
2. **A2** wind-rose / climate input (built-in cities + CSV paste). *Ship:* pick a city → the
   rose drives the next step.
3. **A1** % time-exceeded / hours-per-year integral + **A3** rooftop-deck + **A5** directional
   dashboard. *Ship:* a comfort map in **hrs/yr** over the chosen rose, with a selectable
   criteria table (Lawson / AIJ / Melbourne / NEN 8100 / safety), a rooftop plane, and a
   16-sector compass.

**Note:** A1's math (the exceedance integral, the Weibull speed-class weights, the criteria
tables) is a **pure `data/metrics.ts` seam — TDD it first** with a known rose + a synthetic
field, before any rendering.

### Wave 2 — "Trust the mesh + solver"

Directly answers the explicit "how is the object meshed / why this cost" ask and adds the
missing gust physics. **B1a (the SETUP predicted-refinement preview) is done (2026-11-08)** —
Wave 2 adds the actual-mesh view + the solver physics.

1. **B1b** actual solved-mesh viz (LOD lines + heatmap fallback). *Ship:* a solved case can
   show its *snapped* mesh color-coded by refinement level; stays smooth to ~300–500k cells,
   heatmap beyond; an honest "wall functions, no BL" note. *(needs `postprocess_mesh.py`.)*
2. **B2** mesh-quality + cell-budget chips (surface existing data first). *Ship:* a per-level
   cell breakdown + skewness / non-ortho in the metrics panel.
3. **B3** TKE / gust field (add k/ω to `sample_grid.py`). *Ship:* a σᵤ / Uₑ view; enables a
   Melbourne gust-criteria toggle on the comfort map.
4. **B4** vorticity / Q (finite-diff `grad(U)`; slice first, isosurface later).

### Wave 3 — "CFD depth" (tool parity)

The polish that makes it feel like ParaView-in-a-browser. Order within the wave is flexible;
all are **[have]** except C1.

C2 probe-lines · C3 scalar-contour plane · C4 particles · C5 streaks · C6 difference view ·
C7 volume (the showcase, last) · C8 quick-scrub · C1 surface Cp (needs the small sampler) ·
C9 explainer.

### Relationship to Phase 4 (AI surrogate)

Orthogonal. **Wave 1 (comfort maps) is the more important near-term product** — it makes a
*fixed-solve* tool credible to an engineer with no new model. Phase 4's surrogate is about
**interactive geometry** (place/move an obstacle). They can proceed in parallel; Phase 6 does
**not** block Phase 4, and vice-versa. If only one line of work continues, the research says
**start Phase 6 Wave 1, not Phase 4** — the solve-budget decision that gates Phase 4 is still
open, and the comfort map needs no new compute.

## 4. Data / pipeline prerequisites (ordered)

The concrete backend changes, in dependency order. Each follows the existing **change guide**
(write it in a `scripts/` step · type it in `data/cases.ts` · render it in
`ui/metricsPanel.ts` or the relevant `viewer/` module); the manifest stays
**pipeline-owned** (only `stage_public.py` writes it; a new optional block means the viewer
omits the section when absent — never blanks).

1. **Wind-rose dataset** — a small JSON of ~5–10 named cities (16-sector direction
   probabilities + Weibull `k`/`A`), built-in; CSV paste as an alternative. *(No solver change.
   Unlocks A1/A2.)* ✅ **done 2026-11-09** — **built-in list only** (CSV/JSON import deferred to a
   follow-up, §5): `data/windRose.ts` (pure — `WIND_ROSES`, 10 cities, 16-sector UNNORMALISED
   direction-frequency weights + Weibull `k`/`A`; the seams A1/A2 sample: `probabilities` /
   `dominantSector` / `sectorCenterAzimuth` / `normalizeSectors` / `windRoseByName`) + the Viewer's
   **Wind climate** section (`ui/windRose.ts` `mountWindClimate` — a persistent aside block: a city
   `<select>` + a single-hue 16-sector **polar wind-rose** (SVG) + a Weibull k/A + dominant readout;
   UI-GUIDE §3l). The datasets are **approximate** demo profiles — the section caption says so.
2. **`scripts/sample_grid.py`** — also sample **k** (and ω) alongside U/p. Small; re-run on
   existing cases or at the next solve. *(Unlocks B3.)* ✅ **done 2026-11-09** — k/ω
   **threaded end-to-end as NON-keying `.npz` arrays** (the cache key stays on the fixed
   3-name output set, so existing entries need no re-solve / re-key): `sample_grid.py`
   writes `grid_k.csv`/`grid_omega.csv` only when the case has k/ω (reuses `_read_field`
   + `sample_values`); `convert_building_cfd.py` `TURB_OUTPUTS` (optional `--k-csv`/
   `--omega-csv`, resampled in the `--web` path, listed in the sidecar `requested_outputs`);
   `run_case.sh` appends the args when the CSVs exist; `data/npz.ts` `CaseNpz.k?`/`omega?`
   (read only when present — `undefined`, never zero-filled, so B3 distinguishes "no data"
   from "zero TKE"). The **render is B3's** — this seam stops at `CaseNpz`. No demo case
   carries k/ω yet, so the live field appears at the next k-ω solve.
3. **`postprocess_mesh.py`** (new) — read `polyMesh` (`points` / `faces` / `owner` /
   `neighbour` + the `checkMesh` level info), emit a compact **per-cell center + level + edge
   list** (+ optional skewness) as a new manifest block, gated by a cell-count LOD (skip the
   edge list past the heatmap threshold). *(Unlocks B1b — the actual-mesh view; B1a's
   predicted preview is already built client-side, no post step.)*
4. **Surface Cp sampler** — a small step (or reuse `forceCoeffs` / `sample` on the wall
   patches) → Cp at the PLY vertices. *(Unlocks C1. Resolves the `controlDict`'s "deferred"
   surface sampling.)*
5. **`grad(U)` finite-difference** — on the already-sampled grid (numpy), for vorticity / Q.
   *(Unlocks B4.)*

## 5. Open decisions

- [x] **Wind-rose source** — **built-in city list only** (shipped §4.1, 2026-11-09); full
      CSV/JSON import is the deferred follow-up.
- [ ] **Default criteria** — Lawson 5% is our current snapshot; default the map to **Lawson**
      (consistency) or **AIJ 95%** (more common in practice), always showing the others on
      demand?
- [ ] **Melbourne gust factor** — use the canonical `U + 3.5σᵤ`, only once B3's k is available?
      (Until then the comfort map is **mean-speed**, stated honestly.)
- [ ] **Mesh-viz LOD threshold** — confirm the ~300–500k edge-list ceiling on the actual GPU
      (fact-check on :5174, not assumed).
- [ ] **Isosurface scope** — is a Q / |ω| isosurface (marching cubes) in Wave 2, or is the
      slice rendering enough for now?
- [ ] **Volume rendering (C7)** — desktop-only with a graceful 2-D fallback, or a lighter
      always-on mode?

## 6. Honest caveats to carry in the UI

- **RANS (steady k-ω SST) underpredicts sheltered-zone speeds** (up to ~5×, Mittal 2018).
  Accepted practice for comfort maps, but a one-line note near the comfort map keeps the
  credibility honest — doubly so given our **no-boundary-layer** wall-function mesh.
- **The solver still solves standard air** (the fluid ρ/μ is recorded/displayed but not yet
  wired into `make_case.py`) — so B3's TKE / gust view is **air-based** until the flagged
  fluid-wiring follow-up lands.
- **The comfort map is only as good as the sweep coverage** — a 16-sector × few-speed sweep is
  defensible (≈ 96% of a finer map's area) but must be *stated*; a sparse sweep (few
  directions) shows an honest "coarse sweep" flag on the map.
- A few research items were **unverified** (Ansys Fluent detail is login-gated; "TUL" is not a
  standard term). They are excluded from this plan, not silently assumed.

## 7. Why this order

**Deliverable first, trust second, depth third.** The comfort map (Wave 1) is the thing that
separates "a viewer" from "a wind-comfort tool," and it costs no new compute — the fields
exist. The mesh/solver trust layer (Wave 2) answers the explicit "how is this computed" ask and
adds the missing gust physics. The tool-parity depth (Wave 3) is polish that compounds the
demo's "wow" and credibility. Everything is grounded in *fields we already solve or can cheaply
sample*, so the phase is bounded and honest — no new solver, no GPU, no surrogate.

---

### Research sources (for the record)

Blocken 2016 / 2013 (pedestrian-wind CFD review); Hågbo & Giljarhus 2022 (OpenFOAM RANS
comfort maps, 16-vs-64 direction); Marabout 2019; Mittal 2018 (RANS sheltered-zone bias);
Settles 1982 (tunnel measurement); Tominaga 2008; Arinami 2024. Tool references: NVIDIA RTWT
(blueprint), ParaView docs, SimScale in-browser post-processing. (Some targets — Ansys
Fluent/CFX help, a few facility pages — were unreachable during the research pass and are
marked unverified rather than padded.)
