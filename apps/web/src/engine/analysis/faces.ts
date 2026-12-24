import type { Asset, Face } from '@opencut/core';
import type { FaceProvider, FaceRequest, MediaFrame } from '@/contracts';
import { editorStore } from '@/store/editor.ts';
import { toast } from '@/ui/toast.tsx';
import type { FaceJob, FaceReply } from './faces.worker.ts';
import { steady } from './lib/faces.ts';

const LONG_SIDE = 1024, KEEP = 12_000, LOAD_MS = 90_000, TIMEOUT_MS = 20_000, IDLE_MS = 120_000;
/** 播放中取不到时，相差这么久以内的结果仍可顶替 */
const STALE_MS = 400;
interface Entry { faces: readonly Face[]; sourceMs: number; scope: string }

function shrink(frame: MediaFrame): ImageBitmap {
  const k = Math.min(1, LONG_SIDE / Math.max(frame.width, frame.height)), width = Math.max(16, Math.round(frame.width * k)), height = Math.max(16, Math.round(frame.height * k)), canvas = new OffscreenCanvas(width, height), g = canvas.getContext('2d')!;
  g.fillRect(0, 0, width, height);
  g.translate(width / 2, height / 2); g.rotate((frame.rotation * Math.PI) / 180);
  const [w, h] = frame.rotation % 180 ? [height, width] : [width, height];
  g.drawImage(frame.source, -w / 2, -h / 2, w, h);
  return canvas.transferToImageBitmap();
}

/** 全应用共用一份：预览、导出、封面取到同一结果 */
class Faces implements FaceProvider {
  private worker: Worker | null = null;
  private loaded = false;
  /** 载入失败后隔一阵再试，期间按没有人脸处理 */
  private retryAt = 0;
  private readonly pending = new Map<number, (r: FaceReply) => void>();
  private nextId = 1;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private readonly memory = new Map<string, Entry>();
  private readonly computing = new Map<string, Promise<readonly Face[]>>();
  /** 每个片段最近一次用到的结果 */
  private readonly latest = new Map<string, Entry>();
  /** 播放中跟不上时只保留最新一帧 */
  private waiting: (() => void) | null = null;
  private busy = false;

  private key({ assetId, frame }: FaceRequest): { key: string; scope: string; index: number | null } {
    const asset: Asset | undefined = editorStore.getState().draft.assets[assetId], scope = asset ? JSON.stringify(asset.source) : assetId, n = /@(\d+)$/.exec(frame.key)?.[1];
    return { key: `${scope}|${n ?? frame.key}`, scope, index: n === undefined ? null : Number(n) };
  }
  async getFaces(request: FaceRequest): Promise<readonly Face[]> {
    const { key } = this.key(request), hit = this.memory.get(key);
    if (hit) { this.latest.set(request.clipId, hit); return hit.faces; }
    return this.compute(request);
  }
  peekFaces(request: FaceRequest): readonly Face[] | null {
    const { key, scope } = this.key(request), hit = this.memory.get(key);
    if (hit) { this.latest.set(request.clipId, hit); return hit.faces; }
    if (!this.computing.has(key)) {
      const image = shrink(request.frame);
      const run = () => { this.busy = true; void this.compute(request, image).finally(() => { this.busy = false; const next = this.waiting; this.waiting = null; next?.(); }); };
      if (this.busy) this.waiting = run; else run();
    }
    const last = this.latest.get(request.clipId);
    return last && last.scope === scope && Math.abs(last.sourceMs - request.sourceMs) < STALE_MS ? last.faces : null;
  }
  private compute(request: FaceRequest, image?: ImageBitmap): Promise<readonly Face[]> {
    const { key, scope, index } = this.key(request), running = this.computing.get(key);
    if (running) return running;
    // 帧在返回前就要取走，之后可能失效
    const small = image ?? shrink(request.frame);
    const job = (async () => {
      const before = index === null ? null : this.memory.get(`${scope}|${index - 1}`)?.faces ?? null, known = before ?? this.near(request, scope);
      const reply = await this.call({ image: small, known: known.map((f) => ({ ...f })), search: !known.length || index === null || index % 6 === 0 });
      const entry: Entry = { faces: steady(reply.faces, before), sourceMs: request.sourceMs, scope };
      if (reply.error !== undefined) { if (reply.error) console.warn('人脸识别失败', reply.error); return []; }
      this.memory.set(key, entry); this.latest.set(request.clipId, entry);
      if (this.memory.size > KEEP) this.memory.delete(this.memory.keys().next().value!);
      return entry.faces;
    })().finally(() => this.computing.delete(key));
    this.computing.set(key, job);
    return job;
  }
  private near({ clipId, sourceMs }: FaceRequest, scope: string): readonly Face[] {
    const last = this.latest.get(clipId);
    return last && last.scope === scope && Math.abs(last.sourceMs - sourceMs) < 120 ? last.faces : [];
  }
  private call(job: Omit<FaceJob, 'id'>): Promise<FaceReply> {
    clearTimeout(this.idle);
    if (!this.worker && performance.now() < this.retryAt) { job.image.close(); return Promise.resolve({ id: 0, faces: [], error: '' }); }
    const id = this.nextId++, worker = (this.worker ??= this.start());
    return new Promise((resolve) => {
      // 首次使用要先载入引擎与模型，慢机器上需要更久
      const timer = setTimeout(() => { this.stop('处理超时'); }, this.loaded ? TIMEOUT_MS : LOAD_MS);
      this.pending.set(id, (r) => { clearTimeout(timer); this.pending.delete(id); if (!this.pending.size) this.idle = setTimeout(() => this.stop(), IDLE_MS); resolve(r); });
      worker.postMessage({ id, ...job } satisfies FaceJob, [job.image]);
    });
  }
  private start(): Worker {
    const worker = new Worker(new URL('./faces.worker.ts', import.meta.url), { type: 'module', name: 'opencut-faces' });
    worker.onmessage = ({ data }: MessageEvent<FaceReply>) => { if (data.id) this.pending.get(data.id)?.(data); else if (data.error) this.stop(data.error); else this.loaded = true; };
    worker.onerror = (e) => { e.preventDefault(); this.stop(e.message || '无法启动'); };
    return worker;
  }
  /** 闲置一段时间后关闭，释放内存；出错时让等待者以「没有人脸」结束 */
  private stop(error?: string): void {
    this.worker?.terminate(); this.worker = null; this.loaded = false;
    if (error) { this.retryAt = performance.now() + 30_000; toast.error(`美颜暂时不可用，人脸识别没有启动：${error}`); }
    for (const [id, done] of [...this.pending]) done({ id, faces: [], ...(error ? { error } : {}) });
  }
}
export const faces: FaceProvider = new Faces();
