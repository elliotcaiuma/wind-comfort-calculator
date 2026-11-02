# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this project is

"Building wind comfort in your browser" — a standalone public demo: user uploads a velocity + mesh file, a Node.js backend runs it through OpenFOAM, output is converted to the RTWT NanoVDB cache format, and the web GUI shows streamlines colored by velocity with rotate/zoom, plus wind-comfort metrics.

## Environment facts (updated 2026-09-28 — re-verify before relying on them)

- **Primary dev environment: the machine's native Ubuntu install (dual boot).** The machine is Windows 11 Home (10.0.26200) + Ubuntu. All development — Node, Python, OpenFOAM — happens on the Ubuntu side; Windows is for IDE access. Runtime chain decided 2026-09-27/28: WSL → Docker → **native Ubuntu** (final).
- **OpenFOAM v14 installs natively on Ubuntu** via `scripts/setup-native-ubuntu.sh` (official `dl.openfoam.org` apt repo; supports jammy/noble/plucky/questing/resolute; installs to `/opt/openfoam14`, sourced from `~/.bashrc`). OpenFOAM has no native Windows build — that's why dev lives on the Linux side. `Dockerfile` + `scripts/foam.sh` exist in-repo as a portable fallback (Windows/cloud) and are not on the critical path.
- The repo sits on the shared **D: (NTFS)** drive — visible from both OSes; `.gitattributes` enforces LF. If Vite file-watching misbehaves on the NTFS mount on Ubuntu, work from a `~/wind-comfort-calculator` git copy and keep CFD cases in `~/wind-comfort/cases/` (ext4).
- On the Windows side (if used): Node v24.18.0; `python3` 3.14.6 (broken `python` Store alias); `gh` CLI not installed; Docker Desktop present (its WSL data moved to `D:\docker` on 2026-09-28, C: freed from 1.8 GB → ~110 GB) but **not used by this project**.
- Git repo: initialized on `main`, local only — **no remote yet**. First push happens on the Ubuntu side (needs `gh auth login` there). See `PHASE-0.md` → "Resume on Linux".

## Build sequence convention (from PLAN.md)

Before building, run the top-level checks in order: (1) machine check (dev host OS — Ubuntu primary, win32 also acceptable since the web app builds on both), (2) system check (OpenFOAM present + GPL), (3) create/append `build-verify.log` and parse it back, (4) confirm the `health` module (tracks build health) exists, then build. Keep these as real, verifiable steps rather than narrative.

## Inherited code (source of truth lives in the RTWT repo)

