/**
 * Minimal .npz reader for the RTWT building cache format.
 *
 * A .npz is a ZIP archive of .npy files (zlib-compressed). Each .npy is:
 *   magic \x93NUMPY | major | minor | header_len (u16 for v1.0, u64 for v2.0)
 *   | header dict padded to the 64-byte boundary | raw data.
 * The cache writes (all C-order, x-fastest, little-endian):
 *   velocity (N,3) f32 | pressure (N,) f32 | velocity_magnitude (N,) f32
 *   k (N,) f32 | omega (N,) f32   [OPTIONAL — k-ω SST turbulence scalars,
 *                                  present only when the case was sampled
 *                                  with them; the B3 turbulence-viz feed]
 *   EXTENT_MIN (3,) i32 | EXTENT_MAX (3,) i32   [IJK index space]
 * Voxels inside the building are zero-filled by the converter.
 * f8 (float64) arrays are accepted too — the tiny.npz fixture uses them.
 */
import { unzipSync } from "fflate";

export interface CaseNpz {
  /** (N,3) row-major, x-fastest. */
  velocity: Float32Array;
  pressure: Float32Array;
  mag: Float32Array;
  /** k-ω SST turbulent kinetic energy (N,). Absent (undefined) when the case
   *  was not sampled with k — never zero-filled, so B3 can tell "no data" from
   *  "zero TKE". */
  k?: Float32Array;
  /** k-ω SST specific dissipation rate (N,). Absent (undefined) when not
   *  sampled, like {@link k}. */
  omega?: Float32Array;
  /** IJK index bounds, inclusive. extent = (max - min + 1) per axis. */
  extentMin: [number, number, number];
  extentMax: [number, number, number];
}

const MAGIC = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]; // \x93NUMPY

interface NpyHeader {
  dtype: string;
  fortran: boolean;
  shape: number[];
  dataOffset: number; // first data byte within the .npy payload
}

function parseHeader(data: Uint8Array, name: string): NpyHeader {
  if (data.length < 10) throw new Error(`${name}: truncated npy header`);
  for (let i = 0; i < MAGIC.length; i++)
    if (data[i] !== MAGIC[i]) throw new Error(`${name}: bad npy magic`);
  const major = data[6];
  if (major !== 1 && major !== 2)
    throw new Error(`${name}: unsupported npy version ${major}`);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // DataView defaults to BIG-endian — pass littleEndian explicitly
  const hdrLen = major === 1 ? dv.getUint16(8, true) : Number(dv.getBigUint64(8, true));
  if (data.length < 10 + hdrLen) throw new Error(`${name}: truncated npy header text`);
  const text = new TextDecoder("utf-8").decode(data.subarray(10, 10 + hdrLen));
  const dtype = /'descr':\s*'([^']+)'/.exec(text)?.[1];
  if (!dtype) throw new Error(`${name}: npy header missing descr`);
  const fortran = /'fortran_order':\s*(True|False)/.exec(text)?.[1] === "True";
  const shapeSpec = /'shape':\s*\(([^)]*)\)/.exec(text)?.[1];
  if (shapeSpec === undefined) throw new Error(`${name}: npy header missing shape`);
  // numpy writes 1-D shapes as "(24,)" — the trailing comma yields an
  // empty token that must be dropped
  const shape =
    shapeSpec.trim() === ""
      ? [0]
      : shapeSpec
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "")
          .map((s) => Number.parseInt(s, 10));
  if (shape.some((v) => Number.isNaN(v)))
    throw new Error(`${name}: npy header has unparseable shape`);
  return { dtype, fortran, shape, dataOffset: 10 + hdrLen };
}

function nElems(shape: number[]): number {
  return shape.reduce((a, b) => a * b, 1);
}

