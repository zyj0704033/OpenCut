import { graphicProblem, type Graphic } from '@opencut/core';
import { GRAPHIC_PATH, type GraphicEvent, type GraphicSource, type GraphicStatus } from '../../../../packages/cli/src/graphic/protocol.ts';

export type { GraphicSource, GraphicStatus };
/** offline 没连上本机服务；missing 没装 Remotion；untrusted 代码来自别处、还没同意运行；failed 渲染出错 */
export type GraphicErrorKind = 'offline' | 'missing' | 'untrusted' | 'failed';
export class GraphicError extends Error {
  readonly kind: GraphicErrorKind; readonly hint: string; /** 源码里的位置 */ readonly at: string;
  constructor(kind: GraphicErrorKind, message: string, hint = '', at = '') { super(message); this.name = 'GraphicError'; this.kind = kind; this.hint = hint; this.at = at; }
}
const offline = () => new GraphicError('offline', '没有连上 OpenCut 的本机服务', '确认运行 npm start 的终端还开着，再试一次');
/** 只提供网页文件的服务器会对任何路径返回首页，不能当成接口 */
const isPage = (r: Response): boolean => r.headers.get('content-type')?.includes('text/html') ?? false;

/** 能不能渲染。null 为没有本机服务 */
export async function graphicStatus(): Promise<GraphicStatus | null> {
  try {
    // 服务没有运行时会立即失败；电脑正忙时多等一会儿，别误报成没有连上
    const r = await fetch(`${GRAPHIC_PATH}status`, { cache: 'no-store', signal: AbortSignal.timeout(30_000) });
    if (!r.ok || isPage(r)) return null;
    const s = await r.json() as Partial<GraphicStatus> | null;
    return typeof s?.ready === 'boolean' ? { ready: s.ready, workspace: s.workspace ?? '', version: s.version ?? null, install: s.install ?? '' } : null;
  } catch { return null; }
}

export interface RenderProgress { detail: string; ratio: number; /** 绘制画面时，已画完的比例，用来估算剩余时间 */ drawn?: number }
export interface RenderOptions { signal?: AbortSignal; onProgress?(p: RenderProgress): void; /** 用户已同意运行这份代码 */ trust?: boolean }
/** 各阶段在整个过程中所占区间 */
const STAGES = { prepare: ['准备', 0, 0.05], bundle: ['打包代码', 0.05, 0.2], render: ['绘制画面', 0.2, 0.9], encode: ['生成视频', 0.9, 1] } as const;

async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<GraphicEvent> {
  const reader = body.getReader(), text = new TextDecoder();
  let rest = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      rest += done ? text.decode() : text.decode(value, { stream: true });
      const lines = rest.split('\n');
      rest = done ? '' : lines.pop()!;
      for (const line of lines) if (line.trim()) yield JSON.parse(line) as GraphicEvent;
      if (done) return;
    }
  } finally { void reader.cancel().catch(() => undefined); }
}

/** 发出渲染请求，逐条返回进展与结果。渲染失败、代码未经同意时抛 GraphicError */
async function* request(source: GraphicSource & { engineVersion?: string }, extra: { trust?: boolean; stillsMs?: readonly number[] }, init: { signal?: AbortSignal }): AsyncGenerator<Exclude<GraphicEvent, { type: 'untrusted' | 'failed' }>> {
  const problem = graphicProblem(source);
  if (problem) throw new GraphicError('failed', problem);
  const { engineVersion: _, ...graphic } = source;
  const r = await fetch(`${GRAPHIC_PATH}render`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ graphic, ...extra }), ...init });
  if (r.status === 404 || isPage(r) || !r.body) throw offline();
  if (!r.ok) throw new GraphicError('failed', (await r.json().catch(() => null) as { message?: string } | null)?.message ?? `本机服务没有接受这次渲染（${r.status}）`);
  for await (const e of events(r.body)) {
    if (e.type === 'untrusted') throw new GraphicError('untrusted', '这段动效的代码来自别处，还没有同意运行');
    if (e.type === 'failed') throw new GraphicError('failed', e.message, e.hint, e.at);
    yield e;
  }
  throw new GraphicError('failed', '渲染中断了，没有得到画面', '再试一次；仍然如此时重启本机服务');
}
/** 统一成 GraphicError；取消时抛 AbortError */
async function guarded<T>(signal: AbortSignal | undefined, work: (init: { signal?: AbortSignal }) => Promise<T>): Promise<T> {
  try { return await work(signal ? { signal } : {}); } catch (e) {
    signal?.throwIfAborted();
    if (e instanceof GraphicError) throw e;
    // 渲染途中连接断开，或本机服务根本没有运行
    if (e instanceof TypeError) throw offline();
    throw new GraphicError('failed', e instanceof Error ? e.message : String(e));
  }
}
const lost = () => new GraphicError('failed', '渲染好的画面没有取到', '再试一次');

/** 渲染成透明视频。失败抛 GraphicError；取消抛 AbortError */
export const renderGraphic = (source: GraphicSource, { signal, onProgress, trust }: RenderOptions = {}): Promise<{ file: File; graphic: Graphic }> => guarded(signal, async (init) => {
  for await (const e of request(source, trust ? { trust } : {}, init)) {
    if (e.type === 'progress') { const [detail, from, to] = STAGES[e.stage] ?? STAGES.render; const done = Math.min(1, Math.max(0, e.ratio)); onProgress?.({ detail, ratio: from + (to - from) * done, ...(e.stage === 'render' ? { drawn: done } : {}) }); }
    else if (e.type === 'done') {
      const video = await fetch(`${GRAPHIC_PATH}file/${encodeURIComponent(e.file)}`, init);
      if (!video.ok || isPage(video)) throw lost();
      return { file: new File([await video.blob()], '动效.webm', { type: 'video/webm' }), graphic: e.graphic };
    }
  }
  throw lost();
});
/** 只画几帧静图用于检查，返回透明背景的 PNG（base64），与 stillsMs 一一对应 */
export const renderStills = (source: GraphicSource, stillsMs: readonly number[], { signal, trust }: Pick<RenderOptions, 'signal' | 'trust'> = {}): Promise<Extract<GraphicEvent, { type: 'stills' }>> => guarded(signal, async (init) => {
  for await (const e of request(source, { stillsMs, ...(trust ? { trust } : {}) }, init)) if (e.type === 'stills') return e;
  throw lost();
});