Everything physics-related is inherited from `D:\Project_Archive\digital-twins-for-fluid-simulation/` (the customized NVIDIA RTWT blueprint). Do not fork blindly — those files contain `LicenseRef-NvidiaProprietary` headers (see that repo's `PRODUCT_TERMS_OMNIVERSE`). Port the *formulas and file formats* into this repo under an open license rather than copying the proprietary sources verbatim.

- **Metrics** — `source/extensions/omni.rtwt.controller/python/wind_metrics.py`:
  - Cp = `(p − p_ref) / (0.5 · ρ · u_ref²)`, ρ = 1.225 kg/m³, p_ref = field mean.
  - Lawson LDDC comfort categories (pedestrian wind m/s, exceeded <5% of time): sitting 2.5 / standing 4.0 / strolling 6.0 / fast-walking 8.0 / uncomfortable 10.0. Pedestrian speed estimated as the **10th percentile** of velocity magnitude; category = most restrictive category whose threshold is *not* exceeded.
  - Facade pressure: max, min, mean-abs, std, p95.
- **Cache conversion** — `scripts/convert_building_cfd.py`: accepts OpenFOAM-sampled CSV (`x,y,z,Ux,Uy,Uz` / `x,y,z,p`), raw NPZ, or VTK; writes `data/building_cache/<sha256>.npz` + `.json`.
  - Cache key = SHA256 over `"/World/Inference"` + **sorted** app-state attr values (`windDirection`, `windSpeed`, `terrainType`, `buildingConfig`, + optional `floatHeight` — present only when the building floats, so on-ground keys are unchanged — + fixed `spoiler=On`, `rims=Standard`, `mirrors=On`, `velocity`) + sorted output names (`nvdb_pressure`, `nvdb_velocity`, `nvdb_velocity_magnitude`), **hexdigest truncated to 16 chars**. Keep keys 16-char-compatible with existing cache entries.
  - `.npz` layout (all float32): `velocity (N,3)`, `pressure (N,)`, `velocity_magnitude (N,)`, plus `EXTENT_MIN`/`EXTENT_MAX (3,)` int32.
  - `.json` sidecar: `prim_path` (`/World/Inference`), `requested_outputs`, `app_state` dict (keys use the `omni:rtwt:app_state:` prefix), `created` (ISO timestamp).
  - Note: fields are stored as float32 bytes; the RTWT runtime reinterprets uint32→float32 (NanoVDB transport format). The offline/conversion path uses raw numpy float32 directly.
- **Meshes** — `data/building_meshes/*.ply`, naming `{building}_{facade}_{setting}_{azimuth}.ply` where building ∈ `tower|lowrise|block`, facade ∈ `smooth|balconies|fins`, setting ∈ `isolated|street|plaza`, azimuth 000–315 in 45° steps (19 files currently exist; the full 81-combo grid is not generated yet).

## Architecture (target, per PLAN.md)

```
Web form (HTML/JS, streamline view)
        │  velocity file + mesh file upload
Node.js backend
        │  drives case + post-processing
OpenFOAM  →  sampled U/p on regular grid (CSV)
        │
convert (port of convert_building_cfd.py) → data/building_cache/<sha256>.npz + .json
        │
view: streamlines colored by |U|, rotate/zoom + Lawson category / Cp readout
```

## Where is X? (code map)

For "where does this module live / can I unit-test it, or must I fact-check it?"
lookups, read **`.claude/CODEMAP.md`** — the per-file map of `app/src` split into
**pure (node-testable seams)** vs **scene (fact-check on :5174)**, plus the change
guide. It does not repeat the pipeline, cache-key recipe, or house loop above.

## Agent workflows (skills)

Two packs, split by job: **mattpocock-skills own the build loop** (how a stage is
written and reviewed); **gstack owns the browser and anything past the commit**
(web fact-checking, QA, deploy). Invoke via the `Skill` tool or the matching slash
command.

### Which mattpocock skill, when

| Situation | Skill | Notes |
|---|---|---|
| Scope a **new phase** before writing its plan | `grill-with-docs` (`grill-me` with no codebase) | Still lands on a `.claude/PHASE-*.md` — no issue tracker, so skip `wayfinder`/`to-spec`/`to-tickets` unless a phase genuinely spans many sessions |
| Build a **decided stage** into a commit | `implement` | Turns a PHASE-*.md stage heading into a commit: tdd at the seams → typecheck → code-review → commit |
| Write a test **first** at a seam | `tdd` | Red-green at the pre-agreed pure seam (see CODEMAP.md) |
| Decide **where the seam goes** | `codebase-design` | deep module, seam, interface, leverage, locality — a pure node-testable seam behind a small interface |
| **Review a stage** before commit | `code-review <fixed-point>` | the gate — see below |
| **Hard bug** or perf regression | `diagnosing-bugs` | systematic loop; pair with gstack `/investigate` for root-cause |

**Invocation split** — some of these only you can start, some the agent starts on
its own:
- **User-invoked** (you type them; the agent can't self-start): `implement`,
  `wayfinder`, `grill-with-docs`, `grill-me`, `ask-matt`. Use them to hand the
  agent a fully-decided stage.
- **Model-invoked** (the agent starts itself, or you type them): `code-review`,
  `tdd`, `codebase-design`, `diagnosing-bugs`, `research`, `domain-modeling`.

**`code-review` — the gate.** Two parallel sub-agents: *Standards* (repo conventions
+ the Fowler smell baseline) and *Spec* (does the diff implement the plan). Run it
**after each stage, before committing**. Fixed point = the previous stage's commit
SHA; for **uncommitted** work tell it to review `git diff HEAD`. The **Spec source
is the relevant `.claude/PHASE-*.md` section** (this repo has no
`docs/agents/issue-tracker.md`) — pass the doc path + stage heading. Fix findings,
then commit.

### Which gstack skill, when

- **`/browse` is the ONLY web-browsing tool** — never `mcp__claude-in-chrome__*`.
  Any web fact-check (a library's docs, an API, a GPU/model reference) goes through
  `/browse`.
- **Ship-facing** (reach for these at the end of a phase, *not* inside the per-stage
  loop): `/review` (pre-landing prod-bug review), `/qa` (reproduce + fix bugs),
  `/ship` (tests → review → push → PR), `/land-and-deploy` (merge → deploy → verify).
  These are PR-based and sit idle while the repo pushes directly to `main` — adopt
  them only if/when you switch to a PR workflow.
- `/gstack-upgrade` refreshes the install; `~/.claude/skills/gstack/bin/gstack-doctor`
  diagnoses problems.

### The house per-stage loop

Each `.claude/PHASE-*.md` restates it: implement one stage → fact-check live on
**:5174** (headless Chrome CDP smoke — never 5173, that's RTWT) → `/code-review`
(Standards + Spec) → commit with the `Co-Authored-By: Claude Code` line → **`git
push`** (repo `github.com/elliotcaiuma/wind-comfort-calculator`, branch `main`).
**Every commit is pushed, not just phase completions.** Update the memory folder +
the parent `bussiness/CLAUDE.md` Status Log when a phase completes.

## UI conventions

The web viewer's UI is a single visual family — **all new UI work uses the
primitives in `.claude/UI-GUIDE.md`, not new shapes.** Read that guide before
adding or restyling any control. In short: segmented button groups (one-of-N
modes), toggle buttons (independent on/off), one shared themed `<select>` skin,
and labelled slider rows with double-click-to-edit readouts (`ui/editableValue.ts`);
grouped blocks are `metrics-section` collapsibles in the `#metrics` aside; the
Display panel lives just above FORCES. Two coordinate frames: **polar θ/φ** for
the camera/point, **azimuth/elevation in full words** for the wind (the data-layer
`az`/`el` fields + `cachekey` `dirAttr` are the hash/sidecar contract and stay
abbreviated). Palette + typography tokens are in the guide.
