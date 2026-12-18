import { defineConfig } from 'vite';

const API = `http://localhost:${process.env.PORT ?? 8787}`;

export default defineConfig({
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': API,
      '/ws': { target: API, ws: true },
    },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
