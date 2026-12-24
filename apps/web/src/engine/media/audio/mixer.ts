import { catalog, collectAudio, resolveParams, type Draft, type MediaSegment } from '@opencut/core';
import { PER_MS, RATE, stereo, type SoundReader, type Stereo } from './constants.ts';
import { DenoiseStage } from './denoise.ts';
import { voiceEffects, type Processor } from './effects.ts';
import { Limiter } from './limiter.ts';
import { normalizeGain } from './loudness.ts';
import { ReversedSound, StageSound, StretchStage, VarispeedStage, type Stage } from './stretch.ts';

/** 剪切点两侧各重叠这么多采样做交叉淡化，消除爆音；连续的两段（刚分割的片段）相加后与原声完全一致 */
const SEAM = 120;
/** 音量曲线的计算间隔 */
const CONTROL = 64;
/** 余音末尾的收束长度 */
const RELEASE = RATE / 5;

export interface MixSources {
  sound(assetId: string): Promise<SoundReader | null>;
  /** 素材每 100ms 的计权能量，用于响度统一 */
  energies(assetId: string): Promise<ArrayLike<number> | null>;
}

const effectOf = ({ audio }: MediaSegment) => {
  const ref = audio.voiceEffect, effect = ref ? voiceEffects[ref.resourceId] : undefined;
  return effect && { ...effect, params: resolveParams(catalog.get(ref!.resourceId), ref!.params) };
};
/** 片段结束后回声、混响还要响多久（采样）。结尾已淡出到无声的没有余音 */
const tailOf = (s: MediaSegment): number => {
  const effect = effectOf(s), ms = effect?.tailMs?.(effect.params) ?? 0;
  return ms && s.gainAt(s.endMs) > 1e-4 ? Math.round(ms * PER_MS) : 0;
};

