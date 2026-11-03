import { describe, expect, it } from "vitest";
import { frameEvent } from "../src/solve/contract";

// The SSE wire form is a spec, not an implementation detail:
//   "event: <name>\n" + "data: <single-line json>\n" + "\n"
// The Node mock server frames events with frameEvent; the browser's native
// EventSource parses the other end. Pinning the exact bytes here is what keeps
// the two sides from silently drifting (a framing bug = the frontend never sees
// a single event, and no pure test of the UI reducer would catch it).
describe("contract.frameEvent (SSE wire form)", () => {
  it("frames the event name, a single-line JSON payload, and a trailing blank line", () => {
    expect(frameEvent({ name: "done", payload: { jobId: "job-1" } })).toBe(
      'event: done\ndata: {"jobId":"job-1"}\n\n'
    );
  });

  it("puts the name on the event line and the JSON on the data line", () => {
    const framed = frameEvent({ name: "start", payload: { jobId: "j", iters: 100 } });
    const lines = framed.split("\n");
    expect(lines[0]).toBe("event: start");
    expect(lines[1]!.startsWith("data: ")).toBe(true);
    expect(JSON.parse(lines[1]!.slice("data: ".length))).toEqual({ jobId: "j", iters: 100 });
  });

  it("keeps the JSON valid when a payload value has special characters (a failed error string)", () => {
    const framed = frameEvent({
      name: "failed",
      payload: { jobId: "j", stage: "solving", error: 'mesh "snappy" failed' },
    });
    const data = JSON.parse(framed.split("\n")[1]!.slice("data: ".length));
    expect(data.error).toBe('mesh "snappy" failed');
  });

  it("frames an iter event (residuals + optional cd)", () => {
    const framed = frameEvent({
      name: "iter",
      payload: { jobId: "j", iter: 5, residuals: { U: 0.1, p: 0.1, k: 0.01, omega: 0.001 }, cd: 1.2 },
    });
    const data = JSON.parse(framed.split("\n")[1]!.slice("data: ".length));
    expect(data).toEqual({
      jobId: "j",
      iter: 5,
      residuals: { U: 0.1, p: 0.1, k: 0.01, omega: 0.001 },
      cd: 1.2,
    });
  });
});
