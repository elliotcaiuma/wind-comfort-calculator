// P3.1: parseBuildingPly is the buffer-based PLY seam shared by the baked-case
// loader (loadBuildingPly = fetch → parse) and the Phase 3 upload path (parse a
// File.arrayBuffer directly). Pure of the DOM/WebGL — it only uses PLYLoader +
// BufferGeometry — so the FOAM→three remap and the returned FOAM bbox are
// node-testable, the same way buildWindIndicator is fact-checked here.
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { parseBuildingPly } from "../src/viewer/building";

// A tiny ASCII PLY: 4 vertices (FOAM coords, base at z=0) + 1 quad face.
// FOAM vertices: (0,0,0) (2,0,0) (2,3,0) (0,3,4) → bbox x[0,2] y[0,3] z[0,4].
const TINY_PLY = [
  "ply",
  "format ascii 1.0",
  "element vertex 4",
  "property float x",
  "property float y",
  "property float z",
  "element face 1",
  "property list uchar int vertex_indices",
  "end_header",
  "0 0 0",
  "2 0 0",
  "2 3 0",
  "0 3 4",
  "4 0 1 2 3",
].join("\n");

const buf = (s: string): ArrayBuffer =>
  new TextEncoder().encode(s).buffer as ArrayBuffer;

const near3 = (got: readonly number[], want: readonly number[]): void => {
  expect(got[0]).toBeCloseTo(want[0]!, 9);
  expect(got[1]).toBeCloseTo(want[1]!, 9);
  expect(got[2]).toBeCloseTo(want[2]!, 9);
};

// vertex i of the parsed mesh, in three coordinates.
const at = (mesh: THREE.Mesh, i: number): [number, number, number] => {
  const p = mesh.geometry.attributes.position as THREE.BufferAttribute;
  return [p.getX(i), p.getY(i), p.getZ(i)];
};

// A well-formed PLY header with zero vertices — a file that isn't a building.
// PLYLoader parses it to an empty geometry without throwing, so the seam must.
const EMPTY_PLY = ["ply", "format ascii 1.0", "element vertex 0", "end_header"].join("\n");

describe("parseBuildingPly", () => {
  it("throws on a PLY with no vertices (a building is never empty)", () => {
    expect(() => parseBuildingPly(buf(EMPTY_PLY))).toThrow(/no vertices/);
  });

  it("returns the FOAM bbox (pre-remap) + a three.js-remapped mesh", () => {
    const { bbox, mesh } = parseBuildingPly(buf(TINY_PLY));
    near3(bbox.min, [0, 0, 0]);
    near3(bbox.max, [2, 3, 4]);
    // FOAM (x,y,z) -> three (x, z, -y):
    near3(at(mesh, 0), [0, 0, 0]); // (0,0,0)
    near3(at(mesh, 2), [2, 0, -3]); // (2,3,0)
    mesh.geometry.dispose();
  });

  it("applies zOffset to both the remap and the FOAM bbox", () => {
    const { bbox, mesh } = parseBuildingPly(buf(TINY_PLY), 1);
    near3(bbox.min, [0, 0, 1]);
    near3(bbox.max, [2, 3, 5]);
    // (2,3,0) + 1 = (2,3,1) -> three (2, 1, -3)
    near3(at(mesh, 2), [2, 1, -3]);
    mesh.geometry.dispose();
  });

  it("remaps a known FOAM vertex to three.js coordinates (x,y,z → x,z,−y)", () => {
    const { mesh } = parseBuildingPly(buf(TINY_PLY));
    // vertex 3 = FOAM (0,3,4) -> three (0, 4, -3)
    near3(at(mesh, 3), [0, 4, -3]);
    mesh.geometry.dispose();
  });
});
