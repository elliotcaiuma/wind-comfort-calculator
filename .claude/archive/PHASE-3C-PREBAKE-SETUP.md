# Phase 3C — Pre-bake Setup tab

A fourth top-bar tab, **Setup**, where the visitor configures an uploaded object
for a (future) OpenFOAM bake: preview the object, flip it to pick the ground face,
size the domain, and set the wind. The config is **saved per object** in the
browser (IndexedDB). The actual solve stays **Phase 3B** — the Solve action is
stubbed, exactly like the Viewer's object-mode Simulate button.

This phase is the *setup* half of the upload→solve flow (PHASE-3.md §7); it
produces the per-object `BakeConfig` that Phase 3B will consume to drive
`make_case.py`.

## Seam split (CODEMAP convention)

- **`data/bakeConfig.ts`** — P (pure, node-testable). The per-object config model
  + the flip / bounding-box / domain math. No DOM, no three.js, no IndexedDB.
  `Vec3`/`BBox` come from the pure `viewer/geometry.ts` (type-only).
- **`data/bakeConfigStore.ts`** — S (browser-only). A thin IndexedDB adapter over
  the pure model, keyed by `objectId`. Mirrors the objectModel/objectStore split.
- **`ui/setup.ts`** — S (scene). The Setup page: object picker, own 3D preview
  (object + domain box + wind arrow), flip / domain / wind controls, Save.
- **`ui/pages.ts`** — P. Gains a `"setup"` page; `PAGES` / `targetPage` extend.
- **`ui/nav.ts`** — S. Gains the Setup label (iterates `PAGES`, so it follows).
- **`main.ts`** — composition root wires the page + `showPage` / `syncTopbar`.

## Stages

### S1 — pure bake-config model + flip/domain math (`data/bakeConfig.ts`)

- `BakeConfig { objectId, flip, domainSide, windSpeed, windAzimuth,
  windElevation, updatedAt }`.
- `Flip { x, y, z }` — 90° quarter-turns per FOAM axis (each 0..3), composed
  x→y→z. `IDENTITY_FLIP` = all zero.
- `DOMAIN_FACTOR` presets: small 2× / medium 4× / large 8× the object's largest
  dimension (obstacle fills 1/f of the domain — standard CFD sizing).
- `objectMaxDim(bbox)`, `presetDomainSide(dim, preset)`,
  `defaultBakeConfig(id, maxDim, ts)`.
- `applyFlip(p, flip)` — rotate a point by the composed quarter-turns.
- `placeFlipped(bbox, flip)` — rotate the object about its bbox centre, then
  re-seat for a bake: grounded (min z → 0) and centred in x/y. The ground
  condition lands on the placed min z (the "auto-detect the ground face" rule).
- `domainBox(placed, sideM)` — a box of side `sideM`, centred on the object in
  x/y, sitting on the ground (min z = 0, top at `sideM`).
- Wind direction reuses the existing pure `flowDirection(az, el)`.

Gate: TDD the math (flip sends the +z face to the chosen ground axis; place is
idempotent on a well-seated box; domain box is centred + grounded) → tsc + vitest
+ eslint → commit.

### S2 — Setup page + own preview + controls (scene)

- 4th tab. Own lightweight three.js preview (object mesh + domain-box wireframe
  + wind arrow), not the Viewer's field viewport.
- Controls (UI-GUIDE primitives): object picker (themed select), Flip X/Y/Z
  (action buttons) + flip reset, Domain preset seg (Small/Medium/Large) + a
  typeable side-in-metres readout (overriding the preset → custom), wind Speed /
  Azimuth / Elevation slider rows.
- Live overlay: the preview re-flips the object and re-draws the domain box +
  wind arrow as the controls change; the ground plane is the placed min z.
- **Save** persists the `BakeConfig` to `bakeConfigStore`; a **Solve** button is
  the stubbed Phase-3B hook (mirrors the object-mode Simulate stub).
- Loads the saved config when an object is re-selected; default config when none.

Gate: fact-check live on :5174 (preview renders, flip re-grounds the object,
domain box tracks the preset + override, wind arrow tracks az/el, Save persists
across a reload) → two-axis code-review → commit + push.
