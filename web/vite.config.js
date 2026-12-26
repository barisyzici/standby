import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: { fs: { allow: ['..'] } },
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 2000,
    rolldownOptions: { input: ['index', 'launch'].map((page) => fileURLToPath(new URL(`${page}.html`, import.meta.url))) },
  },
});
