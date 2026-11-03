import { defineConfig } from "vite";

export default defineConfig({
  // 5174 — 5173 is taken by the RTWT dev environment on this machine.
  // host: true binds 0.0.0.0 so the dev server is reachable from the Windows host
  // when it runs inside a Docker container (localhost alone would stay container-bound).
  server: {
    port: 5174,
    host: true,
    // Stage 5: the real solve server is `node server/server.js` in the `foam`
    // container (port 3000); proxy /api to it so the browser keeps a single
    // :5174 origin and no CORS appears. `foam` resolves only inside the `viewer`
    // container on the compose network — a native-Windows `npm run dev` would
    // ECONNREFUSED here (out of scope; the documented dev flow is docker compose).
    // The dev mock (the old solveMockServer plugin) is gone: the Workbench queue
    // serializes jobs one-at-a-time already, matching the real server's single
    // active job (409), so it swaps behind the same SSE contract with no change.
    proxy: { "/api": { target: "http://foam:3000", changeOrigin: true } },
  },
  build: { outDir: "../public-site", emptyOutDir: true },
});
