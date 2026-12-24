import { MediaError } from '@/contracts';

/** 音频线程里把麦克风声音成块送出，附上该块在音频时钟上的时刻 */
const WORKLET = `registerProcessor('opencut-capture', class extends AudioWorkletProcessor {
  constructor() { super(); this.parts = []; this.count = 0; this.at = 0; }
  process(inputs) {
    const input = inputs[0];
    if (input && input[0]) {
      const n = input[0].length, mono = new Float32Array(n);
      for (const c of input) for (let i = 0; i < n; i++) mono[i] += c[i] / input.length;
      if (!this.count) this.at = currentTime;
      this.parts.push(mono); this.count += n;
      if (this.count >= 1024) {
        const out = new Float32Array(this.count); let k = 0;
        for (const p of this.parts) { out.set(p, k); k += p.length; }
        this.port.postMessage({ at: this.at, data: out }, [out.buffer]);
        this.parts = []; this.count = 0;
      }
    }
    return true;
  }
});`;
const REASONS: Record<string, string> = {
  NotAllowedError: '没有使用麦克风的权限。请点击地址栏左侧的图标，允许使用麦克风后再试',
  NotFoundError: '没有找到麦克风，请连接后再试', NotReadableError: '麦克风正被其他程序占用', OverconstrainedError: '所选的麦克风已断开，请换一个',
};

export interface Recording { sampleRate: number; chunks: Float32Array<ArrayBuffer>[]; /** 第一个采样被说出的时刻，performance.now() 时间 */ startedAt: number }

/** 一路麦克风。打开后即可看电平，start 之后的声音才会保留 */
export class Microphone {
  readonly deviceId: string;
  /** 最近一小段的峰值 0..1 */
  level = 0;
  onChunk: ((data: Float32Array) => void) | null = null;
  /** 设备被拔掉 */
  onEnded: (() => void) | null = null;
  private readonly stream: MediaStream; private readonly context: AudioContext; private readonly latencyMs: number;
  private kept: Recording | null = null;

  private constructor(stream: MediaStream, context: AudioContext) {
    this.stream = stream; this.context = context;
    const [track] = stream.getAudioTracks(), settings = track!.getSettings() as MediaTrackSettings & { latency?: number };
    this.deviceId = settings.deviceId ?? ''; this.latencyMs = Math.min(200, (settings.latency ?? 0) * 1000);
    track!.addEventListener('ended', () => this.onEnded?.());
  }
  static async open(deviceId?: string): Promise<Microphone> {
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), channelCount: 1 } }); } catch (e) { throw new MediaError(REASONS[(e as Error).name] ?? '无法打开麦克风'); }
    const context = new AudioContext({ sampleRate: 48000 }), url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    try { await context.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    const mic = new Microphone(stream, context), node = new AudioWorkletNode(context, 'opencut-capture', { numberOfOutputs: 0 });
    node.port.onmessage = ({ data }: MessageEvent<{ at: number; data: Float32Array<ArrayBuffer> }>) => mic.receive(data.at, data.data);
    context.createMediaStreamSource(stream).connect(node);
    await context.resume();
    return mic;
  }
  static async devices(): Promise<{ id: string; label: string }[]> {
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId).map((d, i) => ({ id: d.deviceId, label: d.label || `麦克风 ${i + 1}` }));
  }
  private receive(at: number, data: Float32Array<ArrayBuffer>): void {
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    this.level = Math.max(peak, this.level * 0.8);
    if (!this.kept) return;
    if (!this.kept.chunks.length) {
      const clock = this.context.getOutputTimestamp(), heard = clock.performanceTime ? clock.performanceTime + (at - clock.contextTime!) * 1000 : performance.now() - (data.length / this.context.sampleRate) * 1000;
      this.kept.startedAt = heard - this.latencyMs;
    }
    this.kept.chunks.push(data);
    this.onChunk?.(data);
  }
  start(): void { this.kept = { sampleRate: this.context.sampleRate, chunks: [], startedAt: performance.now() }; }
  stop(): Recording | null { const r = this.kept; this.kept = null; return r?.chunks.length ? r : null; }
  close(): void { this.kept = null; this.onChunk = this.onEnded = null; this.stream.getTracks().forEach((t) => t.stop()); void this.context.close(); }
}
/** 去掉开头若干毫秒，使第一个采样对上时间线的起点；为负则在前面补静音 */
export function alignRecording({ chunks, sampleRate }: Recording, skipMs: number): Float32Array<ArrayBuffer>[] {
  let skip = Math.round((skipMs * sampleRate) / 1000);
  if (skip < 0) return [new Float32Array(-skip), ...chunks];
  return chunks.flatMap((c) => { if (skip >= c.length) { skip -= c.length; return []; } const rest = skip ? c.slice(skip) : c; skip = 0; return [rest]; });
}
