# Phase 7 — Mesh display: element size, build-mesh workflow, real mesh preview

This is the build/preview half of `.claude/PHASE-6-ANALYSIS-VIZ.md` B1 (mesh
trust). It turns meshing from an invisible solve sub-step into a first-class,
user-controlled step in the Workbench SETUP.

## Context

Today the SETUP "Mesh" section has two knobs — a Coarse/Medium/Fine seg-group (→
snappy `refinementSurfaces` level 2/3/4) and a Boundary-layer toggle — plus a
*predicted* readout (`base/wake/surface` cell sizes + `~N cells`) and a "Mesh
preview" that draws only an **amber wake box** (`preview.ts` `rebuildWakeBox`,
color `0xe8b45a`). There is no way to see the *actual* mesh, and every solve
silently rebuilds the mesh from scratch.

## What changes

- a clearly-labelled **Element size** control (background cell = % of object
  size), *separate* from Coarse/Medium/Fine (the surface-refinement level);
- a **Build Mesh** button running a real mesh-only job server-side with a progress
  bar, then showing the **actual refined surface wireframe + per-zone readout**;
- the amber wake box is **removed**;
- **mesh reuse**: building in SETUP is optional — if skipped, the mesh is built
  during SOLVING; if already built (or solved), that mesh is reused and generation
  is skipped;
- a new build **replaces** the previous one.

## Decisions (confirmed with user)

1. **Element size is a separate control** — "Element size" = background cell in
   metres (absolute; seeded at maxDim/20 per object); "Refinement"
   (Coarse/Medium/Fine) = surface-refinement level.
2. **Preview = surface wireframe + readout** (refined building surface + per-zone
   cell sizes / total / quality). No full cell-lattice in this cut.
3. **Meshing methods = deferred.** One method now ("snappyHexMesh (refined)"); a
   method dropdown is a stubbed follow-up.

## Approach

**Element size.** New `BakeConfig.elementSize: number` — the background cell in
**metres** (absolute, seeded at `maxDim/20` per object; a metre slider, not a
percentage). `base = elementSize` replaces the fixed `/20` in *both*
`meshEstimate.ts` and `make_case.py`. Coarse/Medium/Fine is untouched.

**Mesh-only job.** A `mode: "mesh" | "solve"` field on the POST. `mode:"mesh"` runs
`run_case.sh --mesh-only` (stop after `make_case.py --finalise`), then a new
`scripts/postprocess_mesh.py` extracts the **refined building surface** (the `bldg`
patch) into a triangulated PLY + stats from `mesh_quality.json`. `done` returns
`{ mesh: {key, cells, quality…}, surface }`.

**Mesh cache + reuse.** The server hashes the *mesh-relevant* config subset (PLY +
scale/flip/ground/floatHeight/domainMult/domainInc/elementSize/meshRefinement/
boundaryLayer — **not** wind/sweep/iterations/fluid) into a `meshKey`. Every mesh
built is cached at `CASES_ROOT/meshcache/<meshKey>/`; a solve whose config matches a
cached key passes `--mesh-from <dir>` and skips meshing.

**Client state.** New IndexedDB `meshStore` (keyed by `objectId`) holds
`{ meshKey, builtFor, cells, quality, surface, builtAt }`. Solve sends `meshKey` only
when the current config still equals `builtFor`.

## Stages (house loop each: implement → tsc/eslint/vitest → :5174 → /code-review → commit+push)

- [x] **S1 — Element size config** (frontend + estimate + backend)
- [x] **S2 — Mesh-only job + surface extraction + mesh cache** (backend)
- [x] **S3 — Build Mesh button + progress + wireframe preview + remove amber box** (frontend)
- [ ] **S4 — Solve reuse + "new replaces old"** (integration). SOLVING detects a
  pre-built mesh whose `meshKey` matches the config and **skips meshing**, reusing
  it (the mesh was built in SETUP before solving). A fresh build **replaces** the
  stored mesh and shows a **pop-up warning** ("the previous mesh was replaced").
  User note 2026-11-10: building the mesh first means the free-air / "not solved
  yet" warning is a solve-time concern only, not a mesh-time one.
- [ ] **S5 — Method dropdown stub + docs + cleanup**

## S6 (2026-11-10) — Per-zone mesh control (rework of single Element size + Refinement)

**User decision (confirmed 2026-11-10):** replace the single *Element size* slider
+ single *Coarse/Medium/Fine* with **three per-zone controllers** — one each for the
three zones the readout already names (**Background / Wake / Surface**) — each with
its **own Coarse/Medium/Fine selector AND its own Element-size (m) slider** (6
controls). Plus a **Show wake region** button (under Boundary layer, above Mesh
preview). Also: scientific-notation for tiny cell sizes, Mesh preview disabled until
a mesh is built, and the over-cap hint corrected (it said "coarsen the refinement";
the real lever is a bigger *background* cell).

