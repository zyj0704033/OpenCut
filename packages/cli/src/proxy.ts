import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

/** 随应用提供转发的大模型服务。其他地址可用环境变量 OPENCUT_AI_HOSTS 追加，逗号分隔，如 https://my-gateway.com */
export const AI_ORIGINS: readonly string[] = [
  'https://api.deepseek.com', 'https://api.anthropic.com', 'https://api.openai.com', 'https://dashscope.aliyuncs.com', 'https://dashscope-intl.aliyuncs.com',
  'https://api.moonshot.cn', 'https://api.moonshot.ai', 'https://open.bigmodel.cn', 'https://ark.cn-beijing.volces.com', 'https://api.siliconflow.cn', 'https://api.minimaxi.com', 'https://openrouter.ai',
];
export const AI_PROXY_PATH = '/api/ai/';
/** 连不上目标时带上的响应头，页面据此改走直连，而不是当成模型服务的错误 */
export const UNREACHABLE = 'x-opencut-proxy';
const MAX_BODY = 64 * 1024 * 1024;
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** 把请求原样转到 url，边收边发。密钥由请求自带，这里不保存也不输出任何请求内容 */
async function forward(request: IncomingMessage, response: ServerResponse, url: URL, extra: Record<string, string> = {}): Promise<void> {
  const abort = new AbortController();
  response.on('close', () => abort.abort());
  const fail = (status: number, message: string, headers: Record<string, string> = {}) => {
    if (!response.headersSent) response.writeHead(status, { ...extra, ...headers, 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message } }));
  };
  try {
    const headers = new Headers();
    for (const [k, v] of Object.entries(request.headers)) if (v !== undefined && !/^(host|origin|referer|connection|content-length|accept-encoding|cookie|sec-.*)$/.test(k)) headers.set(k, String(v));
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of request) { size += (c as Buffer).length; if (size > MAX_BODY) { fail(413, '请求内容过大'); return; } chunks.push(c as Buffer); }
    const r = await fetch(url, { method: request.method ?? 'GET', headers, signal: abort.signal, redirect: 'manual', ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
    const retry = r.headers.get('retry-after');
    response.writeHead(r.status, { ...extra, 'content-type': r.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store', ...(retry ? { 'retry-after': retry } : {}) });
    if (r.body) for await (const c of r.body) if (!response.write(c)) await new Promise<void>((ok) => { response.once('drain', ok); response.once('close', ok); });
    response.end();
  } catch (e) {
    if (abort.signal.aborted) return;
    // 已经开始回传时只能断开，让页面知道内容不完整
    if (response.headersSent) { response.destroy(); return; }
    fail(502, `转发失败：${e instanceof Error ? ((e.cause as Error | undefined)?.message ?? e.message) : String(e)}`, { [UNREACHABLE]: 'unreachable' });
  }
}

/**
 * 有些模型服务不允许浏览器直接访问。这个本地转发只监听本机、只转发到启动时指定的一个地址，
 * 并补上浏览器需要的跨域响应头。
 */
export function createProxy(target: string, allowedOrigins: RegExp = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/): Server {
  const base = new URL(target);
  if (base.protocol !== 'https:' && base.protocol !== 'http:') throw new Error('目标地址应以 http:// 或 https:// 开头');
  const prefix = base.pathname.replace(/\/$/, '');
  return createServer((request, response) => {
    const origin = request.headers.origin;
    // 其他网站也能向本机端口发请求，只放行本机页面
    if (origin && !allowedOrigins.test(origin)) { response.writeHead(403).end('origin not allowed'); return; }
    const cors = { 'access-control-allow-origin': origin ?? '*', 'access-control-allow-headers': request.headers['access-control-request-headers'] ?? '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-max-age': '86400', vary: 'origin' };
    if (request.method === 'OPTIONS') { response.writeHead(204, cors).end(); return; }
    const url = new URL(base.origin), [path, search] = (request.url ?? '/').split('?');
    url.pathname = prefix + path!; url.search = search ? `?${search}` : '';
    void forward(request, response, url, cors);
  });
}

/** 环境变量中追加的地址，写错的忽略 */
export function extraOrigins(text: string | undefined = process.env.OPENCUT_AI_HOSTS): string[] {
  return (text ?? '').split(',').flatMap((s) => { try { const u = new URL(s.includes('://') ? s.trim() : `https://${s.trim()}`); return /^https?:$/.test(u.protocol) ? [u.origin] : []; } catch { return []; } });
}
/**
 * 应用自己的服务器附带的同源转发：/api/ai/<https|http>/<主机>/<路径>。
 * 只接受本机页面的请求，只转发到名单内的服务，因此不需要额外启动任何东西，也不会成为别的网站可用的跳板。
 * 处理了请求返回 true；与自己无关的路径返回 false。
 */
export function createAiProxy(origins: readonly string[] = [...AI_ORIGINS, ...extraOrigins()]): (request: IncomingMessage, response: ServerResponse) => boolean {
  const allowed = new Set(origins);
  return (request, response) => {
    const raw = request.url ?? '/';
    if (!raw.startsWith(AI_PROXY_PATH)) return false;
    const refuse = (status: number, message: string) => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ error: { message } })); return true; };
    const { host = '', origin } = request.headers, site = request.headers['sec-fetch-site'], from = request.socket.remoteAddress ?? '';
    // Host 必须是本机：防止别的域名解析到 127.0.0.1 后冒充同源
    if (!/^(::1|127\.|::ffff:127\.)/.test(from) || !LOCAL.test(host)) return refuse(403, '只接受本机访问');
    if ((origin && origin !== `http://${host}`) || (site && site !== 'same-origin')) return refuse(403, '只接受 OpenCut 页面的请求');
    const rest = raw.slice(AI_PROXY_PATH.length);
    if (!rest) { response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ origins: [...allowed] })); return true; }
    if (request.method !== 'GET' && request.method !== 'POST') return refuse(405, '不支持的请求方法');
    const m = /^(https?)\/([^/?#]+)(\/[^#]*)?$/.exec(rest), target = m && `${m[1]}://${m[2]}`;
    if (!m || !target || !allowed.has(target)) return refuse(403, `没有为 ${m?.[2] ?? '该地址'} 开启转发`);
    const url = new URL(target + (m[3] ?? '/'));
    if (url.origin !== target) return refuse(403, '地址不正确');
    void forward(request, response, url);
    return true;
  };
}
