# Docker-on-Windows Migration Plan

**Date:** 2026-11-01 · **Status:** **done** (updated 2026-11-02 — the migration and
the Phase 3B solve server both landed; see the note below)
**Trigger:** dev machine moved from native Ubuntu (dual boot) to Windows 11; the
OpenFOAM toolchain needs to run under Docker instead of natively.

> **What actually happened (2026-11-02).** Work items A–E below are done: the
> `Dockerfile` now builds OpenFOAM **2412** + a Node runtime (`c188c9d`); the `foam`
> service runs `node server/server.js` (the Phase 3B solve server) with the OpenMPI
> root env; cases live on the `foam_cases` named volume (ext4). The `scripts/foam.sh`
> path-mangling was retired in favour of `docker compose exec foam …`. One extra
> gotcha found at runtime (not in this plan): the host's **Windows `.venv` leaks into
> the container** via the bind mount — `run_case.sh` now only uses it if it can
> `import numpy`. See the `docker-foam-container` memory.

---

## 1. Verdict — is `docker compose up` doable?

**Yes, fully doable — with two caveats that are real work, not hand-waving.**

The project has two cleanly-separated runtime profiles, and only one of them is
hard to Dockerize:

| Profile | What runs | On Windows via Docker |
|---|---|---|
| **Viewer / UI dev** | Node + Vite (`app/`), three.js | Trivial — pure Node, could even run natively on Windows (Node v24.18.0 is already installed) |
| **CFD bake pipeline** | OpenFOAM **2412** + Python/numpy (`scripts/`) | Needs Linux — the reason to use Docker at all |

The frontend is a static pre-baked viewer; `server/` is a Phase-3 stub. So
"launch the project" today means **start the Vite dev server** (for viewing +
UI work) and **have an OpenFOAM container available** (for re-baking cases).
Both fit a single `docker-compose.yml`.

The two caveats that are genuinely on the critical path:

1. **The existing `Dockerfile` is stale — it builds the wrong OpenFOAM.**
2. **NTFS bind-mount performance** will bite both Vite file-watching and the
   OpenFOAM solve (thousands of small files). Mitigation below.

---

## 2. Current state (verified 2026-11-01)

- `Dockerfile` installs **OpenFOAM v14** (`openfoam14` → `/opt/openfoam14`).
- The **actual pipeline** (`foam_env.sh`, `run_case.sh`, `sample_grid.py`,
  README) targets **OpenFOAM 2412** at `/usr/lib/openfoam/openfoam2412`, and is
  written against v2412-specific behaviour (polyMesh has no `cells` file; no
  `sample` function object). These are **different packages** — the Dockerfile
  was written before the native install was upgraded from v14 → 2412.
- `foam_env.sh` hardcodes `/usr/lib/openfoam/openfoam2412/etc/bashrc`. It runs
  against the *native* install. `scripts/foam.sh` (the Docker wrapper) is a
  fallback that sources `/opt/openfoam14/etc/bashrc` — also stale.
- `setup-native-ubuntu.sh` installs v14 too — secondary (native-only), but
  should be aligned for consistency.
- `.venv/` is a **native Linux venv** (`bin/python`) — it will not run on
  Windows and is not usable inside a fresh container. `package.json`'s
  `test:py` script hardcodes `.venv/bin/python`.
- Docker is installed and healthy: `Docker 29.6.1` + `Compose v5.1.4`. Docker
  Desktop's WSL data was moved to `D:\docker` (2026-09-28), so a WSL2 backend
  is expected — confirm it's running before first build.
- The repo sits on **D: (NTFS)**, visible from both OSes; `.gitattributes`
  already enforces LF.

---

## 3. Target architecture

One `docker-compose.yml`, two services, both bind-mounting the repo:

```yaml
services:
  viewer:          # node:24, `npm run dev` → Vite on :5174, expose 5174
    image: node:24
    volumes: [ .:/work ]
    working_dir: /work
    command: sh -c "npm install && npm run dev"
    ports: [ "5174:5174" ]
    environment: [ CHOKIDAR_USEPOLLING=true ]   # file-watch over NTFS

  foam:            # OpenFOAM 2412 + numpy/pytest (corrected Dockerfile)
    build: .
    image: wcc-foam:2412
    volumes: [ .:/work ]
    working_dir: /work
    command: sleep infinity        # exec into it for baking; not a long-run service
```

`foam` is a **shell-into-it** service (`docker compose exec foam bash`), not a
daemon — matches how `scripts/foam.sh` already works (one-shot `docker run`).

---

