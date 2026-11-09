# Final plan — finish live solve → real-time AI surrogate

**Status:** plan · **Date:** 2026-11-02

This is the single organized plan for what remains: **finish Phase 3B** (make the
browser's Solve button run a real OpenFOAM solve and show the result) and then
**Phase 4** (a learned surrogate so an obstacle can be placed/moved and the flow
updates ~instantly). It consolidates `archive/PHASE-3B-LIVE-SOLVE.md` (Stage 5/6 detail) and
the former `PHASE-4-AI-SURROGATE.md` (now §2 below), so there is one document from
"now" to "shipped".

> **Companion axis:** `PHASE-6-ANALYSIS-VIZ.md` is the *analysis-depth* roadmap — turn the
> solved fields into the real wind-comfort deliverables (comfort maps, mesh preview, gust, CFD
> post-processing). This doc is the *interactive-geometry* axis (the AI surrogate). They are
> **independent** — either can ship without the other.

---

## 0. Roadmap at a glance

| # | Work | Depends on | Ship criterion |
|---|---|---|---|
| **3B‑5** | Frontend hand-off (Vite proxy, full-config POST, honest blocking, residual clamp) | the real solve server (done, `4a2eff7`) | clicking Solve runs a **real** solve and streams real residuals |
| **3B‑6** | Load the solved field into the Viewer | 3B‑5 | an uploaded object renders its own solved streamlines/forces/comfort |
| **4‑0** | Obstacle in the pipeline (second `snappyHexMesh` surface) | 3B complete | an obstacle upstream of the tower adds drag / shades it sensibly |
| **4‑1** | Dataset (LHS sampler → ~500–1000 solves → memmap) | 4‑0 | a versioned training set with a metadata table |
| **4‑2** | Model (smoke test → SDF-conditioned U‑Net → accuracy gates) | 4‑1 | held-out Cd within ±10%, wake RMS ~15% |
| **4‑3** | Inference + viewer ("place obstacle" swaps the field) | 4‑2 | a drop/rotate obstacle refreshes the field in ~100 ms |

Phase 4 is gated on the **solve budget** (the honest "is a multi-day CPU dataset
acceptable" question — §2.4), *not* on model risk; that is the single decision to
make before any Stage‑0 work.

---

## 1. Finish Phase 3B — the real solve, end to end

The server half is built and verified (`c188c9d`→`4a2eff7`); the browser still talks
to the dev mock. Full detail (exact contracts, file-by-file) lives in
`archive/PHASE-3B-LIVE-SOLVE.md`; this section is the plan, condensed.

**The seam that makes this safe:** the SSE contract (`app/src/solve/contract.ts`,
byte-mirrored in `server/lib/contract.js`). The mock and the real runner are two
adapters behind it; the solve UI is unchanged across the swap.

### 1.1 Stage 5 — frontend hand-off (one commit, four changes)

1. **Vite proxy + drop the mock.** In `app/vite.config.ts`, delete `solveMockServer()`
   and add `server.proxy: { "/api": { target: "http://foam:3000", changeOrigin: true } }`.
   `foam` resolves only inside the `viewer` container; a solve with `foam` down fails
   cleanly through the existing status line.
2. **Full config POST.** The Setup Solve handler (`app/src/ui/setup.ts:564`) currently
   POSTs `{ iters }`. Change it to POST `{ ply, config }`: fetch the object's PLY bytes
   from the IndexedDB store, base64-encode (chunked `btoa`), and send the full
   `BakeConfig`. Extract `plyBytesToBase64` as a pure seam.
3. **Honest blocking.** Add a pure `unsupportedSolveReason(config)` (client mirror of
   `server/lib/makeArgs.js` `unsupportedReason`) and disable Solve with the one-line
   reason when `ground !== true` / `turbulenceModel !== "kOmegaSST"` /
   `boundaryLayer !== true`. **Asymmetric domain offsets are *supported*** (Stage 3
   added `--domain-offsets`) — not blocked.
4. **`residualToY` clamp.** Real `simpleFoam` prints `Initial residual = 0` on a
   converged equation; `Math.log10(0)` → `-Infinity` corrupts the plot. Clamp to
   `Math.max(residual, 1e-12)` before the log.

### 1.2 Stage 6 — load the solved field into the Viewer

The solve writes `<key>.npz` + `.json` (same format the pre-baked viewer loads), but
nothing renders it. Recommended: serve the result per-job —
`GET /api/jobs/:id/result` → `{ cacheKey, npzUrl, jsonUrl }` (the server tails
`run_case.sh`'s `done: cache key <KEY>` line) — and add a `loadField(url)` seam in
`main.ts` so an uploaded object's freshly-solved field renders through the *same*
streamlines/forces/comfort path as a baked case. This sidesteps the §6b cache-key
collision (scale/flip/domain/mesh aren't in the key) by keying on `jobId`, not the
16-hex key.

---

## 2. Phase 4 — real-time AI surrogate (design + data plan)

> **Status:** proposal. This maps the data-generation + model plan for "a user places
> an object and can move/rotate it, and the field updates ~instantly." It is the
> concrete follow-on to Phase 3B and exists to gate the next step before any training
> work starts.

### 2.1 Context — why a surrogate

The product today is a **pre-baked cache** (fixed cases sampled onto a grid). That can
*never* do "arbitrary object, placed and rotated live" — a lookup table has no axis for
it, and true Navier–Stokes is minutes–hours per case, not 16 ms/frame. The only route
is a **learned surrogate**: train a network to go `(wind, obstacle geometry/pose) →
(u,v,w,p)`, then infer in milliseconds. This is the single strongest on-brand project —
literally the *real-time AI × CFD digital twin* intersection the positioning claims —
and a better recruiting artifact than a pre-baked demo.

This plan is deliberately scoped to the **hardest honest question first — the data** —
because that number (how many solves, at what distribution/resolution) dictates
everything downstream.

### 2.2 What "real-time" means (scope decision)

| Target | Latency | Feasibility |
|---|---|---|
| **Quasi-static "place → update"** | ~100 ms after drop | achievable — fast surrogate inference |
| Smooth 30 fps drag | <16 ms/frame | same model; single-digit-ms inference, generalization gap shows hardest |

**v1 = quasi-static.** Drop/rotate an obstacle, the field refreshes in ~100 ms; no
continuous-drag physics. **Obstacle family = one or two rigid primitives** (cylinder,
box) — arbitrary user-drawn geometry is a later SDF-conditioning extension, not v1.

### 2.3 The hard problem — geometry changes the mesh

The 8-azimuth pre-bake is cheap because it reuses **one mesh** and only rotates the
wind. "Place an object" changes the **geometry** → a fresh `snappyHexMesh` per training
sample. This — not model training — is the real cost and risk, so it is **Stage 0**. The
pipeline already does most of it: `make_case.py` snaps a PLY → STL and names multiple
wall patches (`--wall-patches bldg1 bldg2 …`). The extension is a second STL (the
obstacle, transformed by pose) snapped as its own patch — no new mesher.

### 2.4 Data-generation plan (the concrete fork)

**Grounding numbers** (from `data/building_cache/*.json`): domain ≈ 230×220×150 m,
grid 96×96×64 = 589 824 voxels (~2.3 m), mesh ≈ 1.3 M cells (snappy), `simpleFoam`
k-ω SST 1500 iters / 16 procs, outputs `velocity (N,3)` + `pressure` +
`velocity_magnitude` float32. Accuracy reference already in the sidecar (forceCoeffs,
per-patch forces, `momentum_balance` — whose honest `passed:false` culture carries into
the surrogate).

**Pose distribution** — Latin-hypercube (space-filling) over the pose space, so the
count is a dial, not a combinatorial blow-up:

| Knob | Range / proposal |
|---|---|
| Shape | cylinder, box (2) |
| Position | 2-D grid upstream + beside the tower (bias *upstream and around*, where the interaction is interesting — wake obstacles are dominated by the tower's wake) |
| Rotation | 0–90° (box); cylinder rotation-symmetric except axis tilt |
| Size | 0.5–1.5× the tower width (a *perturbation*, not a wall) |
| Wind | hold to a few (2 speeds × 2 azimuths) — the wind axis is *not* the v1 generalization target |

**Solve budget (honest estimate):** ~1.3 M cells / 1500 iters / 16 procs ≈ tens of
minutes per case. A credible first dataset is **~500–1000 cases** = multi-day CPU
compute (a weekend locally, or a short cloud CPU burst). **This is the line-item to
sanity-check before anything else** — if too much, cut the pose space *before* cutting
accuracy.

**Field resolution:** train on the full 96×96×64 grid (~9.4 MB fp32/sample); a 3-D U-Net
at this res with batch 1–2 fits 8–16 GB VRAM. Downsample to 48×48×32 for the first
plumbing test only.

**Dataset format:** float16 memmap (or NPZ-per-case, mirroring the cache layout) + a
`(shape, pos, rot, size, az, speed) → key` metadata table. Conditioning input = the
obstacle **SDF sampled on the same grid** (analytic for box/cylinder) + the wind vector
as a constant channel.

### 2.5 Model (start smallest)

1. **Plumbing smoke test** — a tiny FNO / 3-D U-Net mapping `(az, speed) → (u,v,w,p)`
   on the 24 existing cases. Not expected to generalize (24 is nothing); it validates
   the data→model→loss→eval plumbing cheaply.
2. **The real model** — an **SDF-conditioned 3-D U-Net** (or FNO): obstacle SDF + wind +
   (constant) building SDF → `(u,v,w,p)`. Rotation = a rotated SDF (no architecture
   change, only data coverage).
3. **Physics loss (later)** — divergence/incompressibility penalty, only after a plain
   supervised model works.

Tooling: PyTorch on the local RTX 4060; export ONNX/TorchScript for viewer inference.

### 2.6 Accuracy gates (honest-claims — non-negotiable)

A visually-plausible field that is 20% off on Cp is a lie the moment a number is shown.
Gate on a **held-out pose split** (never seen in training):

- **Cd** within ±10% of OpenFOAM on held-out poses (the surrogate must reproduce
  *changes* caused by the obstacle, not just the bare tower).
- **Wake velocity profile** RMS error within ~15% on the sampled grid.
- **Lawson category** — the surrogate's pedestrian speed must not flip a comfort
  category vs OpenFOAM on more than a small fraction of probes.
- **Report error bars in the UI.** A surrogate is a *visualization aid*, not a
  replacement for real CFD on engineering decisions — say so.

---

## 3. Consolidated staging (house loop: pure seam → fact-check → `/code-review` → commit → push)

- **3B‑5** (one commit): Vite proxy + drop mock · `{ply,config}` POST ·
  `unsupportedSolveReason` + blocking · `residualToY` clamp. Node-test the pure seams;
  fact-check a real solve on :5174 with `foam` up.
- **3B‑6** (one commit): job-result route + Viewer field-load. Fact-check
  upload → Solve → done → solved field renders.
- **4‑0** — obstacle in the pipeline: second `snappyHexMesh` surface + wall patch.
  Verify mesh quality + forces.
- **4‑1** — dataset: parameterized batch runner (LHS sampler) → ~500–1000 solves →
  `sample_grid.py` → float16 memmap + metadata. The compute-heavy stage.
- **4‑2** — model: smoke test on 24 cases → SDF-conditioned U-Net → accuracy gates on
  the held-out split.
- **4‑3** — inference + viewer: export the model; a "place obstacle" control re-samples
  the SDF, runs inference, and swaps the field into the existing streamlines/vectors/
  metrics path (a new *field source*, not a new viewer).

---

## 4. Open decisions

- [ ] **Solve budget (the gating question)** — is ~500–1000 cases / a multi-day CPU job
      acceptable? Decides everything downstream.
- [ ] **Where compute runs** — local `foam` container vs a cloud CPU burst.
- [ ] **Obstacle family for v1** — cylinder-only first, or cylinder + box.
- [ ] **Inference location** — browser (WASM/ONNX, keeps the free-tier "static + no
      backend" posture) vs a small inference service.
- [ ] **Product feature vs research/capstone project** — changes accuracy rigor vs demo
      polish; a strong university-project story either way.
- [ ] **Stage 6 result transport** — `GET /api/jobs/:id/result` JSON (URLs) vs streaming
      the `.npz` inline; and whether the solved field persists (IndexedDB) or is
      ephemeral.

## 5. Out of scope (unchanged)

Free-air, k-ε, and boundary-layer-off solves (honestly blocked); the cache-key
extension for persistent uploaded-object rows; arbitrary (non-primitive) obstacle
geometry; continuous-drag physics; cloud hosting / multi-tenant; GPU acceleration of
the *solve* (CPU `simpleFoam` is fine — the GPU is for *training/inference*).

## 6. Why this order

Data first, model last, on purpose. Finish Phase 3B because it (a) makes the demo a
real shipped thing *now* and (b) its live-solve pipeline is exactly the batch runner
Stage 4‑1 needs — the surrogate's dataset is "Phase 3B solve, in a loop." A good
surrogate is 80% "broad, dense, honest training set" and 20% "which network," so the
plan front-loads the unglamorous compute because that is what actually decides whether
it ships.
