// 静态托管构建产物，供浏览器测试使用。node serve.mjs <目录> <端口>
// 不用 vite preview：它按项目加锁，同时只能开一个
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { createGraphicService } from '../../packages/cli/src/graphic/service.ts';
import { createArenaService } from '../../packages/cli/src/arena/service.ts';
import { createLiveHub } from '../../packages/cli/src/live/hub.ts';
import { createAiProxy } from '../../packages/cli/src/proxy.ts';

const [root, port] = [process.argv[2], Number(process.argv[3])];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json', '.woff2': 'font/woff2', '.opus': 'audio/ogg', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.png': 'image/png' };

const repo = join(import.meta.dirname, '../..'), aiProxy = createAiProxy(), live = createLiveHub({ root: repo }), graphics = createGraphicService(), arena = createArenaService({ root: repo });
const server = createServer((req, res) => {
  if (aiProxy(req, res) || live.handle(req, res) || graphics.handle(req, res) || arena.handle(req, res)) return;
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = join(root, path.endsWith('/') ? `${path}index.html` : path);
  let size;
  try { const s = statSync(file); if (!s.isFile()) throw new Error(); size = s.size; } catch { res.writeHead(404).end(); return; }
  const headers = { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless', 'Content-Security-Policy': "frame-ancestors 'self'", 'Accept-Ranges': 'bytes', 'Cache-Control': path.startsWith('/assets/') ? 'max-age=31536000' : 'no-cache' };
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const start = range ? Number(range[1]) : 0, end = range?.[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': Math.max(0, end - start + 1), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) });
  if (req.method === 'HEAD' || size === 0) { res.end(); return; }
  createReadStream(file, { start, end }).pipe(res);
});
live.attach(server); arena.attach(server);
server.listen(port, '127.0.0.1');
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => process.exit());
