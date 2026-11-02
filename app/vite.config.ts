import { defineConfig } from 'vite';

export default defineConfig({
  // 5174 — 5173 is taken by the RTWT dev environment on this machine.
  // host: true binds 0.0.0.0 so the dev server is reachable from the Windows host
  // when it runs inside a Docker container (localhost alone would stay container-bound).
  server: { port: 5174, host: true },
  build: { outDir: '../public-site', emptyOutDir: true },
});
