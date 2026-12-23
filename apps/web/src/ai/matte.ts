import type { Asset, Draft } from '@opencut/core';
import type { MatteProvider, MatteRequest, MediaFrame } from '@/contracts';
import { editorStore } from '@/store/editor.ts';
import { callAi } from './worker/client.ts';

/** 遮罩数据：每像素一个字节的前景不透明度 */
interface Mask { data: Uint8Array<ArrayBuffer>; width: number; height: number }
interface Stored { key: string; width: number; height: number; data: ArrayBuffer }

const MEMORY_BYTES = 256 * 1024 * 1024;
const LONG_SIDE = 512;

/** 压缩后存在本机，重开草稿不必重算。存储不可用时只用内存 */
class MaskStore {
  private readonly db: Promise<IDBDatabase | null> = new Promise((resolve) => {
    try {
      const r = indexedDB.open('opencut-ai-mattes', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('masks', { keyPath: 'key' });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  async put(key: string, mask: Mask): Promise<void> {
    const data = await pipe(mask.data, new CompressionStream('deflate-raw')), db = await this.db;
    if (!db) return;
    await new Promise<void>((resolve) => { const t = db.transaction('masks', 'readwrite'); t.objectStore('masks').put({ key, width: mask.width, height: mask.height, data } satisfies Stored); t.oncomplete = () => resolve(); t.onerror = t.onabort = () => resolve(); });
  }
  async read(range: IDBKeyRange, limit: number): Promise<[string, Mask][]> {
    const db = await this.db;
    if (!db) return [];
    const rows = await new Promise<Stored[]>((resolve) => { const r = db.transaction('masks').objectStore('masks').getAll(range, limit); r.onsuccess = () => resolve(r.result as Stored[]); r.onerror = () => resolve([]); });
    return Promise.all(rows.map(async (s): Promise<[string, Mask]> => [s.key, { width: s.width, height: s.height, data: new Uint8Array(await pipe(new Uint8Array(s.data), new DecompressionStream('deflate-raw'))) }]));
  }
  async keys(prefix: string): Promise<Set<string>> {
    const db = await this.db;
    if (!db) return new Set();
    return new Promise((resolve) => { const r = db.transaction('masks').objectStore('masks').getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`)); r.onsuccess = () => resolve(new Set(r.result as string[])); r.onerror = () => resolve(new Set()); });
  }
  async clear(): Promise<void> {
    const db = await this.db;
    if (db) await new Promise<void>((resolve) => { const t = db.transaction('masks', 'readwrite'); t.objectStore('masks').clear(); t.oncomplete = t.onerror = () => resolve(); });
  }
}
const pipe = (data: Uint8Array<ArrayBuffer>, through: CompressionStream | DecompressionStream): Promise<ArrayBuffer> => new Response(new Blob([data]).stream().pipeThrough(through)).arrayBuffer();

export const sourceKey = (asset: Pick<Asset, 'source'> | undefined): string => { const s = asset?.source; return !s ? '' : s.kind === 'file' ? s.key : s.kind === 'url' ? s.url : s.resourceId; };

/** 缩到模型输入尺寸并转正：长边 512，两边取 32 的倍数 */
function shrink(frame: MediaFrame): ImageBitmap {
  const k = LONG_SIDE / Math.max(frame.width, frame.height), fit = (v: number) => Math.max(32, Math.round((v * k) / 32) * 32);
  const width = fit(frame.width), height = fit(frame.height), canvas = new OffscreenCanvas(width, height), g = canvas.getContext('2d')!;
  g.fillRect(0, 0, width, height);
  g.translate(width / 2, height / 2);
  g.rotate((frame.rotation * Math.PI) / 180);
  const turned = frame.rotation % 180 !== 0, [w, h] = turned ? [height, width] : [width, height];
  g.imageSmoothingQuality = 'high';
  g.drawImage(frame.source, -w / 2, -h / 2, w, h);
  return canvas.transferToImageBitmap();
}

export class Mattes implements MatteProvider {
  private readonly store = new MaskStore();
  private readonly memory = new Map<string, Mask>();
  private bytes = 0;
  /** 已画成画布、可直接上传的遮罩 */
  private readonly frames = new Map<string, MediaFrame>();
  private readonly computing = new Map<string, Promise<Mask | null>>();
  private readonly loading = new Set<string>();
  /** 预览要过、但当时正由别处计算的遮罩：算好后通知重画 */
  private readonly wanted = new Set<string>();
  private readonly latest = new Map<string, string>();
  private waiting: { key: string; run(): void } | null = null;
  private busy = false;
  private failedAt = 0;
  private readonly listeners = new Set<() => void>();
  /** 有新的遮罩可用（预览应重画），或抠像失败 */
  onReady(l: () => void): () => void { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  lastError: Error | null = null;

  /** 同一素材同一帧的键。帧标识形如「素材@帧序号」时取序号，换会话后仍然一致 */
  key({ assetId, frame, target }: Pick<MatteRequest, 'assetId' | 'frame' | 'target'>, draft: Draft = editorStore.getState().draft): string {
    const n = /[@#](\d+)$/.exec(frame.key)?.[1];
    return `${sourceKey(draft.assets[assetId]) || assetId}|${target}|${n ? n.padStart(7, '0') : frame.key}`;
  }

  async getMatte(request: MatteRequest): Promise<MediaFrame | null> {
    const key = this.key(request);
    const ready = this.memory.get(key);
    if (ready) return this.toFrame(key, ready);
    const image = this.computing.has(key) ? null : shrink(request.frame);
    let mask: Mask | null = null;
    try {
      const [stored] = await this.store.read(IDBKeyRange.only(key), 1);
      if (stored) { image?.close(); mask = stored[1]; this.remember(key, mask); } else mask = await this.compute(key, image, request.target);
    } catch { return null; }
    this.latest.set(request.clipId, key);
    return mask && this.toFrame(key, mask);
  }

  peekMatte(request: MatteRequest): MediaFrame | null {
    const key = this.key(request), mask = this.memory.get(key);
    if (mask) { this.latest.set(request.clipId, key); return this.toFrame(key, mask); }
    this.request(key, request);
    return null;
  }

  /** 播放中取不到时：先从本机存储成批读后面的，没有再现算。只保留最新一个待算请求，跟不上就跳帧 */
  private request(key: string, r: MatteRequest): void {
    if (this.computing.has(key)) { this.wanted.add(key); return; }
    if (this.loading.has(key) || performance.now() - this.failedAt < 5000) return;
    const image = shrink(r.frame);
    this.loading.add(key);
    void this.store.read(IDBKeyRange.bound(key, `${key.slice(0, key.lastIndexOf('|') + 1)}\uffff`), 45).then((rows) => {
      this.loading.delete(key);
      for (const [k, m] of rows) this.remember(k, m);
      if (this.memory.has(key)) { image.close(); this.notify(); return; }
      this.waiting = { key, run: () => { this.busy = true; void this.compute(key, image, r.target).then(() => this.notify(), () => undefined).finally(() => { this.busy = false; this.next(); }); } };
      this.next();
    });
  }
  private next(): void { if (this.busy || !this.waiting) return; const { run } = this.waiting; this.waiting = null; run(); }

  compute(key: string, image: ImageBitmap | null, target: MatteRequest['target'], signal?: AbortSignal, onProgress?: Parameters<typeof callAi>[2]): Promise<Mask | null> {
    const running = this.computing.get(key);
    if (running) { image?.close(); return running; }
    if (!image) return Promise.resolve(null);
    const job = callAi('matte', { image, target }, { transfer: [image], ...(signal ? { signal } : {}), ...onProgress }).then(({ mask, width, height }) => {
      const m = { data: mask, width, height };
      this.remember(key, m);
      this.lastError = null;
      void this.store.put(key, m);
      if (this.wanted.delete(key)) this.notify();
      return m;
    }, (e: Error) => { if (e.name !== 'AbortError') { this.failedAt = performance.now(); this.lastError = e; this.notify(); } throw e; }).finally(() => this.computing.delete(key));
    this.computing.set(key, job);
    return job;
  }
  shrink = shrink;
  has(key: string): boolean { return this.memory.has(key); }
  storedKeys(prefix: string): Promise<Set<string>> { return this.store.keys(prefix); }
  async clear(): Promise<void> { this.memory.clear(); this.frames.clear(); this.bytes = 0; await this.store.clear(); }

  private notify(): void { for (const l of this.listeners) l(); }
  private remember(key: string, mask: Mask): void {
    const old = this.memory.get(key);
    if (old) this.bytes -= old.data.byteLength;
    this.memory.delete(key); this.memory.set(key, mask);
    this.bytes += mask.data.byteLength;
    for (const [k, m] of this.memory) { if (this.bytes <= MEMORY_BYTES) break; this.memory.delete(k); this.bytes -= m.data.byteLength; }
  }
  private toFrame(key: string, mask: Mask): MediaFrame {
    let f = this.frames.get(key);
    if (!f) {
      const canvas = new OffscreenCanvas(mask.width, mask.height), image = new ImageData(mask.width, mask.height), n = mask.data.length;
      const px = new Uint32Array(image.data.buffer);
      for (let i = 0; i < n; i++) { const v = mask.data[i]!; px[i] = 0xff000000 | (v << 16) | (v << 8) | v; }
      canvas.getContext('2d')!.putImageData(image, 0, 0);
      f = { source: canvas, width: mask.width, height: mask.height, rotation: 0, key: `matte|${key}` };
    } else this.frames.delete(key);
    this.frames.set(key, f);
    if (this.frames.size > 32) this.frames.delete(this.frames.keys().next().value!);
    return f;
  }
}
/** 全应用共用一份遮罩缓存：预览、导出、封面取到的是同一结果 */
export const mattes = new Mattes();
