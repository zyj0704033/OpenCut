import { afterEach, describe, expect, it, vi } from 'vitest';
import { GraphicSchema } from '@opencut/core';
import { GraphicError, graphicStatus, renderGraphic } from '../../src/graphics/service.ts';

const graphic = GraphicSchema.parse({ engine: 'remotion', files: { 'index.tsx': 'export default () => null' }, props: { title: '甲' }, params: [{ key: 'title', label: '标题', type: 'text' }], width: 1920, height: 1080, fps: 30, durationMs: 2000 });
type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;
const serve = (handler: Handler) => { const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => handler(String(url), init)); vi.stubGlobal('fetch', f); return f; };
/** 把 NDJSON 按任意字节切开发送，跨块的中文与换行也要正确 */
const stream = (events: object[], size = 7, end = true) => {
  const bytes = new TextEncoder().encode(events.map((e) => `${JSON.stringify(e)}\n`).join(''));
  return new Response(new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size)); if (end) c.close(); } }), { headers: { 'content-type': 'application/x-ndjson' } });
};
const kindOf = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e instanceof GraphicError ? { kind: e.kind, message: e.message, hint: e.hint, at: e.at } : (e as Error).name; } return 'ok'; };
afterEach(() => { vi.unstubAllGlobals(); });

describe('graphicStatus', () => {
  it('返回能否渲染与安装命令', async () => {
    serve(() => Response.json({ ready: false, workspace: '/w', version: null, install: 'npm i' }));
    expect(await graphicStatus()).toEqual({ ready: false, workspace: '/w', version: null, install: 'npm i' });
  });
  it('没有服务、服务返回首页或内容不对时为 null', async () => {
    for (const handler of [() => { throw new TypeError('Failed to fetch'); }, () => new Response('<html>', { headers: { 'content-type': 'text/html' } }), () => new Response('', { status: 404 }), () => Response.json({})] as Handler[]) { serve(handler); expect(await graphicStatus()).toBeNull(); }
  });
});

describe('renderGraphic', () => {
  it('汇报进度，取回画面，用服务返回的版本信息', async () => {
    const done = { ...graphic, engineVersion: '4.0.1' }, ratios: number[] = [], details = new Set<string>();
    const fetch = serve((url) => (url.endsWith('/render') ? stream([{ type: 'progress', stage: 'bundle', ratio: 1 }, { type: 'progress', stage: 'render', ratio: 0.5 }, { type: 'progress', stage: 'encode', ratio: 1 }, { type: 'done', file: 'a b', graphic: done }]) : new Response('视频')));
    const r = await renderGraphic(graphic, { trust: true, onProgress: (p) => { ratios.push(p.ratio); details.add(p.detail); } });
    expect(r.graphic.engineVersion).toBe('4.0.1');
    expect([r.file.type, await r.file.text()]).toEqual(['video/webm', '视频']);
    expect(ratios).toEqual([...ratios].sort((a, b) => a - b));
    expect(details).toContain('绘制画面');
    expect(fetch.mock.calls[1]![0]).toBe('/api/graphic/file/a%20b');
    const body = JSON.parse(String(fetch.mock.calls[0]![1]!.body)) as { trust: boolean; graphic: object };
    expect(body.trust).toBe(true);
    expect(body.graphic).not.toHaveProperty('engineVersion');
  });
  it('区分各种失败', async () => {
    serve(() => stream([{ type: 'untrusted' }]));
    expect(await kindOf(renderGraphic(graphic))).toMatchObject({ kind: 'untrusted' });
    serve(() => stream([{ type: 'failed', message: '画不出来', hint: '看看第 3 行', at: 'index.tsx:3' }]));
    expect(await kindOf(renderGraphic(graphic))).toEqual({ kind: 'failed', message: '画不出来', hint: '看看第 3 行', at: 'index.tsx:3' });
    serve(() => stream([{ type: 'progress', stage: 'render', ratio: 0.2 }]));
    expect(await kindOf(renderGraphic(graphic))).toMatchObject({ kind: 'failed', message: expect.stringContaining('中断') });
    serve(() => { throw new TypeError('Failed to fetch'); });
    expect(await kindOf(renderGraphic(graphic))).toMatchObject({ kind: 'offline' });
    serve(() => Response.json({ message: '正文过大' }, { status: 413 }));
    expect(await kindOf(renderGraphic(graphic))).toMatchObject({ kind: 'failed', message: '正文过大' });
  });
  it('参数有误时不发请求', async () => {
    const fetch = serve(() => new Response());
    expect(await kindOf(renderGraphic({ ...graphic, props: {} }))).toMatchObject({ kind: 'failed' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('取消后抛 AbortError', async () => {
    const abort = new AbortController();
    serve((_, init) => new Response(new ReadableStream({ start(c) { init!.signal!.addEventListener('abort', () => c.error(init!.signal!.reason)); } })));
    const pending = kindOf(renderGraphic(graphic, { signal: abort.signal }));
    setTimeout(() => abort.abort(), 10);
    expect(await pending).toBe('AbortError');
  });
});
