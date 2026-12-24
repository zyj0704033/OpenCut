import { FRAME_TOLERANCE_MS, type Asset } from '@opencut/core';
import type { FrameSource } from '@/contracts';
import { services } from '@/app/services.ts';
import type { MotionIn, MotionOut } from './motion.worker.ts';

/** 素材的帧网格：第 i 帧从 i × stepMs 开始显示 */
export interface Grid { stepMs: number; first: number; count: number }
export function gridOf(asset: Asset, startMs: number, endMs: number): Grid {
  const stepMs = 1000 / (asset.fps || 30), end = Math.min(endMs, asset.durationMs || endMs), first = Math.max(0, Math.floor((startMs + FRAME_TOLERANCE_MS) / stepMs));
  return { stepMs, first, count: Math.max(1, Math.ceil((end - FRAME_TOLERANCE_MS) / stepMs) - first) };
}
/** 分析用的画面尺寸 */
export const fitSize = (asset: Asset, long: number): { width: number; height: number } => {
  const w = asset.width || 1280, h = asset.height || 720, k = Math.min(1, long / Math.max(w, h));
  return { width: Math.max(16, Math.round(w * k)), height: Math.max(16, Math.round(h * k)) };
};

/** 同时在途的帧数：解码器的缓冲有限，不能一次送太多 */
const IN_FLIGHT = 3;
/** 一次分析：独占一个 Worker 和一路解码，不影响预览 */
export class MotionSession {
  private readonly worker = new Worker(new URL('./motion.worker.ts', import.meta.url), { type: 'module', name: 'opencut-motion' });
  private readonly frames: FrameSource = services().media.createFrameSource();
  private readonly asset: Asset;
  private readonly grid: Grid;
  private readonly signal: AbortSignal | undefined;
  private flying = 0;
  private wake: (() => void) | null = null;
  private failure: Error | null = null;
  private lastKey = '';
  onMessage: (m: MotionOut) => void = () => undefined;

  constructor(asset: Asset, grid: Grid, signal?: AbortSignal) {
    this.asset = asset; this.grid = grid; this.signal = signal;
    this.worker.onmessage = ({ data }: MessageEvent<MotionOut>) => {
      if (data.type === 'taken') this.flying--; else if (data.type === 'error') this.failure = new Error(data.message);
      this.onMessage(data); this.wake?.();
    };
    this.worker.onerror = (e) => { e.preventDefault(); this.failure = new Error(`画面分析无法启动：${e.message || '请刷新页面重试'}`); this.wake?.(); };
    signal?.addEventListener('abort', this.interrupt, { once: true });
  }
  private readonly interrupt = () => { this.wake?.(); };
  private check(): void { this.signal?.throwIfAborted(); if (this.failure) throw this.failure; }
  send(m: MotionIn, transfer: Transferable[] = []): void { if (m.type === 'frame' || m.type === 'reverse') this.flying++; this.worker.postMessage(m, transfer); }
  /** 等到条件满足；取消或出错时抛出 */
  async until(done: () => boolean): Promise<void> {
    this.check();
    while (!done()) { await new Promise<void>((resolve) => { this.wake = resolve; }); this.wake = null; this.check(); }
  }
  /** 全部送出的帧都已处理完 */
  settled(): Promise<void> { return this.until(() => this.flying === 0); }
  /** 送入第 index 帧（帧网格序号）。取不到画面时视为与上一帧相同 */
  async frame(index: number, hold = false): Promise<void> {
    await this.until(() => this.flying < IN_FLIGHT);
    const got = await this.frames.getFrame({ asset: this.asset, sourceMs: index * this.grid.stepMs, stream: 'motion' });
    this.check();
    if (!got || got.key === this.lastKey) { this.send({ type: 'frame', index, image: null, rotation: 0, hold }); return; }
    this.lastKey = got.key;
    const image = got.source instanceof VideoFrame ? got.source.clone() : await createImageBitmap(got.source);
    this.send({ type: 'frame', index, image, rotation: got.rotation, hold }, [image]);
  }
  /** 重新开始一段不相邻的帧 */
  jump(): void { this.lastKey = ''; }
  close(): void { this.signal?.removeEventListener('abort', this.interrupt); this.worker.terminate(); this.frames.dispose(); }
}
