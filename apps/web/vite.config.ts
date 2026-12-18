import { resolve } from 'node:path';
import { defineConfig, type ProxyOptions } from 'vite';

const API = `http://localhost:${process.env.PORT ?? 8787}`;

/**
 * 開發伺服器對區網開放（host: true），代理轉送時一律從 127.0.0.1 發出。
 * 把真正的來源位址放進 x-polaris-client（覆寫使用者自帶的同名標頭），
 * 後端才能分辨「本機編輯者」與「同一個 Wi-Fi 的手機」。
 */
const tagClient: ProxyOptions['configure'] = proxy => {
  proxy.on('proxyReq', (proxyReq, req) => {
    proxyReq.setHeader('x-polaris-client', req.socket.remoteAddress ?? '');
  });
};

export default defineConfig({
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': { target: API, configure: tagClient },
      '/ws': { target: API, ws: true },
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        editor: resolve(import.meta.dirname, 'editor.html'),
      },
    },
  },
});
