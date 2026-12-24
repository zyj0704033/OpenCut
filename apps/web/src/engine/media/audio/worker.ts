import type { Asset } from '@opencut/core';
import type { PcmAudio, Waveform } from '@/contracts';
import { diskCache } from '../io/cache.ts';
import { openMedia } from '../io/open.ts';
import { PER_MS, RATE, stereo, type SoundReader, type Stereo } from './constants.ts';
import { EnergyMeter } from './loudness.ts';
import { Mixer } from './mixer.ts';
import { Mp3Encoder } from './mp3.ts';
import { BufferSound, PacketSound } from './pcm.ts';
import { sourceKey, type AudioRequests, type FromWorker, type MixOutput, type RequestName, type ToWorker } from './protocol.ts';
import { interpolate, reach } from './resample.ts';
import { StageSound, StretchStage, VarispeedStage, type Stage } from './stretch.ts';

const scope = self as unknown as { postMessage(m: FromWorker, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<ToWorker>) => void) | null };

// ---------- 向主线程要文件 ----------

let nextAsk = 1;
const asks = new Map<number, (v: unknown) => void>();
const ask = <T,>(kind: 'file' | 'decode', asset: Asset) => new Promise<T>((resolve) => { const id = nextAsk++; asks.set(id, resolve as (v: unknown) => void); scope.postMessage({ ask: id, kind, asset }); });

interface Opened { sound: SoundReader; frames: number }
const sounds = new Map<string, Promise<Opened | null>>();
/** 整段解码的声音（内置配乐、FLAC 等）占用的字节，按最近使用排列。一分钟约 23MB，试听很多首时只留最近的 */
const whole = new Map<string, number>();
const WHOLE_BYTES = 192 << 20;
function keep(key: string, bytes: number): void {
  whole.delete(key); whole.set(key, bytes);
  let total = 0;
  for (const n of whole.values()) total += n;
  // 正在混音的会话自己持有引用，不受影响
  for (const [k, n] of whole) { if (total <= WHOLE_BYTES || k === key) break; whole.delete(k); sounds.delete(k); total -= n; }
}
function open(asset: Asset): Promise<Opened | null> {
  const key = sourceKey(asset), known = whole.get(key);
  if (known !== undefined) keep(key, known);
  let p = sounds.get(key);
  if (!p) {
    p = (async () => {
      const blob = await ask<Blob | null>('file', asset);
      if (!blob) return null;
      const info = await openMedia(blob).catch(() => null), track = info?.audio;
      const supported = track && (track.pcm || (track.codec !== 'vorbis' && (await AudioDecoder.isConfigSupported({ codec: track.codec, sampleRate: track.sampleRate, numberOfChannels: track.channels, ...(track.description ? { description: track.description } : {}) }).catch(() => null))?.supported));
      if (track && supported) return { sound: new PacketSound(blob, track), frames: Math.round((track.durationMs / 1000) * RATE) };
      if (info?.video && !track) return null;
      // 其余格式（FLAC、OGG 等）交给浏览器整段解码
      const pcm = await ask<PcmAudio | null>('decode', asset);
      if (!pcm) return null;
      const sound = new BufferSound(pcm.channels, pcm.sampleRate);
      keep(key, sound.length * 8);
      return { sound, frames: sound.length };
    })();
    sounds.set(key, p);
    // 丢失的文件稍后可能重新导入，不长期记住失败
    void p.catch(() => null).then((s) => { if (!s) setTimeout(() => sounds.delete(key), 2000); });
  }
  return p;
}

// ---------- 分析：波形与响度一次完成，结果存盘 ----------

const PEAKS = 100, STEP = RATE / PEAKS, SPAN = RATE * 10, VERSION = 1;
interface Analysis { wave: Waveform; energies: Float32Array }
const analyses = new Map<string, Promise<Analysis | null>>();
function analyze(asset: Asset): Promise<Analysis | null> {
  const key = sourceKey(asset);
  let p = analyses.get(key);
  if (!p) {
    p = runAnalysis(asset, key);
    analyses.set(key, p);
    void p.catch(() => null).then((a) => { if (!a) setTimeout(() => analyses.delete(key), 2000); });
  }
  return p;
}
async function runAnalysis(asset: Asset, key: string): Promise<Analysis | null> {
  const stored = asset.source.kind === 'file' ? await diskCache.get('wave', key) : null;
  if (stored) {
    const d = await stored.arrayBuffer(), head = new Uint32Array(d.slice(0, 12));
    if (head[0] === VERSION) return { wave: { rate: PEAKS, peaks: new Float32Array(d.slice(12, 12 + head[1]! * 4)) }, energies: new Float32Array(d.slice(12 + head[1]! * 4)) };
  }
  const opened = await open(asset);
  if (!opened) return null;
  const { sound, frames } = opened, peaks = new Float32Array(Math.ceil(frames / STEP)), meter = new EnergyMeter();
  let shown = performance.now();
  for (let at = 0; at < frames; at += SPAN) {
    const n = Math.min(SPAN, frames - at), block = stereo(n);
    await sound.ensure(at, at + n);
    sound.read(at, n, block, 0);
    for (const x of block) for (let i = 0; i < n; i++) { const v = Math.abs(x[i]!), k = ((at + i) / STEP) | 0; if (v > peaks[k]!) peaks[k] = v; }
    meter.push(block);
    // 长素材边算边显示
    if (performance.now() - shown > 700) { shown = performance.now(); scope.postMessage({ wave: key, result: { rate: PEAKS, peaks: peaks.slice() } }); }
  }
  meter.finish();
  for (let i = 0; i < peaks.length; i++) peaks[i] = Math.min(1, peaks[i]!);
  const energies = Float32Array.from(meter.energies);
  if (asset.source.kind === 'file') void diskCache.put('wave', key, new Blob([new Uint32Array([VERSION, peaks.length, energies.length]), peaks, energies]));
  return { wave: { rate: PEAKS, peaks }, energies };
}

