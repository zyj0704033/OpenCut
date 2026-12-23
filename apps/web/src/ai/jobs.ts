import { create } from 'zustand';
import { toast } from '@/ui/toast.tsx';
import type { Progress } from './worker/protocol.ts';

export interface Job {
  id: number; title: string;
  /** 正在做什么，如「下载模型 35/249 MB」 */
  detail: string;
  /** 0..1；null 为无法预估 */
  ratio: number | null;
  startedAtMs: number;
  cancel(): void;
}
/** 进行中的智能任务，顶栏显示进度，可随时取消 */
export const jobStore = create<{ jobs: Job[] }>(() => ({ jobs: [] }));
let nextId = 1;

export interface JobContext {
  signal: AbortSignal;
  update(detail: string, ratio?: number | null): void;
  /** 直接传给 callAi 的 onProgress；from/to 为它在整个任务中所占区间 */
  worker(run: string, from?: number, to?: number): (p: Progress) => void;
}
export const megabytes = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
export const isAbort = (e: unknown): boolean => e instanceof Error && e.name === 'AbortError';

/** 执行一个可取消、有进度的任务。取消时返回 null；失败时提示原因并返回 null（silent 则抛出） */
export async function runJob<T>(title: string, run: (job: JobContext) => Promise<T>, options: { signal?: AbortSignal; silent?: boolean } = {}): Promise<T | null> {
  const id = nextId++, abort = new AbortController();
  options.signal?.addEventListener('abort', () => abort.abort(), { once: true });
  if (options.signal?.aborted) abort.abort();
  const patch = (p: Partial<Job>) => jobStore.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...p } : j)) }));
  jobStore.setState((s) => ({ jobs: [...s.jobs, { id, title, detail: '准备中', ratio: null, startedAtMs: Date.now(), cancel: () => { patch({ detail: '正在取消' }); abort.abort(); } }] }));
  const update = (detail: string, ratio: number | null = null) => { if (!abort.signal.aborted) patch({ detail, ratio }); };
  try {
    const result = await run({
      signal: abort.signal, update,
      worker: (label, from = 0, to = 1) => (p) => {
        if (p.phase === 'download') update(`首次使用，下载模型 ${megabytes(p.loaded ?? 0)} / ${megabytes(p.total ?? 0)}`, p.ratio);
        else if (p.phase === 'load') update('载入模型');
        else update(label, from + (to - from) * p.ratio);
      },
    });
    abort.signal.throwIfAborted();
    return result;
  } catch (e) {
    if (options.silent) throw e;
    if (!isAbort(e)) { toast.error(`${title}失败：${e instanceof Error ? e.message : String(e)}`); console.warn(title, e); }
    return null;
  } finally { jobStore.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) })); }
}
/** 让出主线程，避免长循环卡住界面 */
export const breathe = (): Promise<void> => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });
