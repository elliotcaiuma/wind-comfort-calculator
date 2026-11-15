// Phase 7 S3: the mesh-relevant config subset (src/data/meshConfig.ts) — pure /
// node-testable. `meshConfigOf` extracts the fields a snapped mesh actually
// depends on (geometry + placement + meshing knobs); `meshConfigEqual` decides
// whether a stored mesh still matches the current setup (a wind/sweep/fluid/
// iterations change is INVISIBLE — it changes the FIELD, not constant/polyMesh);
// `meshBuildConfig` re-derives the `domain` offsets the mesh-only POST needs
// (server make_case.py reads `config.domain`, not `domainMult`).

import { describe, expect, it } from "vitest";
import {
  defaultBakeConfig,
  multiplierOffsets,
  placeFlipped,
  scaleBox,
} from "../src/data/bakeConfig";
import {
  MESH_FORMAT_VERSION,
  meshBuildConfig,
  meshConfigEqual,
  meshConfigOf,
  meshMatchesConfig,
  objectAndDomainEqual,
  type MeshConfigSubset,
} from "../src/data/meshConfig";
import type { BBox } from "../src/viewer/geometry";

// A grounded tower, base at z=0, centred in x/y — the same fixture shape as
// meshPreview.test.ts (placed dims 42 × 21 × 22 m).
const bbox: BBox = { min: [-21, -10.5, 0], max: [21, 10.5, 22] };

describe("meshConfigOf", () => {
  it("extracts exactly the mesh-relevant fields and deep-copies the composites", () => {
    const cfg = defaultBakeConfig("obj", 42, 0);
    const sub = meshConfigOf(cfg);
    expect(sub).toEqual({
      scale: cfg.scale,
      flip: { ...cfg.flip },
      ground: cfg.ground,
      floatHeight: cfg.floatHeight,
      domainMult: { ...cfg.domainMult },
      domainInc: { ...cfg.domainInc },
      meshZones: { ...cfg.meshZones },
      meshMethod: cfg.meshMethod,
      boundaryLayer: cfg.boundaryLayer,
      formatVersion: MESH_FORMAT_VERSION,
    });
    // mutating the source's composites must NOT leak into the stored subset
    cfg.flip.x = 1;
    cfg.domainMult.px = 99;
    expect(sub.flip.x).toBe(0);
    expect(sub.domainMult.px).not.toBe(99);
  });
});