## 4. The work, in order

### A. Fix the Dockerfile → OpenFOAM 2412 (critical path)

Change the `openfoam14` install to `openfoam2412` so it lands at
`/usr/lib/openfoam/openfoam2412` — then `foam_env.sh` and `run_case.sh` work
**verbatim** inside the container (no script edits needed for the solve path).

- Replace `apt-get install openfoam14` → `openfoam2412`.
- Update the `WORKDIR`/comment; drop the `/opt/openfoam14` references.
- **Verify step:** confirm `openfoam2412` is published in the
  `dl.openfoam.org/ubuntu noble ... dev` repo (the native machine clearly got it
  from somewhere; if the apt package name differs — e.g. a tarball install —
  mirror that method instead).
- Align `scripts/foam.sh` (`foam.sh` sources `/opt/openfoam14/etc/bashrc`) and,
  for consistency, `setup-native-ubuntu.sh`, to 2412.

### B. Windows path + line-ending fixes in `scripts/foam.sh`

`foam.sh` computes `REPO_ROOT` with `$(pwd)`, which under **Git Bash** yields an
MSYS path (`/d/Project_Archive/...`) that Docker Desktop cannot mount (it needs
`D:/...` or `D:\...`). The existing `//\\//` substitution only converts
backslash→slash; it does not fix the `/d/` → `D:/` drive prefix. Decide one of:

- Route baking entirely through `docker compose exec foam ...` and retire the
  path-mangling in `foam.sh`, **or**
- Make `foam.sh` Windows-aware (convert `/d/...` → `D:/...` before mounting).

The `.gitattributes` LF rules already cover line endings for the mounted files.

### C. Python venv replacement

`.venv/bin/python` is native-Linux. Inside the container, `foam_env.sh`/`run_case.sh`/
`prebake.py` should resolve `python3` (system) instead. Options:

- Update the hardcoded `PY="$REPO/.venv/bin/python"` fallback in `run_case.sh`/
  `prebake.py` to prefer `python3` when the venv is absent, **or**
- Create a fresh venv inside the container on first boot (add to the image).

The Dockerfile already installs `python3-numpy` + `python3-pytest`, which is the
full dependency set (imports are stdlib + `numpy` only — no other third-party
libs). So plain `python3` is sufficient.

### D. NTFS performance mitigation (decide up-front)

- **Vite file-watching** over an NTFS bind mount is flaky → set
  `CHOKIDAR_USEPOLLING=true` (in compose, above) and accept slower HMR.
- **OpenFOAM solves** write thousands of small files; on an NTFS bind mount this
  is an order-of-magnitude slower than native ext4. Move `data/cases/` to a
  **named Docker volume** (or a WSL ext4 path like `~/wind-comfort/cases/`) and
  bind-mount only the repo source. The CLAUDE.md note about working from a
  `~/wind-comfort-calculator` git copy on ext4 applies to Docker too.

### E. Wire it together

1. `docker compose build foam` (corrected image — first build is several minutes).
2. `docker compose up viewer` → Vite on `http://localhost:5174` (fact-check
   port 5174, never 5173 — that's RTWT).
3. Bake: `docker compose exec foam bash -lc '. /usr/lib/openfoam/openfoam2412/etc/bashrc && python3 scripts/prebake.py --iters 500'` (or via `run_case.sh`).
4. `stage_public.py` → `app/public/cache/` → viewer picks it up.

---

## 5. Open decisions (confirm before building)

- [ ] **Backend:** confirm Docker Desktop is running with the **WSL2** backend
      (data moved to `D:\docker` in Sep) — required for the Linux `foam` image.
- [ ] **OpenFOAM 2412 install method** in the image (apt `openfoam2412` vs
      tarball) — depends on what the native machine actually used.
- [ ] **`data/cases/` location** — named volume vs WSL ext4 path (perf).
- [ ] **Vite dev server: container vs native Windows Node** — the viewer runs
      fine natively on Windows; only bake *needs* Docker. If native is
      acceptable for UI work, `docker compose` can serve just `foam`.
- [ ] **`scripts/foam.sh`** — retire-and-replace-with-compose, or fix the MSYS
      path for direct `docker run` use.

---

## 6. Explicitly out of scope (for now)

- GPU acceleration — bake is CPU (`simpleFoam`); no NVIDIA runtime needed.
- Public deploy — this plan is **local dev only**.
- The frontend hand-off (Vite proxy → `foam:3000`, drop the dev mock) — see
  `.claude/PHASE-3B-LIVE-SOLVE.md`.
