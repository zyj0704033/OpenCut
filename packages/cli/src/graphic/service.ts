import { randomUUID } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { FileError } from '../container.ts';
import { isLocal, isSameOrigin } from '../local.ts';
import { GRAPHIC_PATH, type GraphicEvent, type GraphicRequest } from './protocol.ts';
import { RenderError, createRenderer, type GraphicRenderer } from './renderer.ts';
import { graphicStatus, isTrusted, parseGraphic, prepareWorkspace, trust, workspaceDir } from './workspace.ts';

const MAX_BODY = 8 * 1024 * 1024, KEEP_MS = 10 * 60_000, MAX_STILLS = 12;

export interface GraphicService {
  /** 处理了请求返回 true；与自己无关的路径返回 false */
  handle(request: IncomingMessage, response: ServerResponse): boolean;
  close(): void;
}
/** 应用自己的服务器附带的动效渲染：只接受本机、同源的页面；没有在这台电脑上确认过的代码不会运行 */
export function createGraphicService(options: { workspace?: string; renderer?: GraphicRenderer } = {}): GraphicService {
  const workspace = () => options.workspace ?? workspaceDir(), files = new Map<string, { path: string; timer: ReturnType<typeof setTimeout> }>();
  let renderer = options.renderer;
  const json = (response: ServerResponse, status: number, body: unknown): void => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body)); };
  function take(id: string): string | undefined { const f = files.get(id); if (f) { clearTimeout(f.timer); files.delete(id); } return f?.path; }
  function offer(path: string): string {
    const id = randomUUID(), timer = setTimeout(() => { take(id); void rm(path, { force: true }); }, KEEP_MS);
    timer.unref();
    files.set(id, { path, timer });
    return id;
  }

  async function read(request: IncomingMessage): Promise<GraphicRequest> {
    const chunks: Buffer[] = [];
    let size = 0;
    // 过大时读完但不留，连接才能正常返回原因
    for await (const c of request) if ((size += (c as Buffer).length) <= MAX_BODY) chunks.push(c as Buffer); else chunks.length = 0;
    if (size > MAX_BODY) throw new FileError('内容过大');
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as GraphicRequest; } catch { throw new FileError('请求不是有效的 JSON'); }
  }
  async function render(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const abort = new AbortController(), at = workspace();
    response.on('close', () => abort.abort(new Error('已取消')));
    let output: string | undefined, started = false;
    const send = (e: GraphicEvent) => { if (!started) { started = true; response.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); } response.write(`${JSON.stringify(e)}\n`); };
    try {
      const body = await read(request), graphic = parseGraphic(body?.graphic), status = graphicStatus(at);
      // 视频编码要求宽高为偶数
      graphic.width += graphic.width % 2; graphic.height += graphic.height % 2;
      if (body.stillsMs !== undefined && (!Array.isArray(body.stillsMs) || !body.stillsMs.length || body.stillsMs.length > MAX_STILLS || body.stillsMs.some((t) => typeof t !== 'number' || !Number.isFinite(t)))) throw new FileError(`stillsMs 应为 1 到 ${MAX_STILLS} 个毫秒数`);
      if (!status.ready) { send({ type: 'failed', message: '还没有安装 Remotion，不能渲染动效', hint: `安装命令：${status.install}` }); return; }
      if (body.trust === true) await trust(graphic.files, at); else if (!(await isTrusted(graphic.files, at))) { send({ type: 'untrusted' }); return; }
      graphic.engineVersion = status.version!;
      await prepareWorkspace(at);
      const r = await (renderer ??= createRenderer()).render(at, graphic, { signal: abort.signal, onProgress: send, ...(body.stillsMs ? { stillsMs: body.stillsMs } : {}) });
      output = r.output;
      abort.signal.throwIfAborted();
      if (r.stills) send({ type: 'stills', images: r.stills, stats: r.stats, logs: r.logs });
      else { send({ type: 'done', file: offer(output!), graphic, stats: r.stats, logs: r.logs }); output = undefined; }
    } catch (e) {
      if (abort.signal.aborted) return;
      if (e instanceof FileError) { if (!started) json(response, 400, { message: e.message }); else send({ type: 'failed', message: e.message }); return; }
      if (!(e instanceof RenderError)) console.warn('动效渲染', e);
      send({ type: 'failed', message: e instanceof Error ? e.message : String(e), ...(e instanceof RenderError && e.hint ? { hint: e.hint } : {}), ...(e instanceof RenderError && e.at ? { at: e.at } : {}) });
    } finally { response.end(); if (output) await rm(output, { force: true }); }
  }
  async function download(response: ServerResponse, id: string): Promise<void> {
    const path = take(id), size = path && statSync(path, { throwIfNoEntry: false })?.size;
    if (!path || !size) { json(response, 404, { message: '文件不存在或已经取走' }); return; }
    response.writeHead(200, { 'content-type': 'video/webm', 'content-length': size, 'cache-control': 'no-store' });
    await pipeline(createReadStream(path), response).catch(() => response.destroy());
    await rm(path, { force: true });
  }

  return {
    handle(request, response) {
      const path = (request.url ?? '/').split('?')[0]!;
      if (!path.startsWith(GRAPHIC_PATH)) return false;
      const route = path.slice(GRAPHIC_PATH.length), method = request.method ?? 'GET';
      if (!isLocal(request)) json(response, 403, { message: '只接受本机访问' });
      else if (!isSameOrigin(request)) json(response, 403, { message: '只接受 OpenCut 页面的请求' });
      else if (route === 'status' && method === 'GET') json(response, 200, graphicStatus(workspace()));
      else if (route === 'render' && method === 'POST') {
        // 普通表单和 no-cors 请求发不出这个类型，多一道防线
        if (!/^application\/json\b/.test(request.headers['content-type'] ?? '')) json(response, 415, { message: '正文应为 JSON' }); else void render(request, response);
      } else if (route.startsWith('file/') && method === 'GET') void download(response, route.slice(5));
      else json(response, 404, { message: '没有这个接口' });
      return true;
    },
    close() { renderer?.close(); renderer = undefined; for (const id of [...files.keys()]) void rm(take(id)!, { force: true }); },
  };
}