// ---------- 请求处理 ----------

interface Session { stage: Stage; mixer: Mixer; output: MixOutput; mp3?: { encoder: Mp3Encoder; samples: number; bytes: number } }
const sessions = new Map<number, Session>();
/** 取声音，需要时合并成单声道 */
async function take({ stage, output }: Session, frames: number): Promise<Float32Array<ArrayBuffer>[]> {
  const [l, r] = await stage.pull(frames);
  if (output.channels === 2) return [l, r];
  for (let i = 0; i < frames; i++) l[i] = (l[i]! + r[i]!) / 2;
  return [l];
}
let nextSession = 1;
const handlers: { [K in RequestName]: (p: AudioRequests[K][0]) => Promise<AudioRequests[K][1]> } = {
  async open({ draft, sequenceId, fromMs, rate, output = { sampleRate: RATE, channels: 2 } }) {
    // 变速曲线的换算表按冻结对象缓存
    for (const tracks of [draft.tracks, ...Object.values(draft.compounds).map((c) => c.tracks)]) for (const t of tracks) for (const c of t.clips) if ('speed' in c) Object.freeze(c.speed);
    const asset = (id: string) => draft.assets[id];
    const mixer = new Mixer(draft, sequenceId, fromMs, {
      sound: async (id) => { const a = asset(id); return a ? (await open(a).catch(() => null))?.sound ?? null : null; },
      energies: async (id) => { const a = asset(id); return a ? (await analyze(a).catch(() => null))?.energies ?? null : null; },
    });
    const from = Math.round(fromMs * PER_MS), id = nextSession++;
    const stage = rate !== 1 ? new StretchStage(new StageSound(mixer, from), (t) => from + t * rate, 0)
      : output.sampleRate !== RATE ? new VarispeedStage(new StageSound(mixer, from), (t) => from + (t * RATE) / output.sampleRate, 0) : mixer;
    sessions.set(id, { mixer, stage, output });
    return id;
  },
  async pull({ session, frames }) {
    const s = sessions.get(session);
    return s ? await take(s, frames) : stereo(frames);
  },
  async mp3({ session, frames, kbps }) {
    const s = sessions.get(session);
    if (!s) return { data: new Uint8Array(0), info: null };
    const m = (s.mp3 ??= { encoder: new Mp3Encoder(kbps, s.output), samples: 0, bytes: 0 }), [left, right] = frames ? await take(s, frames) : [], data = left ? m.encoder.encode(left, right) : m.encoder.finish();
    m.samples += frames; m.bytes += data.length;
    return { data, info: frames ? null : m.encoder.info(m.samples, m.bytes) };
  },
  async close({ session }) { sessions.get(session)?.mixer.close(); sessions.delete(session); return null; },
  async decode({ asset, sampleRate, mono, fromMs, toMs }) {
    const opened = await open(asset);
    if (!opened) return null;
    const from = Math.max(0, Math.round(fromMs * PER_MS)), to = Math.min(opened.frames, toMs === null ? Infinity : Math.round(toMs * PER_MS)), rate = sampleRate ?? RATE, step = RATE / rate, pad = reach(step);
    const total = Math.max(0, Math.round((to - from) / step)), out = Array.from({ length: mono ? 1 : 2 }, () => new Float32Array(total));
    // 分段换算采样率，长素材只保留目标采样率的数据
    for (let at = 0; at < total; at += rate * 10) {
      const n = Math.min(rate * 10, total - at), a = Math.floor(from + at * step) - pad, size = Math.ceil(n * step) + pad * 2 + 1, block = stereo(size);
      await opened.sound.ensure(a, a + size);
      opened.sound.read(a, size, block, 0);
      if (mono) for (let i = 0; i < size; i++) block[0][i] = (block[0][i]! + block[1][i]!) / 2;
      const offset = from + at * step - a;
      resampleInto(mono ? [block[0]] : block, offset, step, n, out, at);
    }
    return { sampleRate: rate, channels: out };
  },
  async forget({ key }) { sounds.delete(key); whole.delete(key); analyses.delete(key); return null; },
  async analyze({ asset }) { return (await analyze(asset))?.wave ?? null; },
};
function resampleInto(source: Float32Array<ArrayBuffer>[] | Stereo, offset: number, step: number, n: number, out: Float32Array[], at: number): void {
  if (step === 1) { out.forEach((o, c) => o.set(source[c]!.subarray(offset, offset + n), at)); return; }
  interpolate(source, (i) => offset + i * step, step, n, out, at);
}

/** 同一次混音的取数必须依次进行 */
const chains = new Map<number, Promise<unknown>>();
scope.onmessage = ({ data }) => {
  if ('reply' in data) { asks.get(data.reply)?.(data.value); asks.delete(data.reply); return; }
  const { id, name, params } = data, run = () => (handlers[name] as (p: unknown) => Promise<unknown>)(params);
  const session = (params as { session?: number }).session, job = session === undefined ? run() : (chains.get(session) ?? Promise.resolve()).then(run, run);
  if (session !== undefined) { chains.set(session, job); if (name === 'close') void job.finally(() => chains.delete(session)); }
  job.then(
    (value) => scope.postMessage({ id, value }, name === 'pull' ? (value as Float32Array<ArrayBuffer>[]).map((c) => c.buffer) : name === 'decode' && value ? (value as PcmAudio).channels.map((c) => c.buffer) : []),
    (error: unknown) => scope.postMessage({ id, error: error instanceof Error ? error.stack ?? error.message : String(error) }),
  );
};
