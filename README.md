# Wind Comfort Calculator

_Pedestrian wind comfort and building aerodynamics, computed with real CFD and
rendered in your browser._

<!-- P2.6: 10-second viewer GIF + one screenshot go here (feeds the launch post). -->

An interactive demo of the wind around a building. Pick a building, a wind
speed, and a wind direction — the viewer shows the flow, the aerodynamic
forces, a pressure-coefficient field, and a live
[Lawson LDDC](https://en.wikipedia.org/wiki/Wind_comfort) pedestrian-comfort
category. The pre-baked cases run fully client-side (no server, no GPU in the
browser); upload your own building and a **real** OpenFOAM `simpleFoam` solve
streams its residuals live — see [Live solve](#live-solve).

## What the viewer shows

- **Flow** — streamlines or a vector quiver colored by speed, plus
  interactive slice planes (speed or Cp color).
- **Forces** — drag / lift / side force arrows at the centre of rotation, with
  the coefficients Cd, Cl, Cs and the freestream dynamic pressure.
- **Wind direction** — a 3D indicator (freestream arrow + ground compass) for
  the loaded azimuth; the flow direction is a case parameter (azimuth here,
  elevation supported in the pipeline).
- **Comfort** — the Lawson pedestrian wind-comfort category at the building
  base (sitting / standing / strolling / fast-walking / uncomfortable).
- **Diagnostics** — convergence, mesh quality, domain size, Reynolds number.

## The pre-baked cases

The current matrix is the **tower** — a 30 × 20 × 50 m box:

| Dimension   | Values                                    |
|-------------|-------------------------------------------|
| Building    | tower, smooth facade                       |
| Speed       | 5, 10, 15 m/s                             |
| Azimuth     | 0, 45, 90, 135, 180, 225, 270, 315° (8)   |
| Placement   | ground, plus one floating case (base +15 m)|

Each case is an `simpleFoam` RANS solve (k-ω SST) on a ~1.3 M-cell
`snappyHexMesh` mesh, sampled to a regular grid and stored as a SHA256-keyed
`.npz` field file + JSON sidecar. More buildings (lowrise, block) and facade
detail (balconies, fins) are planned for a later phase.

<!-- P2.6 (after the P2.5 1500-iter supersede): the per-case results table
     — Cd / Fd / Lawson category per key — lands here. -->

## Live solve — bring your own building

Beyond the pre-baked matrix, upload your own geometry (PLY) and run a **real**
OpenFOAM `simpleFoam` solve on it. The Setup page tunes scale, orientation
(flip), float height, domain size, mesh refinement and turbulence model; clicking
**Solve** streams a progress bar, a per-equation convergence graph (U, p, k, ω)
and a live drag coefficient through to the solved field.

The solve runs in a Dockerized **`foam` container** (OpenFOAM 2412) behind a
small plain-Node server:

```
browser ── :5174 ──► viewer (Vite) ── /api ──► node server/server.js   (foam container)
                                                   │  spawn run_case.sh
                                                   ▼
                                      blockMesh → snappyHexMesh → mpirun simpleFoam
                                                   │  SSE: stage / iter / done
                                                   ▼
                                      <key>.npz + .json  (same cache as the pre-bake)
```

The frontend consumes a single SSE contract (`app/src/solve/contract.ts`), so the
progress UI is identical whether the events come from the dev mock or the real
runner.

**Status.** The solve pipeline — the 2412 Docker image, the general PLY reader, the
uploaded-geometry `make_case.py` mode, and the Node job server — is built and
smoke-tested end-to-end. The final frontend hand-off (proxying `/api` to the `foam`
service, posting the full bake config, and honestly blocking the still-deferred
cases — free-air, k-ε, boundary-layer-off) is the next step.

## How to use it

1. Open the app. The top bar is a **cascading selector**: building → facade →
   speed → azimuth → placement (ground/float). Changing a level repopulates
   the ones below it, so the selection always resolves to a cached case.
2. The **Display** menu toggles the overlays — flow mode (streamlines/vectors),
   slice, force arrows, wind indicator, ground plane — each with its own
   sub-controls (slice axis/position/color, flow plane/density, …).
3. Drag to orbit, scroll to zoom, **click anywhere** to probe the local
   velocity. The right-hand panel reads out forces, comfort, Cp, convergence,
   domain, and mesh quality for the loaded case.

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

The **live solve** (see above) runs the same OpenFOAM → `convert_building_cfd.py`
steps on-demand, driven by `server/server.js` (a plain-Node job API + SSE) inside
the `foam` container, and streams the solver's residuals back as typed events.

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

Simulated cases run on local disk and are not committed beyond the staged
cache.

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
