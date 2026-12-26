import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Connect, type Plugin } from 'vite';
import { createArenaService } from '../../packages/cli/src/arena/service.ts';
import { createGraphicService } from '../../packages/cli/src/graphic/service.ts';
import { createLiveHub } from '../../packages/cli/src/live/hub.ts';
import { createAiProxy } from '../../packages/cli/src/proxy.ts';
import type { Server } from 'node:http';

const port = Number(process.env.PORT ?? 8700);
// 跨源隔离：让 WebAssembly 多线程与高精度计时可用。不许别的网站嵌入：点一下就可能启动本机的 Agent
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless', 'Content-Security-Policy': "frame-ancestors 'self'" };

/** 大模型请求经由本应用的服务器转发，用户不必另开程序；只监听本机、只转发到已知的模型服务 */
function aiProxy(): Plugin {
  const install = (server: { middlewares: Connect.Server }) => { const handle = createAiProxy(); server.middlewares.use((req, res, next) => { if (!handle(req, res)) next(); }); };
  return { name: 'opencut-ai-proxy', configureServer: install, configurePreviewServer: install };
}

/** 让本机的智能体（Claude Code、Codex 等）直接操作打开着的页面 */
function liveHub(): Plugin {
  const install = (server: { middlewares: Connect.Server; httpServer: unknown }) => {
    if (!server.httpServer) return;
    const hub = createLiveHub({ root: fileURLToPath(new URL('../../', import.meta.url)) });
    hub.attach(server.httpServer as Server);
    server.middlewares.use((req, res, next) => { if (!hub.handle(req, res)) next(); });
  };
  return { name: 'opencut-live', configureServer: install, configurePreviewServer: install };
}

/** 用用户自己安装的 Remotion 渲染动效片段 */
function graphics(): Plugin {
  const install = (server: { middlewares: Connect.Server; httpServer: unknown }) => {
    const service = createGraphicService();
    (server.httpServer as Server | null)?.once('close', () => service.close());
    server.middlewares.use((req, res, next) => { if (!service.handle(req, res)) next(); });
  };
  return { name: 'opencut-graphics', configureServer: install, configurePreviewServer: install };
}

/** 评测页面用：列出可比较的版本，在本机启动 claude 或 codex */
function arena(): Plugin {
  const install = (server: { middlewares: Connect.Server; httpServer: unknown }) => {
    if (!server.httpServer) return;
    const service = createArenaService({ root: fileURLToPath(new URL('../../', import.meta.url)) });
    service.attach(server.httpServer as Server);
    server.middlewares.use((req, res, next) => { if (!service.handle(req, res)) next(); });
  };
  return { name: 'opencut-arena', configureServer: install, configurePreviewServer: install };
}

export default defineConfig({
  plugins: [react(), aiProxy(), liveHub(), graphics(), arena()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { host: '127.0.0.1', port, strictPort: true, headers, ...(process.env.POLL ? { watch: { usePolling: true, interval: 500 } } : {}) },
  preview: { host: '127.0.0.1', port, strictPort: true, headers },
  worker: { format: 'es' },
  build: { target: 'chrome120', sourcemap: true, chunkSizeWarningLimit: 4000 },
});
