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
- [ ] **S2 — Mesh-only job + surface extraction + mesh cache** (backend)
- [ ] **S3 — Build Mesh button + progress + wireframe preview + remove amber box** (frontend)
- [ ] **S4 — Solve reuse + "new replaces old"** (integration)
- [ ] **S5 — Method dropdown stub + docs + cleanup**

See the detailed per-stage file list + verification in
`C:\Users\elliotcai\.claude\plans\before-moving-on-i-stateless-nygaard.md`.
