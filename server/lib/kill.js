// Terminate a solve's process tree (Phase 7 S4, user-requested "Terminate").
//
// The job's child is the `bash run_case.sh` script; its children are
// decomposePar → mpirun → N simpleFoam ranks, plus the python stages. Killing
// only the direct child orphans every rank (they keep burning CPU and hold the
// case files), so the tree has to be walked.
//
// NOT a process-group kill: a spawn()ed child WITHOUT `detached: true` shares
// the server's own process group (Linux session leader = the node process,
// PGID = node's PID), so `process.kill(-pid)` on the child's group would kill
// the server itself. Instead the kernel's live tree under
// /proc/<pid>/task/<pid>/children (Linux — where the server actually runs, in
// the foam container) is walked depth-first and every PID gets SIGTERM;
// mpirun's own TERM handling tears down its ranks as a second, redundant pass.
//
// Off-Linux (host dev, where there is no /proc) the walk degrades to
// signalling the direct child only — still honest: the bash script exits and
// its in-flight step dies with it. SIGTERM, not KILL: OpenFOAM handles TERM
// cleanly (flushes, exits non-zero), which is what makes the exit handler's
// "terminated" path fire.
//
// Pure over the OS (node-tested — see test/kill.test.js).

import fs from "node:fs";

/** The direct children of `pid` per /proc, or [] (no /proc, or gone). */
function childrenOf(pid) {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8");
    return raw
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

/** Signal SIGTERM to the whole tree rooted at `pid` (descendants first, so a
 *  child dies while its parent still holds it — no re-parenting surprises
 *  mid-walk). Returns how many PIDs were signalled (1 = only the root was
 *  reachable, 0 is impossible — the root is always in the list). */
export function killTree(pid) {
  const tree = [];
  const visit = (p) => {
    for (const c of childrenOf(p)) visit(c);
    tree.push(p);
  };
  visit(pid);
  for (const p of tree) {
    try {
      process.kill(p, "SIGTERM");
    } catch {
      /* already gone (ESRCH) — the race between the walk and the kill */
    }
  }
  return tree.length;
}
