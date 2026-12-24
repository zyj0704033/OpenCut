import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Connect, type Plugin } from 'vite';
import { createAiProxy } from '../../packages/cli/src/proxy.ts';

const port = Number(process.env.PORT ?? 8700);
// 跨源隔离：让 WebAssembly 多线程与高精度计时可用
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' };

/** 大模型请求经由本应用的服务器转发，用户不必另开程序；只监听本机、只转发到已知的模型服务 */
function aiProxy(): Plugin {
  const install = (server: { middlewares: Connect.Server }) => { const handle = createAiProxy(); server.middlewares.use((req, res, next) => { if (!handle(req, res)) next(); }); };
  return { name: 'opencut-ai-proxy', configureServer: install, configurePreviewServer: install };
}

export default defineConfig({
  plugins: [react(), aiProxy()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { host: '127.0.0.1', port, strictPort: true, headers, ...(process.env.POLL ? { watch: { usePolling: true, interval: 500 } } : {}) },
  preview: { host: '127.0.0.1', port, strictPort: true, headers },
  worker: { format: 'es' },
  build: { target: 'chrome120', sourcemap: true, chunkSizeWarningLimit: 4000 },
});