### Semantics (the contract shared by the estimate and the solver)
- A zone's cell = `zone.size / 2^level(zone.refine)`, `level = coarse 0 / medium 1 /
  fine 2` (coarse = the size as-is; fine = 4× finer).
- **Background** = the `blockMesh` base (the coarsest cell; refine defaults `coarse`).
- **Wake / Surface** refine *relative* to the background: level =
  `max(0, round(log2(bgCell / zoneCell)))` — a zone coarser than the background
  clamps to it (snappy can't un-refine); the readout notes the clamp.
- Fresh defaults: all three `size = maxDim/20`; `background.refine = coarse`,
  `wake.refine = medium`, `surface.refine = medium`.
- Migration (a pre-S6 record has `elementSize` + `meshRefinement`, no `meshZones`):
  `size = elementSize ?? maxDim/20` for all three; `refine` = background `coarse`,
  wake `medium`, surface = the old `meshRefinement` by name.

### Data model
`BakeConfig.meshZones: { background; wake; surface }` where each is a
`MeshZone = { size: number; refine: MeshRefinement }`. **Deletes** `elementSize` +
`meshRefinement`. Ripples (one atomic stage — `tsc` + estimate-vs-solver honesty
gate it together): `bakeConfig.ts` (type + defaults + coalesce/parse migration),
`meshEstimate.ts` (per-zone breakdown), `meshConfig.ts` (+ the server `mesh.js`
mirror — the cache-key subset), `make_case.py` + `snappyHexMeshDict` template +
`run_case.sh` (the solver), `workbench.ts` (the 6-control UI + readout + wake
button + preview-until-built), `preview.ts` (the wake-region box).

### Stages (house loop each: implement → tsc/eslint/vitest → :5174 → code-review → commit)
- [x] **S6a — foundation:** per-zone model + estimate + mesh-key + solver args
  (validated by a mesh-only dry-run token check), UI renders the 6 controls.
  ✅ 2026-11-10 (both the estimate AND make_case.py snap a zone to a whole base
  level + count/store the MESHED cell, not the request — the honest-claims
  invariant; `refineLevel` mirrors `make_case.py` `refine_level` exactly).
- [x] **S6b — display + wake:** scientific-notation readout, corrected over-cap
  hint, **Show wake region** button, Mesh preview disabled until built.
  ✅ 2026-11-10 (the readout shows the meshed cell + a "— wake/surface snapped
  to a base level" note when a zone is off a power-of-2 ratio).
- (S4 solve-reuse + S5 method-stub remain pending.)

## S7 (2026-11-11) — Levels sizing model + Mesh-display selector

**User request:** the S6 per-zone sizing felt *inconsistent* (each zone had a
redundant size-slider + refine-seg, one degree of freedom behind two knobs) and
*coarse/medium/fine made little visible difference* (levels span only 1×/2×/4×,
and a size change that didn't cross a power-of-2 boundary was snapped away —
"snapped to a base level", so it produced no mesh change). Plus: the preview
should let the user **choose which mesh to display — surface / wake / background**
— instead of two booleans ("Mesh preview" = built wireframe, "Wake region" =
amber box). User chose a **Levels model** (sizing) + **wireframe lattices**
(preview) via AskUserQuestion.

### Part A — Levels model (one control per zone)

`MeshZones` becomes `{ baseCell: number; wake: MeshRefinement; surface: MeshRefinement }`
— **Background** = the single base cell SIZE (m, the `blockMesh` base lattice);
**Wake / Surface** = a single refinement LEVEL relative to it (coarse/medium/fine
= 1×/2×/4×, `ZONE_REFINE_LEVEL`), with the computed cell shown as an inline
readout (`→ X m`). A zone's cell = `baseCell / 2^level` — **direct**, no snap, no
background-refine cascade. Deletes `MeshZone`, `zone_cell`, `refine_level`, and
the "snapped to a base level" note entirely. Migration (both `coalesceBakeConfig`
+ `parseEmbeddedBakeConfig`): old nested `{background/wake/surface:{size,refine}}`
→ `{ baseCell: background.size, wake: wake.refine, surface: surface.refine }`;
legacy `elementSize`+`meshRefinement` → `{ baseCell: elementSize, wake: "medium",
surface: meshRefinement }` — so the committed 30 MB `demo-workbench.wcc` still
loads. A new pure seam `meshCells(zones) → { base; wake; surface }` (in
`meshEstimate.ts`) feeds both the cell breakdown and the preview lattices, so the
readout, the estimate, and the drawn lattice can't drift.

### Part B — Mesh-display selector

The two panel toggles become ONE `makeSegGroup` **"Mesh display"** (None / Surface
/ Wake / Background, default Surface), created panel-level (survives object
switches), appended into the Mesh section. `preview.setMeshDisplay(mode)` governs
all three mesh objects' visibility: **Surface** = the BUILT wall wireframe
(server-extracted, `setSurfaceMesh`); **Wake** = the wake box as a regular grid at
the wake cell (amber `0xe8b45a`); **Background** = the domain box as a regular grid
at the base cell (dimmed accent-blue `0x3a78b0`, distinct from the solid `0x2a9df4`
domain box). The two lattices are client-side `THREE.LineSegments` over
`boxLatticeGeometry` (a 6-face grid, ~120-div/axis cap) and rebuild on every config
change so they track the object. The amber `rebuildWakeBox` + `setMeshPreview`/
`setWakeBox` are deleted.

### Black-bottom fix (bundled — separate user request)

Ground-off (free-air) objects float and expose their underside, which rendered
**black**: `objMaterial` was single-sided (bottom faces culled/dark) and the
hemisphere ground term (`0x1a2027`, near-black) was the underside's only light.
Fixed: `objMaterial.side = THREE.DoubleSide` + hemisphere ground brightened to
`0x46525c` in `scene.ts` (shared with the Viewer).

See the detailed per-stage file list + verification in
`C:\Users\elliotcai\.claude\plans\before-moving-on-i-stateless-nygaard.md`.

See the detailed per-stage file list + verification in
`C:\Users\elliotcai\.claude\plans\before-moving-on-i-stateless-nygaard.md`.