/** Copy one .npy payload into `out` (f32/f8 → Float32Array, i4 → Int32Array). */
function readNpy(dataIn: Uint8Array, name: string, out: Float32Array | Int32Array): void {
  // fflate arrays are normally exact, but never trust the backing buffer
  const data =
    dataIn.buffer.byteLength === dataIn.byteLength && dataIn.byteOffset === 0
      ? dataIn
      : new Uint8Array(dataIn);
  const h = parseHeader(data, name);
  if (h.fortran) throw new Error(`${name}: fortran_order not supported`);

  // dtype like "<f4", "=f8", "<i4" — endianness, type char, size in bytes
  const { dtype } = h;
  const endian = dtype[0];
  if (endian !== "<" && endian !== "=")
    throw new Error(`${name}: only little-endian arrays supported (${dtype})`);
  const typeChar = dtype[1];
  const typeSize = Number.parseInt(dtype.slice(2), 10);
  const n = nElems(h.shape);
  if (n !== out.length)
    throw new Error(`${name}: shape ${h.shape} does not fit output of length ${out.length}`);
  const off = h.dataOffset;
  if (data.length < off + n * typeSize) throw new Error(`${name}: truncated npy data`);

  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < n; i++) {
    if (typeChar === "f" && typeSize === 4) out[i] = dv.getFloat32(off + 4 * i, true);
    else if (typeChar === "f" && typeSize === 8) out[i] = dv.getFloat64(off + 8 * i, true);
    else if (typeChar === "i" && typeSize === 4)
      (out as Int32Array)[i] = dv.getInt32(off + 4 * i, true);
    else throw new Error(`${name}: unsupported dtype ${dtype}`);
  }
}

export function loadCaseNpz(bytes: Uint8Array): CaseNpz {
  const files = unzipSync(bytes);
  const entry = (k: string): Uint8Array => {
    const f = files[`${k}.npy`];
    if (!f) throw new Error(`npz: missing entry ${k}.npy`);
    return f;
  };
  // turbulence entries are optional — undefined (not an error) when absent
  const maybeEntry = (k: string): Uint8Array | undefined => files[`${k}.npy`];

  // velocity's shape is authoritative: (N,3) — N voxels, x-fastest
  const velData = entry("velocity");
  const velShape = parseHeader(velData, "velocity").shape;
  const n = velShape[0];
  if (n === undefined || velShape[1] !== 3)
    throw new Error(`npz: velocity shape ${velShape} is not (N,3)`);

  const velocity = new Float32Array(n * 3);
  readNpy(velData, "velocity", velocity);
  const pressure = new Float32Array(n);
  readNpy(entry("pressure"), "pressure", pressure);
  const mag = new Float32Array(n);
  readNpy(entry("velocity_magnitude"), "velocity_magnitude", mag);

  // k-ω SST turbulence scalars — read only when the .npz carries them (a case
  // sampled before the k/omega thread-through simply has no k/omega entries)
  const readOptional = (name: "k" | "omega"): Float32Array | undefined => {
    const d = maybeEntry(name);
    if (!d) return undefined;
    const arr = new Float32Array(n);
    readNpy(d, name, arr);
    return arr;
  };
  const k = readOptional("k");
  const omega = readOptional("omega");

  const extentMin = new Int32Array(3);
  readNpy(entry("EXTENT_MIN"), "EXTENT_MIN", extentMin);
  const extentMax = new Int32Array(3);
  readNpy(entry("EXTENT_MAX"), "EXTENT_MAX", extentMax);

  return {
    velocity,
    pressure,
    mag,
    extentMin: triple(extentMin),
    extentMax: triple(extentMax),
    ...(k !== undefined ? { k } : {}),
    ...(omega !== undefined ? { omega } : {}),
  };
}

/** Int32Array(3) → plain tuple (indexed access is `| undefined` under
 *  noUncheckedIndexedAccess; the arrays are created with length 3 above). */
function triple(a: Int32Array): [number, number, number] {
  return [a[0]!, a[1]!, a[2]!];
}
