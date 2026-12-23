import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const port = Number(process.env.PORT ?? 8700);
// 跨源隔离：让 WebAssembly 多线程与高精度计时可用
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' };

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { host: '127.0.0.1', port, strictPort: true, headers, ...(process.env.POLL ? { watch: { usePolling: true, interval: 500 } } : {}) },
  preview: { host: '127.0.0.1', port, strictPort: true, headers },
  worker: { format: 'es' },
  build: { target: 'chrome120', sourcemap: true, chunkSizeWarningLimit: 4000 },
});
