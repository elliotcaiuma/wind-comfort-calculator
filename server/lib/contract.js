// The SSE contract — a JS mirror of `app/src/solve/contract.ts`. It is the ONE
// seam between "the thing that runs a solve" (this server, spawning run_case.sh)
// and "the thing that shows it" (the browser's EventSource). The server and the
// TypeScript frontend each carry a copy of `frameEvent`'s wire form; they must
// agree exactly or the swap (mock -> real) would change the client's behaviour.
//
// Event names, in lifecycle order: start, stage, progress, iter, done, failed.
// Wire form: `event: <name>\ndata: <single-line json>\n\n`.

/** The plotted equations — must match the frontend's EQ_KEYS exactly. */
export const EQ_KEYS = ["U", "p", "k", "omega"];

/** Frame one event as its SSE wire string (the trailing blank line terminates
 *  the event per the SSE spec). */
export function frameEvent(ev) {
  return `event: ${ev.name}\ndata: ${JSON.stringify(ev.payload)}\n\n`;
}