/** 一段素材从取样到效果的完整处理；播放与导出都由它产出 */
class Voice {
  readonly start: number; readonly end: number;
  /** 全部声音（含余音）结束的位置 */
  readonly stop: number;
  private readonly segment: MediaSegment; private readonly tail: number;
  private stage: Stage | null = null; private denoiser: DenoiseStage | null = null;
  private process: Processor | null = null; private level = 1;
  private readonly soft: boolean;
  /** 下一个要产出的采样 */
  private position = 0;
  constructor(segment: MediaSegment) {
    this.segment = segment; this.tail = tailOf(segment);
    this.start = Math.round(segment.startMs * PER_MS); this.end = Math.round(segment.endMs * PER_MS);
    this.stop = this.end + SEAM + this.tail;
    // 从素材开头播放时不必淡入，保住起音
    this.soft = segment.reversed || segment.sourceAt(segment.startMs) > 1;
  }
  async open(sources: MixSources, at: number): Promise<void> {
    const { segment, start, end, tail } = this, { audio, clip } = segment;
    let sound = await sources.sound(segment.assetId);
    if (!sound) return;
    const effect = effectOf(segment), params = effect?.params ?? {};
    if (segment.reversed) sound = new ReversedSound(sound);
    const sign = segment.reversed ? -1 : 1, origin = segment.sourceAt(segment.startMs) * PER_MS * sign, rate = segment.constantRate;
    const map = rate !== null ? (t: number) => origin + (t - start) * rate : (t: number) => segment.sourceAt(t / PER_MS) * PER_MS * sign;
    const ratio = (semitones: number) => 2 ** (semitones / 12), extra = effect?.pitch?.(params) ?? 0;
    // 降噪模型只认识自然人声，变声的音调放到降噪之后
    const pitch = ratio(audio.pitch + (audio.denoise ? 0 : extra));
    // 从中途起播时先处理前面一段，恢复效果的状态：余音越长，需要的越多
    const warm = tail ? Math.max(RATE, Math.min(RATE * 4, tail)) : effect?.create ? RATE : audio.denoise ? 14400 : 0;
    const p = Math.max(start, Math.min(at, end) - warm);
    let stage: Stage;
    if (rate === 1 || !audio.preservePitch) {
      const direct = new VarispeedStage(sound, map, pitch === 1 ? p : p - 9600);
      stage = pitch === 1 ? direct : new StretchStage(new StageSound(direct, p - 9600), (t) => t, p, pitch);
    } else stage = new StretchStage(sound, map, p, pitch);
    if (audio.denoise) {
      stage = this.denoiser = new DenoiseStage(stage);
      if (extra) stage = new StretchStage(new StageSound(stage, p), (t) => t, p, ratio(extra));
    }
    if (audio.normalize) { const e = await sources.energies(segment.assetId); if (e) this.level = normalizeGain(e, clip.source.startMs, clip.source.startMs + clip.source.durationMs); }
    this.process = effect?.create?.(params) ?? null;
    this.stage = stage; this.position = p;
    if (at > p) await this.pull(at - p);
  }
  /** 剪切点两侧的淡化系数 */
  private seam(i: number): number {
    const { start, end } = this;
    return (this.soft && i < start + SEAM ? (i - start + 0.5) / SEAM : 1) * (i >= end ? 1 - (i - end + 0.5) / SEAM : 1);
  }
  private async pull(n: number): Promise<Stereo> {
    const from = this.position, live = Math.max(0, Math.min(n, this.end + SEAM - from));
    this.position += n;
    let block = live ? await this.stage!.pull(live) : stereo(0);
    if (live < n) block = block.map((x) => { const y = new Float32Array(n); y.set(x); return y; }) as Stereo;
    // 有余音时在进入效果之前淡化剪切点，余音因此自然延续；分割成两段后叠加起来仍与未分割一致
    if (this.tail) for (let i = 0; i < live; i++) if (from + i < this.start + SEAM || from + i >= this.end) { const g = this.seam(from + i); block[0][i]! *= g; block[1][i]! *= g; }
    this.process?.(block);
    return block;
  }
  /** 叠加 [from, from+n) 到 out；须按时间顺序连续调用 */
  async mix(from: number, n: number, out: Stereo): Promise<void> {
    if (!this.stage) return;
    const { start, end, stop, tail, segment, level } = this, a = Math.max(from, start), b = Math.min(from + n, stop);
    if (b <= a) return;
    const block = await this.pull(b - a);
    const gainAt = (t: number) => segment.gainAt(Math.min(t, end) / PER_MS) * level;
    let g0 = gainAt(a);
    for (let t = a; t < b;) {
      const next = Math.min(b, (Math.floor(t / CONTROL) + 1) * CONTROL), g1 = gainAt(next), slope = (g1 - g0) / (next - t);
      for (let i = t; i < next; i++) {
        let g = g0 + slope * (i - t);
        if (tail) { if (i >= stop - RELEASE) g *= (stop - i) / RELEASE; } else if (i < start + SEAM || i >= end) g *= this.seam(i);
        out[0][i - from]! += block[0][i - a]! * g; out[1][i - from]! += block[1][i - a]! * g;
      }
      t = next; g0 = g1;
    }
  }
  close(): void { this.denoiser?.dispose(); }
}

/** 顺序产出时间线的最终声音。预览、导出、离线混音都用它，因此听到的与导出的一致 */
export class Mixer implements Stage {
  private readonly sources: MixSources;
  private waiting: MediaSegment[];
  private readonly voices = new Set<Voice>();
  private readonly limiter = new Limiter();
  private at: number; private primed = false;
  constructor(draft: Draft, sequenceId: string, fromMs: number, sources: MixSources) {
    this.sources = sources; this.at = Math.round(fromMs * PER_MS);
    this.waiting = collectAudio(draft, sequenceId, { crossfade: true }).filter((s) => !s.audio.muted && s.endMs * PER_MS + SEAM + tailOf(s) > this.at);
  }
  private async block(n: number): Promise<Stereo> {
    const out = stereo(n), from = this.at, jobs: Promise<void>[] = [];
    this.waiting = this.waiting.filter((s) => {
      if (s.startMs * PER_MS >= from + n) return true;
      const v = new Voice(s);
      this.voices.add(v);
      jobs.push(v.open(this.sources, Math.max(from, v.start)));
      return false;
    });
    await Promise.all(jobs);
    await Promise.all([...this.voices].map((v) => v.mix(from, n, out)));
    this.at += n;
    for (const v of this.voices) if (v.stop <= this.at) { v.close(); this.voices.delete(v); }
    return out;
  }
  async pull(n: number): Promise<Stereo> {
    if (!this.primed) { this.primed = true; this.limiter.process(await this.block(Limiter.LATENCY)); }
    return this.limiter.process(await this.block(n));
  }
  close(): void { for (const v of this.voices) v.close(); this.voices.clear(); this.waiting = []; }
}
