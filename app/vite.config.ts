import { defineConfig } from 'vite';

export default defineConfig({
  // 5174 — 5173 is taken by the RTWT dev environment on this machine
  server: { port: 5174 },
  build: { outDir: '../public-site', emptyOutDir: true },
});
