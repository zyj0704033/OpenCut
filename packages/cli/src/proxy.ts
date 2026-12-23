import { createServer, type Server } from 'node:http';

/**
 * 有些模型服务不允许浏览器直接访问。这个本地转发只监听本机、只转发到启动时指定的一个地址，
 * 并补上浏览器需要的跨域响应头。密钥由请求自带，不保存也不记录。
 */
export function createProxy(target: string, allowedOrigins: RegExp = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/): Server {
  const base = new URL(target);
  if (base.protocol !== 'https:' && base.protocol !== 'http:') throw new Error('目标地址应以 http:// 或 https:// 开头');
  const prefix = base.pathname.replace(/\/$/, '');
  return createServer((request, response) => {
    void (async () => {
      const origin = request.headers.origin;
      // 其他网站也能向本机端口发请求，只放行本机页面
      if (origin && !allowedOrigins.test(origin)) { response.writeHead(403).end('origin not allowed'); return; }
      const cors = { 'access-control-allow-origin': origin ?? '*', 'access-control-allow-headers': request.headers['access-control-request-headers'] ?? '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-max-age': '86400', vary: 'origin' };
      if (request.method === 'OPTIONS') { response.writeHead(204, cors).end(); return; }
      const abort = new AbortController();
      response.on('close', () => abort.abort());
      try {
        const headers = new Headers();
        for (const [k, v] of Object.entries(request.headers)) if (v !== undefined && !/^(host|origin|referer|connection|content-length|accept-encoding|cookie|sec-.*)$/.test(k)) headers.set(k, String(v));
        const url = new URL(base.origin);
        const [path, search] = (request.url ?? '/').split('?');
        url.pathname = prefix + path!; url.search = search ? `?${search}` : '';
        const chunks: Buffer[] = [];
        for await (const c of request) chunks.push(c as Buffer);
        const r = await fetch(url, { method: request.method ?? 'GET', headers, signal: abort.signal, redirect: 'manual', ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
        response.writeHead(r.status, { ...cors, 'content-type': r.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store' });
        if (r.body) for await (const c of r.body) if (!response.write(c)) await new Promise((ok) => response.once('drain', ok));
        response.end();
      } catch (e) {
        if (abort.signal.aborted) return;
        if (!response.headersSent) response.writeHead(502, { ...cors, 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: `转发失败：${e instanceof Error ? ((e.cause as Error | undefined)?.message ?? e.message) : String(e)}` } }));
      }
    })();
  });
}
