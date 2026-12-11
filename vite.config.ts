import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset URLs, so the build works at any path (GitHub Pages serves it under /recap-reader/).
  base: './',
  server: { host: true },
  build: { target: 'es2022' },
  // The WebLLM worker imports a large, code-split library.
  worker: { format: 'es' },
});
