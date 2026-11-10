# Wind Comfort Calculator

_Pedestrian wind comfort and building aerodynamics, computed with real CFD and
rendered in your browser._

<!-- P2.6: 10-second viewer GIF + one screenshot go here (feeds the launch post). -->

An interactive demo of the wind around a building. Upload your own building (PLY),
tune its placement and wind, and a **real** OpenFOAM `simpleFoam` solve runs in a
Dockerized container — streaming its residuals live to the browser. The results
render fully client-side: streamlines colored by speed, aerodynamic forces,
pressure coefficients, and a live
[Lawson LDDC](https://en.wikipedia.org/wiki/Wind_comfort) pedestrian-comfort
category.

## The three pages

- **Gallery** — the front page. One card per **workbench that has a solved
  result**: a thumbnail (a carousel over the workbench's objects), the object /
  solved counts, and a hover panel with one row per done job
  (`object · speed · θ · φ · fluid · Cd`) — the fluid tag is the preset name
  (Air / Water) or `ρ … · μ …` off-preset — click a row to open that solved
  field in the Viewer. The **⤒ Upload workbench** button imports a `.wcc` workbench file in
  place (see [Workbench files](#workbench-files-wcc)).
- **Workbench** — the editor. A three-step walkthrough:
  **1 · OBJECTS** (upload PLYs, rename, delete) → **2 · SETUP** (per-object
  flip / scale / domain / mesh / fluid phase + wind and sweeps) → **3 · SOLVING**
  (run the jobs, watch the convergence plot, view the results). Objects and
  results are saved into a workbench file.
- **Viewer** — the field renderer. Orbit/zoom, click to probe the local
  velocity, Display overlays (streamlines/vectors, flow plane, force arrows,
  comfort, Cp), and a metrics aside (forces, fluid phase, comfort,
  convergence, mesh, solver info).

## What the viewer shows

- **Flow** — streamlines or a vector quiver colored by speed.
- **Forces** — drag / lift / side force arrows at the centre of rotation, with
  the coefficients Cd, Cl, Cs and the freestream dynamic pressure.
- **Wind direction** — a 3D indicator (freestream arrow + ground compass);
  direction is spherical θ/φ (azimuth / elevation). The arrow is placed the
  same way in the Viewer and the SETUP preview: sized off the *object*, with
  its head a half-object-width gap upstream of the upwind face.
- **Comfort** — the Lawson pedestrian wind-comfort category at the building
  base (sitting / standing / strolling / fast-walking / uncomfortable).
- **Fluid phase** — the fluid the result was recorded for: preset name
  (Air / Water / Custom) + density ρ + viscosity μ + derived kinematic
  viscosity ν. Solved views read the *object's own* SETUP config; baked
  cases display standard air.
- **Diagnostics** — convergence, mesh quality, domain size, Reynolds number.

## The demo workbench

[`demo/demo-workbench/demo-workbench.wcc`](demo/demo-workbench/demo-workbench.wcc) is a
self-contained workbench file: three building objects (PLY meshes), their solve
configs, and two **solved fields** — everything a receiver needs is embedded in
the file, at full resolution. Open it with **Gallery → ⤒ Upload workbench** (or
Workbench → archive → Open file), and its two done results appear as job rows on
the gallery card; **View** loads the actual `simpleFoam` field around the
uploaded geometry. The file is large (~30 MB) on purpose — the embedded fields
are the point (it must open and play on a machine that never solved them).

## Workbench files (.wcc)

A `.wcc` file is the portable, shareable form of a workbench:

- **objects** — each object's name + PLY (base64) + its own solve config
  (placement, domain, mesh, wind, sweeps);
- **results** — the job list (status, Cd, timestamps); a done job's **solved
  field** (`.npz` + sidecar) is embedded at full resolution, so the results are
  viewable on the receiving machine.

Re-solve the same object+conditions and the new result supersedes the old in
the file. The in-browser state (IndexedDB) keeps slim references; the bytes live
only in the file.

## Live solve

Solves run in a Dockerized **`foam` container** (OpenFOAM 2412) behind a small
plain-Node server:

```
browser ── :5174 ──► viewer (Vite) ── /api ──► node server/server.js   (foam container)
                                                   │  spawn run_case.sh
                                                   ▼
                                      blockMesh → snappyHexMesh → mpirun simpleFoam
                                                   │  SSE: stage / iter / done
                                                   ▼
                                      <key>.npz + .json  (staged into the viewer's cache)
```

The frontend consumes a single SSE contract (`app/src/solve/contract.ts`), so
the progress UI is identical whether the events come from the dev mock or the
real runner. A failed job is classified (case / FPE / mesh / other) with an
actionable setup hint, and a pre-solve cell-budget check refuses
beyond-browser-sized jobs up front.

**Fluid phase scope:** the SETUP Fluid phase (density + viscosity) is
*recorded and displayed* today — it rides the `.wcc` (per object, Sync-synced)
and the Viewer shows it for the viewed result — but the solver still solves
**standard air** (the case template's `nu = 1.5e-5 m²/s`, forces at
ρ = 1.225 kg/m³). Wiring the chosen ρ/μ into `make_case.py`'s
`transportProperties` + the forces post-processing is a flagged follow-up, and
the SETUP section says so in its own hint line.

## The pre-bake pipeline

The same OpenFOAM → convert → stage path bakes static case matrices into
`app/public/cache/` + `manifest.json`; any staged case appears as a card in the
Gallery. The original tower × 8-azimuth × 3-speed matrix (plus one floating
case) is reproducible from source:

```bash
.venv/bin/python scripts/prebake.py --iters 500            # bake (skip-by-key, resume-safe)
.venv/bin/python scripts/stage_public.py                   # cache → app/public/cache/ + manifest
```

The public demo currently ships **without** a baked cache — the workbench demo
above is the showcase.

## How to use it

1. **Gallery → ⤒ Upload workbench** → pick `demo/demo-workbench/demo-workbench.wcc`.
2. Hover the **demo-workbench** card and click a job row — the solved field
   opens in the Viewer (or **Open** the workbench to manage/re-solve it).
3. To build your own: **Workbench** → upload PLYs → per-object setup (scale,
   flip, domain, mesh, wind speed/θ/φ + sweeps) → **Solve all** → watch the
   convergence plot → **View** each result → ⤓ Save the `.wcc`.

## How it's built

```
OpenFOAM 2412  (simpleFoam, k-ω SST)
   │  blockMesh → snappyHexMesh → 16-proc parallel solve → reconstructPar
   ▼
sample_grid.py         velocity + pressure on a regular grid
postprocess_forces.py  forceCoeffs → Fd/Fl/Fs, Cd/Cl/Cs, convergence, momentum balance
check_mesh.py          checkMesh quality
   ▼
convert_building_cfd.py   →  data/building_cache/<sha256>.npz + .json
stage_public.py           →  app/public/cache/ + manifest.json   (what the browser loads)
   ▼
three.js + Vite viewer   (app/)
```

The **live solve** (above) runs the same OpenFOAM → `convert_building_cfd.py`
steps on-demand, driven by `server/server.js` (a plain-Node job API + SSE)
inside the `foam` container, and streams the solver's residuals back as typed
events.

- **Cache key** = SHA256 over the app-state attributes (building config, wind
  direction, speed, terrain, fixed spoiler/rims/mirrors, …) plus the requested
  outputs, truncated to 16 hex chars. The key is independent of the iteration
  count, so a higher-iteration solve overwrites its case in place.
- **Forces** are a surface integral of pressure + viscous stress on the
  building patch (OpenFOAM `forceCoeffs`), cross-checked against the solver's
  own coefficients.
- **Comfort** follows the public Lawson LDDC criteria: the pedestrian speed is
  the 10th percentile of velocity magnitude at the building base, and the
  category is the most restrictive threshold that is not exceeded.

## Development

```bash
npm install
npm run dev          # Vite viewer dev server (:5174)
npm run test:all     # TS (vitest) + Python (pytest)
npm run lint
```

The bake pipeline needs OpenFOAM 2412 (sourced from
`/usr/lib/openfoam/openfoam2412`):

```bash
.venv/bin/python scripts/prebake.py --iters 500            # bake the matrix (skip-by-key, resume-safe)
.venv/bin/python scripts/stage_public.py                   # cache → app/public/cache/ + manifest.json
```

The live-solve stack runs under Docker (OpenFOAM only exists on Linux, so the
solve server runs in a container even on a Windows host):

```bash
docker compose build foam                        # OpenFOAM 2412 image (first build is minutes)
docker compose up                                # viewer on :5174
docker compose --profile bake up -d foam         # solve server (node server/server.js)
docker compose exec foam node --test server/test # server unit tests
```

## License

MIT — see [LICENSE](LICENSE). Independent implementation; the wind-comfort
metrics follow the public Lawson LDDC criteria. No proprietary code is
included.
