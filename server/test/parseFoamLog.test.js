import { test } from "node:test";
import assert from "node:assert/strict";

import { reduceResiduals, createFoamLogParser, parseFoamLog } from "../lib/parseFoamLog.js";

// A realistic v2412 log.simpleFoam: one `Time = N` line, then one `Solving for`
// line per equation (Ux/Uy/Uz, p, k, omega), then bookkeeping.
function logFor(iters) {
  const lines = [];
  for (let n = 1; n <= iters; n++) {
    lines.push(`Time = ${n}`);
    lines.push("");
    const u = 1e-1 / n;
    lines.push(`DILUPBiCGStab:  Solving for Ux, Initial residual = ${u}, Final residual = 1e-6, No Iterations 1`);
    lines.push(`DILUPBiCGStab:  Solving for Uy, Initial residual = ${(u * 0.8).toFixed(6)}, Final residual = 1e-6, No Iterations 1`);
    lines.push(`DILUPBiCGStab:  Solving for Uz, Initial residual = ${(u * 0.9).toFixed(6)}, Final residual = 1e-6, No Iterations 1`);
    lines.push(`GAMG:  Solving for p, Initial residual = ${(u * 0.5).toFixed(6)}, Final residual = 1e-7, No Iterations 2`);
    lines.push(`smoothSolver:  Solving for k, Initial residual = ${(u * 0.3).toFixed(6)}, Final residual = 1e-7, No Iterations 1`);
    lines.push(`smoothSolver:  Solving for omega, Initial residual = ${(u * 0.2).toFixed(6)}, Final residual = 1e-7, No Iterations 1`);
    lines.push(`ExecutionTime = 0.1 s  ClockTime = 0 s`);
    lines.push("");
  }
  return lines.join("\n");
}

test("reduceResiduals collapses Ux/Uy/Uz to their max and passes p/k/omega through", () => {
  const out = reduceResiduals({ Ux: 0.1, Uy: 0.08, Uz: 0.09, p: 0.05, k: 0.03, omega: 0.02 });
  assert.deepEqual(out, { U: 0.1, p: 0.05, k: 0.03, omega: 0.02 });
});

test("reduceResiduals tolerates a subset (a missing velocity component)", () => {
  assert.deepEqual(reduceResiduals({ Ux: 0.1, p: 0.05 }), { U: 0.1, p: 0.05 });
  assert.deepEqual(reduceResiduals({}), {});
});

test("reduceResiduals ignores non-contract fields (e.g. k-ε's epsilon)", () => {
  const out = reduceResiduals({ Ux: 0.1, p: 0.05, epsilon: 0.04 });
  assert.deepEqual(out, { U: 0.1, p: 0.05 });
});

test("parseFoamLog emits one point per iteration, U = max velocity component", () => {
  const points = parseFoamLog(logFor(3));
  assert.equal(points.length, 3);
  assert.equal(points[0].iter, 1);
  assert.ok(Math.abs(points[0].residuals.U - 0.1) < 1e-9);
  assert.equal(points[1].iter, 2);
  assert.ok(Math.abs(points[1].residuals.U - 0.05) < 1e-9); // 0.1/2
  assert.equal(points[2].iter, 3);
  // Ux at iter 3 is 0.1/3; Uy 0.8×, Uz 0.9× → max is Ux = 0.1/3
  assert.ok(Math.abs(points[2].residuals.U - 0.1 / 3) < 1e-9);
});

test("parseFoamLog flushes the final iteration without a trailing Time line", () => {
  // A log that ends right after the last iteration's equations (no next `Time =`).
  const text = [
    "Time = 1",
    "DILUPBiCGStab:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-6, No Iterations 1",
    "GAMG:  Solving for p, Initial residual = 0.05, Final residual = 1e-7, No Iterations 2",
    "",
  ].join("\n");
  const points = parseFoamLog(text);
  assert.equal(points.length, 1);
  assert.equal(points[0].iter, 1);
  assert.deepEqual(points[0].residuals, { U: 0.1, p: 0.05 });
});

test("createFoamLogParser is streaming: feed() returns points incrementally", () => {
  const p = createFoamLogParser();
  assert.equal(p.feed("Time = 1"), null);
  assert.equal(p.feed("  Solving for Ux, Initial residual = 0.1, Final residual = 1e-6, No Iterations 1"), null);
  assert.equal(p.feed("  Solving for p, Initial residual = 0.05, Final residual = 1e-7, No Iterations 2"), null);
  // the next Time line closes iteration 1
  const point = p.feed("Time = 2");
  assert.deepEqual(point, { iter: 1, residuals: { U: 0.1, p: 0.05 } });
});