describe("meshConfigEqual", () => {
  const base = defaultBakeConfig("obj", 42, 0);

  it("is true for two identical subsets", () => {
    expect(meshConfigEqual(meshConfigOf(base), meshConfigOf(base))).toBe(true);
  });

  it("ignores wind / sweep / fluid / iterations / turbulenceModel (field-only changes)", () => {
    const changed = {
      ...base,
      windSpeed: 25,
      windAzimuth: 180,
      windElevation: 45,
      sweepSpeed: { enabled: true, end: 30, steps: 5 },
      sweepPhi: { enabled: true, end: 315, steps: 7 },
      fluid: { density: 998, viscosity: 1e-3 },
      iterations: 3000,
      turbulenceModel: "kEpsilon" as const,
    };
    expect(meshConfigEqual(meshConfigOf(base), meshConfigOf(changed))).toBe(true);
  });

  it("catches a scale change", () => {
    expect(meshConfigEqual(meshConfigOf(base), meshConfigOf({ ...base, scale: 2 }))).toBe(false);
  });

  it("catches a flip change", () => {
    expect(
      meshConfigEqual(meshConfigOf(base), meshConfigOf({ ...base, flip: { x: 1, y: 0, z: 0 } }))
    ).toBe(false);
  });

  it("catches a ground / floatHeight change", () => {
    expect(meshConfigEqual(meshConfigOf(base), meshConfigOf({ ...base, ground: false }))).toBe(false);
    expect(
      meshConfigEqual(meshConfigOf(base), meshConfigOf({ ...base, floatHeight: 5 }))
    ).toBe(false);
  });

  it("normalises floatHeight away for a free-air object (the mesh ignores it when not grounded)", () => {
    // Grounded: floatHeight still matters (it seats the object above z=0).
    expect(
      meshConfigEqual(meshConfigOf(base), meshConfigOf({ ...base, floatHeight: 5 }))
    ).toBe(false);
    // Free-air: a stored floatHeight is inert (meshBuildConfig drops it to 0),
    // so the subset must too — otherwise builtFor (normalised) ≠ raw config and
    // a valid current build would read "not built".
    const free = { ...base, ground: false, floatHeight: 5 };
    expect(meshConfigEqual(meshConfigOf(free), meshConfigOf({ ...free, floatHeight: 0 }))).toBe(true);
    expect(meshConfigEqual(meshConfigOf(free), meshConfigOf({ ...free, floatHeight: 9 }))).toBe(true);
  });

  it("catches a domain multiplier or increment change (any single axis)", () => {
    expect(
      meshConfigEqual(
        meshConfigOf(base),
        meshConfigOf({ ...base, domainMult: { ...base.domainMult, py: 8 } })
      )
    ).toBe(false);
    expect(
      meshConfigEqual(
        meshConfigOf(base),
        meshConfigOf({ ...base, domainInc: { ...base.domainInc, nz: 10 } })
      )
    ).toBe(false);
  });

  it("catches a meshing-method change (snappy ⇄ polyhedral — a different topology)", () => {
    expect(
      meshConfigEqual(meshConfigOf(base), meshConfigOf({ ...base, meshMethod: "polyhedral" }))
    ).toBe(false);
    expect(
      meshConfigEqual(
        meshConfigOf({ ...base, meshMethod: "polyhedral" }),
        meshConfigOf({ ...base, meshMethod: "snappy" })
      )
    ).toBe(false);
  });

  it("catches a base-cell / surface-% / boundary-layer change", () => {
    expect(
      meshConfigEqual(
        meshConfigOf(base),
        meshConfigOf({ ...base, meshZones: { ...base.meshZones, baseCell: 4 } })
      )
    ).toBe(false);
    // surface to "fine" (25% = level 2) differs from the default medium (50% =
    // level 1) → a different mesh.
    expect(
      meshConfigEqual(
        meshConfigOf(base),
        meshConfigOf({ ...base, meshZones: { ...base.meshZones, surface: 25 } })
      )
    ).toBe(false);
    expect(
      meshConfigEqual(meshConfigOf(base), meshConfigOf({ ...base, boundaryLayer: false }))
    ).toBe(false);
  });

  it("reuses a mesh across a free-% re-dial that snaps to the same level (no spurious re-mesh)", () => {
    // 48% and 52% both snap to level 1 (50%) → the same buildable mesh, so the
    // stored builtFor must read as REUSED, not superseded. The client half of the
    // server meshKeyOf mirror (server/test/mesh.test.js) — both sides snap.
    const a = { ...base, meshZones: { ...base.meshZones, wake: 48 } };
    const b = { ...base, meshZones: { ...base.meshZones, wake: 52 } };
    expect(meshConfigEqual(meshConfigOf(a), meshConfigOf(b))).toBe(true);
    // ...but a % that crosses into a different level (25% = level 2) supersedes.
    const c = { ...base, meshZones: { ...base.meshZones, wake: 25 } };
    expect(meshConfigEqual(meshConfigOf(a), meshConfigOf(c))).toBe(false);
  });

  it("treats a pre-S6/S7 stored subset (no/old meshZones) as superseded, not a crash", () => {
    // A S3-era IndexedDB `builtFor` has the old shape (elementSize +
    // meshRefinement, no meshZones), and a S6-era one has the nested
    // {background/wake/surface:{size,refine}} shape. zonesEqual must return false
    // (its mesh was built under the old recipe — superseded), NOT dereference
    // undefined and throw: the first SETUP visit after the S7 update would
    // otherwise crash in renderMeshStatus → meshConfigEqual.
    const legacy = { ...meshConfigOf(base), meshZones: undefined } as unknown as MeshConfigSubset;
    expect(meshConfigEqual(meshConfigOf(base), legacy)).toBe(false);
    expect(meshConfigEqual(legacy, meshConfigOf(base))).toBe(false);
    const nested = {
      ...meshConfigOf(base),
      meshZones: { background: { size: 2.1, refine: "coarse" }, wake: { size: 2.1, refine: "medium" }, surface: { size: 2.1, refine: "medium" } },
    } as unknown as MeshConfigSubset;
    expect(meshConfigEqual(meshConfigOf(base), nested)).toBe(false);
  });

  it("treats a stored builtFor from an older mesh-builder revision as superseded", () => {
    // A mesh built before MESH_FORMAT_VERSION existed (no formatVersion), or
    // under an older revision, must read as superseded — its mesh reflects the
    // OLD mesh-building code (e.g. the pre-@ZMIN@ free-air blockMesh that cut the
    // object in half), so it must be rebuilt, not reused.
    const missing = { ...meshConfigOf(base), formatVersion: undefined } as unknown as MeshConfigSubset;
    expect(meshConfigEqual(meshConfigOf(base), missing)).toBe(false);
    expect(meshConfigEqual(missing, meshConfigOf(base))).toBe(false);
    const older = { ...meshConfigOf(base), formatVersion: "v1" } as unknown as MeshConfigSubset;
    expect(meshConfigEqual(meshConfigOf(base), older)).toBe(false);
  });
});

