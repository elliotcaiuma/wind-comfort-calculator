// Coordinate mapping FOAM -> three.js. Both are right-handed; three is
// y-up. Single source of truth for every geometry builder (PHASE-1-VIEWER.md).

/** (x, y, z)_foam -> (x, z, -y)_three. Foam +z (up) -> three +y (up);
 *  a proper rotation (det +1), so lengths, angles and handedness are
 *  preserved. */
export function foamToThree(v: [number, number, number]): [
  number,
  number,
  number
] {
  return [v[0], v[2], -v[1]];
}
