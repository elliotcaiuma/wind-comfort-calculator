# Research — ANSYS Workbench project-file + group-browsing model

Date: 2026-11-03 · Question: how to give the Wind-comfort Workbench tab ANSYS-Workbench-style
project files, named groups, an archive, and per-group multi-object batches.

**TL;DR** — An ANSYS Workbench project (`.wbpj`) is a zip whose `project.xml` describes a
*Project Schematic* tree: project → **groups** → systems → system items (Geometry/Mesh/Setup/
Solution rows); the `.wbpj` file name *is* the project name; Open/New work through file dialogs
over that name. A web equivalent is a single JSON **workbench file** (`.wcc`) + an IndexedDB
registry that backs the archive list. The File System Access API (MDN-verified: experimental,
limited availability, secure-context only, handles serializable into IndexedDB) is a
**progressive enhancement** for open/save-to-file; IndexedDB is the working copy so the app
works in every browser. Deviation from ANSYS: our **group** holds *many objects* (a batch) plus
one shared condition set + angle sweep, instead of one model's system chain.

## Q1 — ANSYS Workbench project file & group model

> Verification note: `help.ansys.com` does not resolve from the current network (proxy:
> "Non-existent domain") and no public first-party doc of the `.wbpj` byte format is reachable
> (GitHub search for `wbpj` returns no repos; PyAnsys's workbench package is not a public
> standalone repo). The items below are **stable domain knowledge, flagged for a 10-second
> local check** (rename any `.wbpj` → `.zip` and unzip): they have not been re-verified online
> in this session.

- A Workbench **project is saved as `.wbpj`**; internally it is a **ZIP archive** whose primary
  member is **`project.xml`** — the project description (systems, their items, groups,
  parameter sets); component/mesh/result data sit alongside as binary members. *(domain
  knowledge — verify by unzipping a .wbpj)*
- The **Project Schematic** is the browse tree, laid out: *project node (titled by the project
  = file name)* → **groups** (user-named bordered blocks) → **systems** (e.g. "Static
  Structural", "Fluent") → **system items** as rows (Geometry → Mesh → Setup → Solution…).
  Double-clicking an item opens its editor; selecting a system/group is how the user switches
  which systems are visible. *(domain knowledge)*
- A **group** is a named container that can wrap several systems + its own components; it is
  the unit of "this self-contained submodel" and can be reused/submodelled elsewhere in the
  project. Solver control and parameter sets live **per system**, not per group. *(domain
  knowledge)*
- **Project naming**: the `.wbpj` file name is the project name. **New Project** asks for name
  + location (and solver/system choice); **Open** is a file dialog filtered to `*.wbpj` (with a
  recent-projects list on the Workbench start tab). *(domain knowledge)*

## Q2 — Browser file open/save (File System Access API)

Verified this session via MDN (`developer.mozilla.org`):

- The API is `window.showOpenFilePicker` / `showSaveFilePicker` / `showDirectoryPicker`.
  MDN marks it **experimental / "Limited availability" (not Baseline)** and **secure-context
  (HTTPS) only**; pickers require **transient user activation** (a click).
  Sources: MDN *File System access API* + *Window/showOpenFilePicker*.
- **Handles persist**: MDN states `FileSystemHandle` objects "can also be serialized into an
  **IndexedDB** database instance" (structured-cloneable). Source: MDN *File System access
  API*, Concepts and Usage.
- **Permission model**: access is granted only via the explicit pickers (or drag-drop
  `getAsFileSystemHandle`); a stored handle's grant is per-session, so after a reload the app
  must `queryPermission({mode})` and, if `"prompt"`, call `requestPermission()` **inside a
  user gesture** (a button click qualifies). Source: MDN *FileSystemHandle*.
- The **exact per-browser version matrix could not be captured** (MDN's BCD table doesn't
  render to text; caniuse/duckduckgo are blocked by the network proxy). Known status to
  re-confirm at build time: **Chromium (Chrome/Edge/Opera) supported**; **Firefox and Safari
  not** (behind flags / not shipped). Consequence is the same either way: treat the API as a
  **progressive enhancement**, with `<input type="file">` (open) + Blob-`<a download>` (save)
  as the universal fallback.
- Saving back to the **same** file: `FileSystemFileHandle.createWritable()` → write → close
  (standard pattern, MDN *FileSystemWritableFileStream*).

## Q3 — Mapping onto this app's data

Code facts (verified by reading the repo this session):

- `app/src/data/objectStore.ts` — IndexedDB store of `UploadedObject { id, name, ply:
  ArrayBuffer, createdAt }` with `add/list/rename/remove`. **Object BINARY bytes live here.**
- `app/src/data/objectModel.ts` — `MAX_NAME_LEN = 60`, `cleanName`, `defaultName`,
  `uploadName`.
- `app/src/data/bakeConfig.ts` + `bakeConfigStore.ts` — per-object `BakeConfig`
  (flip/scale/ground/floatHeight/domain/wind/mesh/solver/iterations) in its own IndexedDB
  store, keyed by objectId.
- `app/src/data/batchConfig.ts` (new in Phase 5 — written in the same session,
  not yet at HEAD when this doc was drafted): `BatchConditions { windSpeed,
  windTheta, basePhi, sweep, domainPreset, meshRefinement, boundaryLayer,
  turbulenceModel, iterations }` + `JobSpec { objectId, objectName, phiDeg }`
  + `batchJobs` (objects outer, angles inner) + `jobPayload`. Under the revised
  PHASE-5 scheme (2026-11-03) `BatchConditions` is **per group**, not global.
- `.claude/PHASE-5-WORKBENCH.md` §3 — the shared-vs-per-object invariant (shared conditions in
  one place; per-object flip/scale/ground in the ⚙ block).

Answers:

1. **Object bytes stay in the shared IndexedDB object store** (they already are; sizes are
   small — KB-range PLYs — but the store is the single source of truth the gallery + viewer
   also read). The workbench **file stores references (`objectIds`), not bytes**. Portability
   to another machine/browser is out of scope for v1 (same constraint as the rest of the
   app's IndexedDB-only persistence); an "embed objects" export flag is a possible follow-up.
2. **What moves per-group**: `BatchConditions` (wind/speed/θ/φ/sweep/domain/mesh/BL/model/
   iterations) + the group's `objectIds` list + the group **name**. Everything else stays as-is:
   the object store, the per-object `BakeConfig` store, `jobPayload`/`batchJobs` (they take
   `objects` + `angles` — feed them the active group's), the W4 queue (it queues a `JobSpec[]`
   — feed it the active group's jobs). Couplings to keep in mind: the Viewer's object-mode
   **Simulate** route (`main.ts`) pre-selects an *object*; with groups it should land on the
   group containing that object (or the active group if in several). Gallery
   `onObjectsChanged` stays (objects remain global).
3. **Proposed `.wcc` schema** (concise):

   ```jsonc
   {
     "version": 1,
     "name": "tower",                 // workbench name — follows the first group's name
     "groups": [
       {
         "id": "…", "name": "tower",
         "objectIds": ["…", "…"],     // refs into the IndexedDB object store
         "conditions": {              // = data/batchConfig.ts BatchConditions, verbatim
           "windSpeed": 10, "windTheta": 90, "basePhi": 0,
           "sweep": { "enabled": false, "startDeg": 0, "endDeg": 315, "stepDeg": 45 },
           "domainPreset": "large", "meshRefinement": "medium", "boundaryLayer": true,
           "turbulenceModel": "kOmegaSST", "iterations": 500
         }
       }
     ]
   }
   ```

   - Serializable: everything above (plain JSON). Must stay IndexedDB: object PLY bytes,
     per-object `BakeConfig` (it's keyed by object and shared across workbenches), the
     workbench registry records.
   - **Dedup**: an object may appear in **several groups** (its config stays per-object, so it
     renders/solves identically in each — same idea as ANSYS shared components). On
     **delete/rename** of an object: the workbench store must drop stale `objectIds` (rename
     is safe — ids are identity; names are labels).
   - **Naming rule** (user): workbench name = the **first group's** name; renaming the first
     group renames the workbench, renaming other groups does not. (Assumption to confirm.)

## Design implications for this app

- **One project file = one workbench = a list of groups.** Copy ANSYS structure at the
  tree/archive level; the *group block* is the batch (objects + shared conditions + sweep).
  ANSYS system-item rows (Geometry/Mesh/Setup/Solution) have no analogue — the per-object ⚙
  block replaces them.
- **Three storage layers**: (1) existing object + bakeConfig stores (global library,
  unchanged); (2) **new `workbenches` IndexedDB store** = the archive registry
  `{ id, name, savedAt, source: "internal" | "file", fileHandle?, projectJSON }`
  — `fileHandle` is a
  `FileSystemFileHandle`, which MDN confirms is IndexedDB-serializable; (3) the in-memory
  active workbench. **IndexedDB is the working copy; the .wcc file is the save/export/import
  mechanism** (true file-as-truth is not possible cross-browser).
- **Archive mechanism recommendation**: the archive lists the `workbenches` store (name,
  group/object counts, savedAt, "from file" vs "internal"). Load = activate the record
  (re-request file permission only if the user re-saves to the same file). New = empty
  workbench; the first group names it. Save = `showSaveFilePicker` (Chromium) / Blob download
  (fallback); Open = `showOpenFilePicker` (Chromium) / `<input type=file>` (fallback). A
  user-picked *folder* via `showDirectoryPicker` is a nice-to-have, not required — the
  IndexedDB registry already answers "list all past workbenches" with no folder grant.
- **Risks**: (a) File System Access API is Chromium-only → full file UX in Chrome/Edge,
  download/upload in the rest; never block the app on it. (b) handle permission lapses on
  reload → always `queryPermission`→`requestPermission` inside the save button's click.
  (c) stale `objectIds` after object deletion → sanitize on load + on delete. (d) the
  naming rule (workbench = first group's name) is an assumption — confirm with the user.
