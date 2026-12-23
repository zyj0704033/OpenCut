/** 模型文件的下载与缓存。主线程和 Worker 共用。 */
export const DEFAULT_HOSTS = ['https://huggingface.co', 'https://hf-mirror.com'];
const CANONICAL = 'https://huggingface.co';
const CACHE = 'opencut-ai-models';
/** 大文件分块下载：断网后已完成的块不必重下，也能多路并行 */
const PART = 8 * 1024 * 1024;
const PARALLEL = 4;

export const modelUrl = (repo: string, file: string): string => `${CANONICAL}/${repo}/resolve/main/${file}`;
export class ModelDownloadError extends Error { override name = 'ModelDownloadError'; }

interface Entry { size: number; parts: number; type: string }
const openCache = () => caches.open(CACHE);
const partKey = (url: string, i: number) => `${url}?part=${i}`;

let chosen: { key: string; host: Promise<string> } | null = null;
/** 几个下载源同时试探，取最先响应的；只有一个源时直接使用 */
function pickHost(hosts: readonly string[], signal?: AbortSignal): Promise<string> {
  const key = hosts.join('|');
  if (chosen?.key === key) return chosen.host;
  const probe = async (host: string) => {
    const r = await fetch(`${host}/Xenova/modnet/resolve/main/config.json`, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000), cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    return host;
  };
  const host = hosts.length === 1 ? Promise.resolve(hosts[0]!) : Promise.any(hosts.map(probe));
  chosen = { key, host };
  host.catch(() => { chosen = null; });
  return host;
}

export interface FetchModelOptions { hosts: readonly string[]; signal?: AbortSignal; onProgress?: (url: string, loaded: number, total: number) => void }

/** 取模型文件：有缓存用缓存，否则分块下载并写入缓存。返回的 Response 可流式读取 */
export async function fetchModel(url: string, { hosts, signal, onProgress }: FetchModelOptions): Promise<Response> {
  const cache = await openCache();
  const known = await cache.match(url);
  if (known) { const entry = (await known.json()) as Entry; const r = await assemble(cache, url, entry); if (r) { onProgress?.(url, entry.size, entry.size); return r; } }

  let host: string;
  try { host = await pickHost(hosts, signal); } catch (e) { signal?.throwIfAborted(); throw new ModelDownloadError('连不上模型下载地址，请检查网络，或在 AI 设置中更换', { cause: e }); }
  const remote = url.replace(CANONICAL, host.replace(/\/$/, ''));
  // 已下载的块提供总大小，续传时不必重新探测
  let loaded = 0, size = 0;
  const get = async (i: number): Promise<Response> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fetch(remote, { headers: { Range: `bytes=${i * PART}-${(i + 1) * PART - 1}` }, ...(signal ? { signal } : {}) });
        if (r.status === 404) return r;
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r;
      } catch (e) {
        signal?.throwIfAborted();
        if (attempt >= 3) throw new ModelDownloadError(`模型下载中断，已下载的部分会保留，请重试（${e instanceof Error ? e.message : String(e)}）`, { cause: e });
        await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
      }
    }
  };
  const store = async (i: number, r: Response): Promise<void> => {
    const counted = r.body!.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, c) { loaded += chunk.byteLength; onProgress?.(url, loaded, size || loaded); c.enqueue(chunk); } }));
    try { await cache.put(partKey(url, i), new Response(counted, { headers: { 'x-size': String(size) } })); } catch (e) {
      signal?.throwIfAborted();
      if (e instanceof DOMException && e.name === 'QuotaExceededError') throw new ModelDownloadError('本机存储空间不足，无法保存模型', { cause: e });
      throw new ModelDownloadError('模型下载中断，已下载的部分会保留，请重试', { cause: e });
    }
  };

  const firstCached = await cache.match(partKey(url, 0));
  let type = 'application/octet-stream';
  if (firstCached) size = Number(firstCached.headers.get('x-size'));
  else {
    const r = await get(0);
    if (r.status === 404) return r;
    type = r.headers.get('content-type') ?? type;
    if (r.status === 200) {
      // 服务器不支持分块：整个文件作为一块
      size = Number(r.headers.get('content-length') ?? 0);
      await store(0, r);
      const whole = { size: size || loaded, parts: 1, type };
      await cache.put(url, Response.json(whole));
      return (await assemble(cache, url, whole))!;
    }
    size = Number(/\/(\d+)$/.exec(r.headers.get('content-range') ?? '')?.[1] ?? 0);
    if (!size) throw new ModelDownloadError('模型下载地址没有返回文件大小，请更换地址');
    await store(0, r);
  }
  const parts = Math.ceil(size / PART), queue = Array.from({ length: parts - 1 }, (_, i) => i + 1);
  if (firstCached) { loaded += Math.min(PART, size); onProgress?.(url, loaded, size); }
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
      if (await cache.match(partKey(url, i))) { loaded += Math.min(PART, size - i * PART); onProgress?.(url, loaded, size); continue; }
      await store(i, await get(i));
    }
  }));
  const entry = { size, parts, type };
  await cache.put(url, Response.json(entry));
  const out = await assemble(cache, url, entry);
  if (!out) throw new ModelDownloadError('模型文件保存失败，请重试');
  return out;
}

async function assemble(cache: Cache, url: string, entry: Entry): Promise<Response | null> {
  for (let i = 0; i < entry.parts; i++) if (!(await cache.match(partKey(url, i)))) return null;
  let i = 0, reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      for (;;) {
        if (!reader) { if (i >= entry.parts) { c.close(); return; } reader = (await cache.match(partKey(url, i++)))!.body!.getReader(); }
        const { done, value } = await reader.read();
        if (!done) { c.enqueue(value); return; }
        reader = null;
      }
    },
  });
  return new Response(body, { headers: { 'content-length': String(entry.size), 'content-type': entry.type } });
}

/** 已缓存的模型文件 → 字节数（只含完整下载的） */
export async function cachedFiles(): Promise<Map<string, number>> {
  const cache = await openCache(), out = new Map<string, number>();
  for (const { url } of await cache.keys()) if (!url.includes('?part=')) out.set(url, ((await (await cache.match(url))!.json()) as Entry).size);
  return out;
}
/** 删除某仓库的全部缓存（含未下完的块）；不给 repo 则全部清空 */
export async function removeCached(repo?: string): Promise<void> {
  if (!repo) { await caches.delete(CACHE); return; }
  const cache = await openCache();
  for (const request of await cache.keys()) if (request.url.startsWith(`${CANONICAL}/${repo}/`)) await cache.delete(request);
}
