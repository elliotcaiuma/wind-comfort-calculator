// Map the frontend's BakeConfig -> the make_case.py `--geometry` argv. Pure so a
// node test pins the field mapping (and a future k-ε / free-air pass extends it
// in one place). The server writes the uploaded PLY to a temp path and passes it
// as --geometry; everything else is a straight rename of a BakeConfig field.
//
// Coordinate note (the user's "change it back" correction): the BakeConfig fields
// are already FOAM z-up — flip/scale/domain offsets go to make_case.py verbatim,
// which applies them via transform_geometry (no three.js remap anywhere).

/** A one-line reason the config can't be solved yet, or null when it's supported.
 *  The Stage 5 frontend blocks these same configs before POSTing; this is the
 *  server-side backstop (defense-in-depth, never a silent clamp). */
export function unsupportedReason(config) {
  if (config.turbulenceModel !== "kOmegaSST") {
    return "k-ε not solved yet (k-ω SST only)";
  }
  // (free-air was a restriction too — a ground-off object now SOLVES as a body
  // in a uniform freestream: make_case.py opens the domain floor to the
  // freestream (no solid surface below), so the ground branch is gone.
  // boundary-layer-off was removed the same way — it is always on.)
  return null;
}

/** Build the make_case.py argv for an uploaded-geometry case. */
export function configToArgs(config, plyPath, caseDir, procs) {
  const { flip, domain } = config;
  return [
    "--case-dir", caseDir,
    "--geometry", plyPath,
    "--object-id", config.objectId,
    "--scale", String(config.scale),
    "--flip", String(flip.x), String(flip.y), String(flip.z),
    "--domain-offsets",
    String(domain.px), String(domain.nx), String(domain.py),
    String(domain.ny), String(domain.pz), String(domain.nz),
    "--mesh-zones", JSON.stringify(config.meshZones),
    "--mesh-method", String(config.meshMethod ?? "snappy"),
    "--speed", String(config.windSpeed),
    "--az", String(config.windAzimuth),
    "--el", String(config.windElevation),
    "--float", String(config.floatHeight),
    // 1 = grounded (base seats at --float), 0 = free-air (z-midpoint centred).
    // Number(true)=1 / Number(false)=0, matching make_case.py --ground.
    "--ground", String(Number(config.ground)),
    "--iters", String(config.iterations),
    "--procs", String(procs),
  ];
}
