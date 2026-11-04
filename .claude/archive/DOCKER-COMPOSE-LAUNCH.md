# Docker Compose Launch Plan — viewer on :5174

**Date:** 2026-11-01 · **Status:** **done** (updated 2026-11-02 — the `foam` service
now runs the Phase 3B solve server, not `sleep infinity`)
**Goal:** `docker compose up` → the Vite viewer launches on **http://localhost:5174**.

---

## 0. The one-line answer

- **OpenFOAM on Windows: not a problem.** OpenFOAM lives inside a Linux container
  image, and — for *launching* the app — it isn't used at all. The viewer serves
  pre-baked cache (`app/public/cache/*.npz|json`), which is already staged.
- **`docker compose up` → :5174: yes.** The viewer is pure Node + Vite.

So the launch path has **zero OpenFOAM dependency**. OpenFOAM only matters later,
when you want to *re-bake* cases (a separate `docker compose --profile bake …`
step — see §5).

---

## 1. What `docker compose up` actually starts

One service, `viewer` — Node + Vite, mounting the repo, exposing 5174.

```yaml
# docker-compose.yml
services:
  viewer:
    image: node:24
    working_dir: /work
    command: sh -c "npm install && npm run dev -- --host"
    ports:
      - "5174:5174"
    environment:
      CHOKIDAR_USEPOLLING: "true"      # file-watch works over the NTFS bind mount
    volumes:
      - .:/work
      - viewer_node_modules:/work/node_modules        # Linux deps, isolated
      - viewer_app_node_modules:/work/app/node_modules

  # Optional — only needed when re-baking CFD cases (see §5). Runs the Phase 3B
  # solve server (POST /api/jobs + SSE); no host port — Vite proxies /api → foam:3000.
  foam:
    build: .
    image: wcc-foam:2412
    profiles: ["bake"]
    working_dir: /work
    command: node server/server.js
    environment:
      OMPI_ALLOW_RUN_AS_ROOT: "1"
      OMPI_ALLOW_RUN_AS_ROOT_CONFIRM: "1"
    volumes:
      - .:/work
      - foam_cases:/work/data/cases

volumes:
  viewer_node_modules:
  viewer_app_node_modules:
  foam_cases:
```

`docker compose up` starts **only `viewer`** (the `foam` service is behind the
`bake` profile, so it stays down unless you explicitly ask for it).

---

## 2. Three things that must be fixed for this to actually work

### (a) Vite must bind `0.0.0.0`, not `localhost` — *required*

Vite's default `server.host` is `localhost`. Inside a container that means the
dev server binds to the container's loopback, so the Windows host **cannot reach
it through the port mapping**. Fix by adding `host: true` to `app/vite.config.ts`:

```ts
server: { port: 5174, host: true },   // `host: true` so the container can expose it
```

(or pass `--host` on the command line, as the compose `command` above does — one
or the other, not both). `host: true` in the config is cleaner and harmless on
native dev too.

### (b) node_modules platform binaries — *required*

The existing `node_modules/` on D: may contain **Windows** binaries (esbuild,
Vite's native dep). Mounted into a Linux container those break. The two named
volumes above (`viewer_node_modules`, `viewer_app_node_modules`) shadow the bind
mount so the container installs **its own Linux deps** and never touches the
host's `node_modules`. The `npm install` in the `command` populates them on first
`up` (idempotent; subsequent runs are seconds).

### (c) `npm install` vs `npm ci`

`npm ci` needs the volume empty-of-lockfile state and is stricter; `npm install`
is used so a persistent volume stays correct across `up`s. (Lockfile
`package-lock.json` exists, so either works — install is the safe default here.)

---

## 3. Files to create / edit

| File | Action |
|---|---|
| `docker-compose.yml` | create (content in §1) |
| `app/vite.config.ts` | add `host: true` (one line) |
| `.dockerignore` | create — exclude `node_modules`, `.venv`, `data/cases`, `data/building_cache`, `.git`, `public-site`, `.gstack` so the `foam` image build context is small |
| `Dockerfile` | **only if you also want baking** (see §5) — currently builds the wrong OpenFOAM |

---

## 4. Before first `docker compose up` (prereqs to confirm)

- [ ] Docker Desktop is **running** with the **WSL2** backend (its data was moved
      to `D:\docker` on 2026-09-28). `docker info` should show `OSType: linux`.
- [ ] Nothing else is on port **5174** on the host (5173 is RTWT — leave it).

---

## 5. OpenFOAM / baking — deliberately out of the launch path

When you later want to re-bake a case, the `foam` service (OpenFOAM in a Linux
container) is used:

```bash
docker compose --profile bake up -d foam
docker compose exec foam bash -lc '. /usr/lib/openfoam/openfoam2412/etc/bashrc && \
  python3 scripts/prebake.py --iters 500'
docker compose exec foam python3 scripts/stage_public.py
```

**Resolved (2026-11-02):** the `Dockerfile` now installs OpenFOAM **2412**
(`/usr/lib/openfoam/openfoam2412` + a Node runtime), so `foam_env.sh` / `sample_grid.py`
run verbatim in the image. The `foam` service now runs the solve server
(`node server/server.js`) instead of `sleep infinity`.

---

## 6. Explicitly out of scope for this task

- Public deploy / GPU — local dev only.
- The frontend hand-off (Vite proxy → `foam:3000`, drop the dev mock) — see
  `.claude/PHASE-3B-LIVE-SOLVE.md`.
