/** 与 packages/cli/src/proxy.ts 一致：应用自带服务器上的同源转发 */
const PROXY = '/api/ai/', UNREACHABLE = 'x-opencut-proxy';
/** 已确认允许浏览器直接访问的服务，优先直连；其余优先走本机转发。两条路互为后备 */
const DIRECT = new Set(['https://api.anthropic.com', 'https://api.openai.com', 'https://dashscope.aliyuncs.com', 'https://dashscope-intl.aliyuncs.com', 'https://openrouter.ai']);

export type Route = 'direct' | 'proxy';
/** 本次会话中各服务走得通的路 */
const known = new Map<string, Route>();
let proxied: Promise<ReadonlySet<string>> | null = null;
/** 本机服务器愿意转发的地址；页面不是由它提供时为空 */
const proxyOrigins = () => (proxied ??= (async () => {
  try {
    const r = await fetch(PROXY, { signal: AbortSignal.timeout(4000) });
    const { origins } = (await r.json()) as { origins?: string[] };
    return new Set(r.ok && Array.isArray(origins) ? origins : []);
  } catch { return new Set<string>(); }
})());

export const isLocalUrl = (url: string): boolean => { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname); } catch { return false; } };
export const routeOf = (url: string): Route | undefined => { try { return known.get(new URL(url).origin); } catch { return undefined; } };
async function routes(origin: string): Promise<Route[]> {
  if (isLocalUrl(origin)) return ['direct'];
  const first = known.get(origin);
  if (first) return [first, first === 'direct' ? 'proxy' : 'direct'];
  if (!(await proxyOrigins()).has(origin)) return ['direct'];
  return DIRECT.has(origin) ? ['direct', 'proxy'] : ['proxy', 'direct'];
}

/** 访问模型服务。浏览器直连不通时自动改走本机转发，反之亦然；只有两条路都不通才抛出网络错误 */
export async function aiFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const target = new URL(input instanceof Request ? input.url : String(input)), { origin } = target;
  let failure: unknown = new TypeError('Failed to fetch');
  for (const route of await routes(origin)) {
    if (route === 'proxy' && !(await proxyOrigins()).has(origin)) continue;
    init?.signal?.throwIfAborted();
    try {
      const r = await fetch(route === 'direct' ? target.href : `${PROXY}${target.protocol.slice(0, -1)}/${target.host}${target.pathname}${target.search}`, init);
      if (route === 'proxy' && r.headers.has(UNREACHABLE)) { failure = new TypeError((await r.text().catch(() => '')) || 'unreachable'); continue; }
      known.set(origin, route);
      return r;
    } catch (e) { if (init?.signal?.aborted) throw e; failure = e; }
  }
  throw failure;
}
/** 两条路都不通时的说明，按地址给出最可能的原因 */
export async function networkHint(url: string): Promise<string> {
  if (isLocalUrl(url)) return '连不上本机的模型服务，请确认它已经启动';
  let origin = ''; try { ({ origin } = new URL(url)); } catch { /* 地址写错 */ }
  return (await proxyOrigins()).has(origin) ? '连不上模型服务，请检查网络和接口地址' : '连不上模型服务，请检查网络和接口地址。这个地址可能不允许浏览器直接访问，可在启动应用时用环境变量 OPENCUT_AI_HOSTS 加入它，由本机转发';
}
/** 测试用：忘掉已选的线路 */
export function resetRoutes(): void { known.clear(); proxied = null; }
