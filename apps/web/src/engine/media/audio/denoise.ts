import wasmUrl from '@jitsi/rnnoise-wasm/dist/rnnoise.wasm?url';
import { stereo, type Stereo } from './constants.ts';
import type { Stage } from './stretch.ts';

interface Rnnoise { _malloc(n: number): number; _free(p: number): void; _rnnoise_create(model: number): number; _rnnoise_destroy(p: number): void; _rnnoise_process_frame(state: number, out: number, input: number): number; HEAPF32: Float32Array }
const FRAME = 480;
let loading: Promise<Rnnoise> | null = null;
/** 首次使用时才加载降噪模型 */
export function loadDenoiser(url: string = wasmUrl): Promise<Rnnoise> {
  loading ??= import('@jitsi/rnnoise-wasm/dist/rnnoise.js').then(({ default: create }) => create({ locateFile: () => url }) as Promise<Rnnoise>);
  loading.catch(() => { loading = null; });
  return loading;
}

/** 人声降噪（RNNoise）。模型固有一帧延迟，已在内部补偿，输出与输入对齐 */
export class DenoiseStage implements Stage {
  private readonly source: Stage;
  private module: Rnnoise | null = null;
  private states: [number, number] = [0, 0]; private buffer = 0;
  private ready: Stereo = stereo(0); private skip = FRAME;
  constructor(source: Stage) { this.source = source; }
  async pull(n: number): Promise<Stereo> {
    if (!this.module) { const m = (this.module = await loadDenoiser()); this.states = [m._rnnoise_create(0), m._rnnoise_create(0)]; this.buffer = m._malloc(FRAME * 4); }
    const need = n + this.skip - this.ready[0].length;
    if (need > 0) {
      const size = Math.ceil(need / FRAME) * FRAME, input = await this.source.pull(size), m = this.module;
      for (const c of [0, 1] as const) for (let at = 0; at < size; at += FRAME) {
        const frame = input[c].subarray(at, at + FRAME), p = this.buffer >> 2;
        // 模型按 16 位整数幅度训练
        for (let i = 0; i < FRAME; i++) m.HEAPF32[p + i] = frame[i]! * 32768;
        m._rnnoise_process_frame(this.states[c], this.buffer, this.buffer);
        for (let i = 0; i < FRAME; i++) frame[i] = m.HEAPF32[p + i]! / 32768;
      }
      this.ready = this.ready.map((old, c) => { const next = new Float32Array(old.length + size); next.set(old); next.set(input[c as 0 | 1], old.length); return next; }) as Stereo;
    }
    const from = this.skip;
    this.skip = 0;
    const out: Stereo = [this.ready[0].slice(from, from + n), this.ready[1].slice(from, from + n)];
    this.ready = [this.ready[0].slice(from + n), this.ready[1].slice(from + n)];
    return out;
  }
  dispose(): void { const m = this.module; if (m) { for (const s of this.states) m._rnnoise_destroy(s); m._free(this.buffer); this.module = null; } }
}
