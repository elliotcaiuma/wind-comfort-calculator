// Tail a growing file: poll every `intervalMs` and feed each new COMPLETE line to
// `onLine`. A trailing partial line (still being written) is held until the next
// poll completes it. This is the non-pure (fs) companion to the pure log parser:
// it only does byte-offset bookkeeping, never interprets a line.
import fs from "node:fs";

/** Start tailing `path`. Returns `{ stop(), flush() }` — `stop` clears the poller,
 *  `flush` feeds any held partial line (call at end-of-stream). */
export function tailFile(path, onLine, intervalMs = 200) {
  let offset = 0;
  let partial = "";

  const timer = setInterval(() => {
    let fd;
    try {
      fd = fs.openSync(path, "r");
    } catch {
      return; // file not there yet (e.g. before simpleFoam starts writing)
    }
    try {
      const stat = fs.fstatSync(fd);
      if (stat.size < offset) offset = 0; // truncated / restarted
      if (stat.size > offset) {
        const buf = Buffer.alloc(stat.size - offset);
        fs.readSync(fd, buf, 0, buf.length, offset);
        offset = stat.size;
        partial += buf.toString("utf8");
        const lines = partial.split("\n");
        partial = lines.pop();
        for (const line of lines) onLine(line);
      }
    } finally {
      fs.closeSync(fd);
    }
  }, intervalMs);

  return {
    stop() {
      clearInterval(timer);
    },
    flush() {
      if (partial) {
        const l = partial;
        partial = "";
        onLine(l);
      }
    },
  };
}
