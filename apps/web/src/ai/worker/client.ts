import { aiSettings } from '../settings.ts';
import type { AiMethod, AiParams, AiResult, FromWorker, Progress, ToWorker } from './protocol.ts';
import { DEFAULT_HOSTS } from '../models/store.ts';

export interface CallOptions { signal?: AbortSignal; onProgress?: (p: Progress) => void; transfer?: Transferable[] }
interface Pending { resolve(v: unknown): void; reject(e: Error): void; onProgress?: (p: Progress) => void }

/** 闲置一段时间后关闭 Worker，释放模型占用的内存 */
const IDLE_MS = 180_000;
class Lane {
  private worker: Worker | null = null;
  private readonly pending = new Map<number, Pending>();
  private idle: ReturnType<typeof setTimeout> | undefined;
  private nextId = 1;

  call<M extends AiMethod>(method: M, params: AiParams<M>, { signal, onProgress, transfer = [] }: CallOptions = {}): Promise<AiResult<M>> {
    if (signal?.aborted) return Promise.reject(new DOMException('已取消', 'AbortError'));
    clearTimeout(this.idle);
    const id = this.nextId++, worker = (this.worker ??= this.start());
    return new Promise<unknown>((resolve, reject) => {
      const onAbort = () => {
        this.post({ type: 'cancel', id });
        // 正在推理的那一步无法打断：稍候仍未结束就直接关掉，下次使用时重新载入
        setTimeout(() => { if (this.pending.has(id)) this.stop(new DOMException('已取消', 'AbortError')); }, 1200);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const finish = () => { signal?.removeEventListener('abort', onAbort); this.pending.delete(id); if (!this.pending.size) this.idle = setTimeout(() => this.stop(), IDLE_MS); };
      this.pending.set(id, { resolve: (v) => { finish(); resolve(v); }, reject: (e) => { finish(); reject(e); }, ...(onProgress ? { onProgress } : {}) });
      worker.postMessage({ type: 'call', id, method, params, hosts: modelHosts() } satisfies ToWorker, transfer);
    }) as Promise<AiResult<M>>;
  }
  private post(m: ToWorker): void { this.worker?.postMessage(m); }
  private start(): Worker {
    const worker = new Worker(new URL('./ai.worker.ts', import.meta.url), { type: 'module', name: 'opencut-ai' });
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      const p = this.pending.get(data.id);
      if (!p) return;
      if (data.type === 'progress') p.onProgress?.(data.progress);
      else if (data.type === 'result') p.resolve(data.result);
      else p.reject(data.name === 'AbortError' ? new DOMException('已取消', 'AbortError') : Object.assign(new Error(friendly(data.message)), { name: data.name }));
    };
    worker.onerror = (e) => { e.preventDefault(); this.stop(new Error(`智能引擎启动失败：${e.message || '请刷新页面重试'}`)); };
    return worker;
  }
  stop(reason: Error = new DOMException('已取消', 'AbortError')): void {
    clearTimeout(this.idle);
    this.worker?.terminate();
    this.worker = null;
    for (const p of [...this.pending.values()]) p.reject(reason);
  }
}
const friendly = (message: string) => (/out of memory|OOM|allocat/i.test(message) ? '内存不足，请关闭其他页面，或改用更小的模型' : message);
export function modelHosts(): string[] {
  const custom = aiSettings.getState().modelHost.trim();
  return custom ? [new URL(custom, globalThis.location?.href).href.replace(/\/$/, '')] : DEFAULT_HOSTS;
}

const lanes = { speech: new Lane(), vision: new Lane() };
/** 语音与画面各用一个 Worker，识别字幕时抠像预览不受影响 */
export const callAi = <M extends AiMethod>(method: M, params: AiParams<M>, options?: CallOptions): Promise<AiResult<M>> => lanes[method === 'matte' ? 'vision' : 'speech'].call(method, params, options);