describe("objectAndDomainEqual", () => {
  const base = defaultBakeConfig("obj", 42, 0);

  it("is true for two identical subsets", () => {
    expect(objectAndDomainEqual(meshConfigOf(base), meshConfigOf(base))).toBe(true);
  });

  it("catches an object / placement / domain change (the invalidation-warning trigger)", () => {
    expect(objectAndDomainEqual(meshConfigOf(base), meshConfigOf({ ...base, scale: 2 }))).toBe(false);
    expect(
      objectAndDomainEqual(meshConfigOf(base), meshConfigOf({ ...base, flip: { x: 1, y: 0, z: 0 } }))
    ).toBe(false);
    expect(objectAndDomainEqual(meshConfigOf(base), meshConfigOf({ ...base, ground: false }))).toBe(
      false
    );
    expect(
      objectAndDomainEqual(meshConfigOf(base), meshConfigOf({ ...base, floatHeight: 5 }))
    ).toBe(false);
    expect(
      objectAndDomainEqual(
        meshConfigOf(base),
        meshConfigOf({ ...base, domainMult: { ...base.domainMult, py: 8 } })
      )
    ).toBe(false);
    expect(
      objectAndDomainEqual(
        meshConfigOf(base),
        meshConfigOf({ ...base, domainInc: { ...base.domainInc, nz: 10 } })
      )
    ).toBe(false);
  });

  it("IGNORES the meshing knobs (cell %s + boundary layer) and the field-only settings", () => {
    // A cell-% or boundary-layer change re-meshes the SAME region — it is NOT an
    // object/domain invalidation, so the warning must not fire on it.
    expect(
      objectAndDomainEqual(
        meshConfigOf(base),
        meshConfigOf({ ...base, meshZones: { ...base.meshZones, baseCell: 4 } })
      )
    ).toBe(true);
    expect(
      objectAndDomainEqual(
        meshConfigOf(base),
        meshConfigOf({ ...base, meshZones: { ...base.meshZones, surface: 25 } })
      )
    ).toBe(true);
    expect(
      objectAndDomainEqual(meshConfigOf(base), meshConfigOf({ ...base, boundaryLayer: false }))
    ).toBe(true);
    // field-only (wind/sweep/fluid/iterations) are not even in the subset → invisible.
    expect(
      objectAndDomainEqual(
        meshConfigOf(base),
        meshConfigOf({ ...base, windSpeed: 25, iterations: 3000 })
      )
    ).toBe(true);
  });
});

describe("meshBuildConfig", () => {
  it("re-derives `domain` from the per-axis multipliers (drift-free from the solved case)", () => {
    const d = defaultBakeConfig("obj", 42, 0);
    const cfg = { ...d, domainMult: { ...d.domainMult, px: 6 } };
    const built = meshBuildConfig(cfg, bbox);
    const placed = placeFlipped(
      scaleBox(bbox, cfg.scale),
      cfg.flip,
      cfg.floatHeight,
      cfg.ground
    );
    const expected = multiplierOffsets(placed, cfg.domainMult, cfg.domainInc, cfg.ground);
    expect(built.domain).toEqual(expected);
  });

  it("keeps the mesh-relevant subset identical to the input config", () => {
    const cfg = defaultBakeConfig("obj", 42, 0);
    const built = meshBuildConfig(cfg, bbox);
    expect(meshConfigEqual(meshConfigOf(cfg), meshConfigOf(built))).toBe(true);
  });
});

describe("meshMatchesConfig (SOLVING mesh gate)", () => {
  const cfg = defaultBakeConfig("obj", 42, 0);

  it("is false when no mesh record exists (undefined / null)", () => {
    expect(meshMatchesConfig(undefined, cfg)).toBe(false);
    expect(meshMatchesConfig(null, cfg)).toBe(false);
  });

  it("is true when the stored builtFor was built from this exact config", () => {
    expect(meshMatchesConfig(meshConfigOf(cfg), cfg)).toBe(true);
  });

  it("stays true across wind / sweep / fluid edits (field-only — same mesh)", () => {
    const built = meshConfigOf(cfg);
    expect(meshMatchesConfig(built, { ...cfg, windSpeed: 15 })).toBe(true);
    expect(meshMatchesConfig(built, { ...cfg, windAzimuth: 90 })).toBe(true);
    expect(meshMatchesConfig(built, { ...cfg, windElevation: 5 })).toBe(true);
    expect(meshMatchesConfig(built, { ...cfg, fluid: { density: 1000, viscosity: 0.001 } })).toBe(
      true
    );
  });

  it("is false when a meshing knob moved (the mesh is stale — rebuild first)", () => {
    const built = meshConfigOf(cfg);
    expect(meshMatchesConfig(built, { ...cfg, scale: cfg.scale * 2 })).toBe(false);
    expect(
      meshMatchesConfig(built, { ...cfg, meshZones: { ...cfg.meshZones, baseCell: 0.5 } })
    ).toBe(false);
    expect(meshMatchesConfig(built, { ...cfg, ground: !cfg.ground })).toBe(false);
  });

  it("is false for a superseded format version (an older mesh-builder's record)", () => {
    const built = { ...meshConfigOf(cfg), formatVersion: "v3" };
    expect(meshMatchesConfig(built, cfg)).toBe(false);
  });
});
