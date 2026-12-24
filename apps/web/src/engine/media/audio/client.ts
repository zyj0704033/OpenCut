import { ROOT, getSequence, sequenceDuration, type Asset, type Draft } from '@opencut/core';
import type { AssetFiles, MediaEngine, PcmAudio, Waveform } from '@/contracts';
import { PER_MS, RATE } from './constants.ts';
import { sourceKey, type AudioRequests, type FromWorker, type MixOutput, type RequestName, type ToWorker } from './protocol.ts';
import { resample } from './resample.ts';

/** 一次顺序混音，边算边取 */
export interface MixSession {
  pull(frames: number): Promise<Float32Array<ArrayBuffer>[]>;
  /** 与 pull 二选一：直接取编码好的 MP3 数据，frames 为 0 时收尾 */
  mp3(frames: number, kbps: number): Promise<AudioRequests['mp3'][1]>;
  close(): void;
}

/** 音频 Worker 的主线程一侧。解码、混音、波形分析都在 Worker 中进行，不阻塞界面 */
export class AudioEngine {
  private readonly files: AssetFiles;
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  /** 波形的阶段结果 */
  onWave: ((key: string, wave: Waveform) => void) | null = null;
  private readonly whole: (asset: Asset) => Promise<PcmAudio | null>;
  /** whole：浏览器整段解码（FLAC、OGG 等），只能在主线程进行，在导出线程里使用时由外部代办 */
  constructor(files: AssetFiles, whole?: (asset: Asset) => Promise<PcmAudio | null>) { this.files = files; this.whole = whole ?? ((asset) => this.decodeWhole(asset)); }

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'opencut-audio' });
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if ('ask' in data) {
        const answer = (value: unknown) => worker.postMessage({ reply: data.ask, value } satisfies ToWorker);
        (data.kind === 'file' ? this.files.get(data.asset) : this.whole(data.asset)).then(answer, () => answer(null));
      } else if ('wave' in data) this.onWave?.(data.wave, data.result);
      else {
        const w = this.waiting.get(data.id);
        this.waiting.delete(data.id);
        if ('error' in data) w?.reject(new Error(data.error)); else w?.resolve(data.value);
      }
    };
    worker.onerror = (e) => { e.preventDefault(); console.error('音频线程异常', e.message); for (const w of this.waiting.values()) w.reject(new Error(e.message)); this.waiting.clear(); };
    return (this.worker = worker);
  }
  private call<K extends RequestName>(name: K, params: AudioRequests[K][0]): Promise<AudioRequests[K][1]> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.start().postMessage({ id, name, params } satisfies ToWorker);
    });
  }
  async decodeWhole(asset: Asset): Promise<PcmAudio | null> {
    const blob = await this.files.get(asset);
    if (!blob) return null;
    const b = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await blob.arrayBuffer());
    return { sampleRate: b.sampleRate, channels: Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)) };
  }

  async open(draft: Draft, sequenceId: string, fromMs: number, rate = 1, output?: MixOutput): Promise<MixSession> {
    // 语义分析和运动数据可能很大，混音用不到
    const assets = Object.fromEntries(Object.entries(draft.assets).map(([id, { analysis: _, ...a }]) => [id, a]));
    const session = await this.call('open', { draft: { ...draft, assets, motions: {} }, sequenceId, fromMs, rate, ...(output ? { output } : {}) });
    return { pull: (frames) => this.call('pull', { session, frames }), mp3: (frames, kbps) => this.call('mp3', { session, frames, kbps }), close: () => void this.call('close', { session }) };
  }
  readonly render: MediaEngine['renderAudio'] = async (draft, options = {}) => {
    const { sequenceId = ROOT, fromMs = 0, sampleRate = RATE, signal } = options, sequence = getSequence(draft, sequenceId);
    const toMs = options.toMs ?? (sequence ? sequenceDuration(sequence) : 0), total = Math.max(0, Math.round((toMs - fromMs) * PER_MS));
    const out = [new Float32Array(total), new Float32Array(total)], session = await this.open(draft, sequenceId, fromMs);
    try {
      for (let at = 0; at < total; at += RATE) { signal?.throwIfAborted(); const n = Math.min(RATE, total - at); (await session.pull(n)).forEach((x, c) => out[c]!.set(x, at)); }
    } finally { session.close(); }
    return { sampleRate, channels: resample(out, RATE, sampleRate) };
  };
  readonly decode: MediaEngine['decodeAudio'] = (asset, options = {}) => this.call('decode', { asset: strip(asset), sampleRate: options.sampleRate ?? null, mono: options.mono ?? false, fromMs: options.fromMs ?? 0, toMs: options.toMs ?? null });
  analyze(asset: Asset): Promise<Waveform | null> { return this.call('analyze', { asset: strip(asset) }); }
  forget(key: string): void { if (this.worker) void this.call('forget', { key }); }
  dispose(): void { this.worker?.terminate(); this.worker = null; }
}
const strip = ({ analysis: _, ...asset }: Asset): Asset => asset;
export { sourceKey };
