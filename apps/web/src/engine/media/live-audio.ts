import type { Draft } from '@opencut/core';
import type { AudioEngine, MixSession } from './audio/client.ts';
import { RATE } from './audio/constants.ts';

/** 提前排好的声音长度（秒）；页面在后台时定时器变慢，需更长 */
const AHEAD = 0.8, AHEAD_HIDDEN = 2.5;
const CHUNK = 9600;

export interface LiveSource { draft: Draft; sequenceId: string }

/**
 * 实时播放：混音结果按块排入音频时钟，时钟本身就是播放时间的唯一依据。
 * 播放中修改草稿时，从稍后的时刻换成新的混音，声音不中断。
 */
export class LiveAudio {
  private readonly context: AudioContext;
  private readonly output: AudioNode;
  private readonly engine: AudioEngine;
  private session: MixSession | null = null;
  private nodes: { node: AudioBufferSourceNode; end: number }[] = [];
  private epoch = 0;
  /** 时间线 fromMs 对应音频时钟 origin 秒 */
  private origin = 0; private fromMs = 0; private rate = 1;
  private swapping = false; private next: LiveSource | null = null;
  constructor(context: AudioContext, output: AudioNode, engine: AudioEngine) { this.context = context; this.output = output; this.engine = engine; }

  /** 准备好第一块声音后才开始计时 */
  async start(source: LiveSource, fromMs: number, rate: number): Promise<boolean> {
    const mine = ++this.epoch;
    this.rate = rate;
    const session = await this.engine.open(source.draft, source.sequenceId, fromMs, rate), first = await session.pull(CHUNK);
    if (mine !== this.epoch) { session.close(); return false; }
    this.session = session;
    this.origin = this.grid(this.context.currentTime + 0.04); this.fromMs = fromMs;
    this.schedule(first, this.origin);
    void this.fill(mine, session, this.origin, 1);
    return true;
  }
  private grid(seconds: number): number { return Math.ceil(seconds * RATE) / RATE; }
  /** 当前听到的时间线时刻 */
  now(): number {
    const latency = Math.min(0.5, this.context.outputLatency || this.context.baseLatency || 0);
    return this.fromMs + Math.max(0, this.context.currentTime - latency - this.origin) * 1000 * this.rate;
  }
  private schedule(data: Float32Array<ArrayBuffer>[], at: number): void {
    const n = data[0]!.length, late = Math.max(0, this.context.currentTime + 0.003 - at);
    if (late * RATE >= n) return;
    const buffer = this.context.createBuffer(2, n, RATE), node = this.context.createBufferSource();
    data.forEach((c, i) => buffer.copyToChannel(c, i));
    node.buffer = buffer;
    node.connect(this.output);
    // 迟到的块跳过已错过的部分，保持与时钟对齐
    if (late) node.start(at + late, late); else node.start(at);
    this.nodes = this.nodes.filter((x) => x.end > this.context.currentTime);
    this.nodes.push({ node, end: at + n / RATE });
  }
  private async fill(mine: number, session: MixSession, origin: number, index: number): Promise<void> {
    const alive = () => mine === this.epoch && session === this.session;
    for (let k = index; alive(); k++) {
      const at = origin + (k * CHUNK) / RATE, ahead = document.hidden ? AHEAD_HIDDEN : AHEAD;
      for (let wait = at - this.context.currentTime - ahead; wait > 0 && alive(); wait = at - this.context.currentTime - ahead) await new Promise((r) => setTimeout(r, Math.min(200, Math.max(10, wait * 1000))));
      if (!alive()) return;
      const data = await session.pull(CHUNK).catch(() => null);
      if (!data || !alive()) return;
      this.schedule(data, at);
    }
  }
  /** 草稿已变化：换用新混音。连续变化时只处理最后一次 */
  update(source: LiveSource): void {
    this.next = source;
    if (!this.swapping && this.session) void this.swap();
  }
  private async swap(): Promise<void> {
    this.swapping = true;
    const mine = this.epoch;
    while (this.next && mine === this.epoch) {
      const source = this.next;
      this.next = null;
      const at = this.grid(this.context.currentTime + 0.12), ms = Math.round(this.fromMs + (at - this.origin) * 1000 * this.rate), when = this.grid(this.origin + (ms - this.fromMs) / 1000 / this.rate);
      let session: MixSession, first: Float32Array<ArrayBuffer>[];
      try { session = await this.engine.open(source.draft, source.sequenceId, Math.max(0, ms), this.rate); first = await session.pull(CHUNK); } catch { break; }
      if (mine !== this.epoch) { session.close(); break; }
      this.session?.close();
      this.session = session;
      const cut = Math.max(when, this.context.currentTime + 0.003);
      for (const { node, end } of this.nodes) if (end > cut) try { node.stop(cut); } catch { /* 已结束 */ }
      this.nodes = [];
      this.schedule(first, when);
      void this.fill(mine, session, when, 1);
      await new Promise((r) => setTimeout(r, 60));
    }
    this.swapping = false;
  }
  stop(): void {
    this.epoch++; this.next = null;
    this.session?.close(); this.session = null;
    for (const { node } of this.nodes) { try { node.stop(); } catch { /* 尚未开始 */ } node.disconnect(); }
    this.nodes = [];
  }
}
