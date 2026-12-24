import { ROOT, catalog, frameToMs, sequenceDuration, type Draft } from '@opencut/core';
import { MediaError, isAudioFormat, type AudioFormat, type ExportOptions, type ExportProgress, type ExportResult, type Renderer, type RendererDeps, type RenderEngine } from '@/contracts';
import type { AudioEngine, MixSession } from '../audio/client.ts';
import { PER_MS, RATE } from '../audio/constants.ts';
import { mp3FrameBytes } from '../audio/mp3.ts';
import type { MixOutput } from '../audio/protocol.ts';
import { AudioTrackEncoder, VideoTrackEncoder, audioFormat, chooseAudio, videoConfig } from '../encode.ts';
import { Mp4Muxer, WebmMuxer, frameTimebase, type EncodedPacket, type Muxer, type VideoFormat } from '../io/mux.ts';
import { openDiskSink, openMemorySink, type Sink } from '../io/sink.ts';
import { MediaFrameSource } from '../video/frames.ts';
import type { MediaLibrary } from '../video/library.ts';

/** 导出所需的一切。通常在导出线程里组装，线程不可用时由主线程提供 */
export interface ExportEnvironment extends Omit<RendererDeps, 'frames' | 'catalog'> { render: RenderEngine; library: MediaLibrary; audio: AudioEngine }
export interface ExportHooks { onProgress?: (p: ExportProgress) => void; signal?: AbortSignal }

/** 每次混音的长度，兼作取消检查的粒度 */
const AUDIO_STEP = RATE / 2;
const KEY_SECONDS = 2;

/** 按已用时间估算剩余时间，只看最近的速度，避免开头偏慢造成误导 */
function estimator(total: number): (done: number) => number | null {
  const marks: { t: number; done: number }[] = [{ t: performance.now(), done: 0 }];
  return (done) => {
    const t = performance.now(), last = marks[marks.length - 1]!;
    if (t - last.t > 250) { marks.push({ t, done }); while (marks.length > 40) marks.shift(); }
    const first = marks[0]!;
    return done - first.done > 0 && t - first.t > 500 ? ((total - done) * (t - first.t)) / (done - first.done) : null;
  };
}

function wavHeader(samples: number, { sampleRate, channels }: MixOutput): Uint8Array<ArrayBuffer> {
  const frame = channels * 2, v = new DataView(new ArrayBuffer(44)), size = Math.min(0xffffffff - 36, samples * frame), text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); v.setUint32(4, 36 + size, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * frame, true); v.setUint16(32, frame, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, size, true);
  return new Uint8Array(v.buffer);
}
/** 只导出声音：按时间顺序取混音、编码、写出。session 须以相同的 output 打开 */
export async function writeAudio(format: AudioFormat, output: MixOutput, session: Pick<MixSession, 'pull' | 'mp3'>, sink: Sink, durationMs: number, bitrate: number, step: (done: number, total: number) => void): Promise<{ mimeType: string; codec: string }> {
  const { sampleRate, channels } = output, samples = Math.round((durationMs * sampleRate) / 1000), kbps = bitrate / 1000;
  if (format === 'mp3') {
    // 首帧存放总长度等信息，编码完才知道，先占位
    await sink.append(new Uint8Array(mp3FrameBytes(kbps, sampleRate)));
    for (let at = 0; at < samples; at += AUDIO_STEP) { const n = Math.min(AUDIO_STEP, samples - at); await sink.append((await session.mp3(n, kbps)).data); step(at + n, samples); }
    const { data, info } = await session.mp3(0, kbps);
    await sink.append(data);
    await sink.patch(0, info!);
    return { mimeType: 'audio/mpeg', codec: 'mp3' };
  }
  if (format === 'wav') {
    await sink.append(wavHeader(samples, output));
    for (let at = 0; at < samples; at += AUDIO_STEP) {
      const n = Math.min(AUDIO_STEP, samples - at), data = await session.pull(n), out = new Int16Array(n * channels);
      data.forEach((x, c) => { for (let i = 0; i < n; i++) out[i * channels + c] = Math.max(-1, Math.min(1, x[i]!)) * 32767; });
      await sink.append(new Uint8Array(out.buffer));
      step(at + n, samples);
    }
    return { mimeType: 'audio/wav', codec: 'pcm' };
  }
  const choice = await chooseAudio('mp4', bitrate, output);
  if (choice?.kind !== 'aac') throw new MediaError('此浏览器不能编码 AAC，请改选 mp3 或 wav');
  const sound = await audioFormat(choice), muxer = new Mp4Muxer(sink, { video: null, audio: sound, expectedMs: durationMs });
  let writing: Promise<void> = Promise.resolve(), failure: unknown = null;
  const encoder = new AudioTrackEncoder(choice, (p) => { if (Math.round((p.pts / 1e6) * sampleRate) < samples + sound.priming) writing = writing.then(() => muxer.addAudio(p)).catch((e: unknown) => { failure ??= e; }); });
  try {
    // 结尾多送一段静音，把编码器里滞留的声音推出来
    for (let at = 0, total = samples + sound.priming + 2048; at < total;) {
      const n = Math.min(AUDIO_STEP, at < samples ? samples - at : total - at);
      await encoder.encode(at < samples ? await session.pull(n) : Array.from({ length: channels }, () => new Float32Array(n)));
      at += n; step(Math.min(at, samples), samples);
      await writing;
      if (failure) throw failure;
    }
    await encoder.flush();
    await writing;
    if (failure) throw failure;
    await muxer.finish(samples);
  } finally { encoder.close(); }
  return { mimeType: 'audio/mp4', codec: 'aac' };
}
/** 成片至少会占多少字节；大小难以预料的格式为 0。画面简单时远小于按码率估算的值，因此打了折扣 */
function leastBytes(o: ExportOptions, durationMs: number): number {
  const seconds = durationMs / 1000;
  if (o.format === 'wav') return seconds * (o.audioSampleRate ?? RATE) * (o.audioChannels ?? 2) * 2;
  if (isAudioFormat(o.format)) return ((seconds * o.audioBitrate) / 8) * 0.8;
  return o.format === 'gif' ? 0 : ((seconds * (o.videoBitrate + o.audioBitrate)) / 8) * 0.1;
}
/** 空间明显不够时在开始前就说明，不必等渲染到一半才失败 */
const tooSmall = (bytes: number): MediaError => new MediaError(`磁盘空间不足：导出至少需要 ${megabytes(bytes)}。请清理磁盘或删除不用的草稿后重试`);
const megabytes = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

export async function runExport(env: ExportEnvironment, draft: Draft, options: ExportOptions, { onProgress, signal }: ExportHooks = {}): Promise<ExportResult> {
  const total = sequenceDuration(draft), startMs = Math.max(0, options.range?.startMs ?? 0), endMs = Math.min(total, options.range?.endMs ?? total), durationMs = endMs - startMs;
  if (durationMs <= 0) throw new MediaError('没有可导出的内容');
  const cleanups: (() => void)[] = [], report = (p: ExportProgress) => onProgress?.(p), check = () => signal?.throwIfAborted();
  const result = (blob: Blob, extension: string, videoCodec: string | null, audioCodec: string | null, ms = durationMs): ExportResult => ({ blob, fileName: `${options.name.replace(/[\\/:*?"<>|\n]/g, '_').trim() || '未命名'}.${extension}`, mimeType: blob.type, durationMs: ms, videoCodec, audioCodec });
  const mix = async (output?: MixOutput): Promise<MixSession> => { const s = await env.audio.open(draft, ROOT, startMs, 1, output); cleanups.push(() => s.close()); return s; };
  const open = (width: number, height: number): { renderer: Renderer; canvas: OffscreenCanvas } => {
    const canvas = new OffscreenCanvas(width, height), frames = new MediaFrameSource(env.library, { ahead: 10 });
    const renderer = env.render.createRenderer(canvas, { frames, content: env.content, mattes: env.mattes, faces: env.faces, files: env.files, catalog });
    cleanups.push(() => { renderer.dispose(); frames.dispose(); });
    renderer.resize(width, height);
    return { renderer, canvas };
  };
  check();
  report({ phase: 'prepare', ratio: 0, etaMs: null });
  let sink: Sink | null = null;
  const openSink = async (): Promise<Sink> => {
    const disk = await openDiskSink().catch(() => null), least = leastBytes(options, durationMs);
    if (disk && !(await disk.fits(least))) { await disk.abort(); throw tooSmall(least); }
    return disk ?? openMemorySink();
  };
  try {
    if (isAudioFormat(options.format)) {
      const output: MixOutput = { sampleRate: options.audioSampleRate ?? RATE, channels: options.audioChannels ?? 2 }, session = await mix(output);
      let eta: ReturnType<typeof estimator> | null = null;
      sink = await openSink();
      const { mimeType, codec } = await writeAudio(options.format, output, session, sink, durationMs, options.audioBitrate, (done, all) => { check(); report({ phase: 'audio', ratio: done / all, etaMs: (eta ??= estimator(all))(done) }); });
      return result(await sink.close(mimeType), options.format, null, codec);
    }

    const gif = options.format === 'gif', fps = gif ? Math.min(50, options.fps) : options.fps, width = Math.max(2, Math.round(options.width / 2) * 2), height = Math.max(2, Math.round(options.height / 2) * 2);
    // 与时间线帧数一致；不足一帧的尾巴按一帧计
    const count = Math.max(1, Math.round((durationMs * fps) / 1000)), eta = estimator(count);
    const step = (i: number) => report({ phase: 'video', ratio: (i + 1) / count, etaMs: eta(i + 1) });
    if (gif) {
      const { renderer, canvas } = open(width, height), worker = new Worker(new URL('../gif.worker.ts', import.meta.url), { type: 'module' });
      cleanups.push(() => worker.terminate());
      const exchange = (message: unknown, transfer: Transferable[] = []) => new Promise<{ bytes?: Uint8Array<ArrayBuffer> }>((resolve, reject) => { worker.onmessage = (e) => resolve(e.data as never); worker.onerror = (e) => { e.preventDefault(); reject(new MediaError('GIF 编码失败')); }; worker.postMessage(message, transfer); });
      let previous: Promise<unknown> = Promise.resolve();
      for (let i = 0; i < count; i++) {
        check();
        await renderer.render(draft, ROOT, startMs + frameToMs(i, fps));
        const frame = new VideoFrame(canvas, { timestamp: 0 }), at = (k: number) => Math.round((k * 100) / fps) * 10;
        await previous;
        previous = exchange({ frame, delayMs: at(i + 1) - at(i) }, [frame]);
        step(i);
      }
      await previous;
      report({ phase: 'finalize', ratio: 1, etaMs: 0 });
      const { bytes } = await exchange({ finish: true });
      return result(new Blob([bytes!], { type: 'image/gif' }), 'gif', 'gif', null, Math.round((count * 1000) / fps));
    }

    // 容器装不下所选编码时换成该容器的通用编码
    const format = options.format === 'webm' ? 'webm' : 'mp4', wanted = format === 'webm' ? (options.videoCodec === 'av1' ? 'av1' : 'vp9') : options.videoCodec === 'vp9' ? 'h264' : options.videoCodec;
    const config = await videoConfig(wanted, width, height, fps, options.videoBitrate);
    if (!config) throw new MediaError(`此电脑无法以 ${width}×${height} 编码 ${wanted.toUpperCase()}，请降低分辨率或更换编码`);
    const choice = await chooseAudio(format, options.audioBitrate), sound = choice && (await audioFormat(choice));
    const session = choice && (await mix()), samples = Math.round(durationMs * PER_MS), output = (sink = await openSink());
    let muxer: Muxer | null = null, writing: Promise<void> = Promise.resolve(), failure: unknown = null;
    const early: EncodedPacket[] = [];
    const write = (job: () => Promise<void>) => { writing = writing.then(job).catch((e: unknown) => { failure ??= e; }); };
    const start = (video: VideoFormat) => {
      const o = { video, audio: sound, expectedMs: durationMs };
      const m = (muxer = format === 'webm' ? new WebmMuxer(output, o) : new Mp4Muxer(output, o));
      for (const p of early.splice(0)) write(() => m.addAudio(p));
    };
    const video = new VideoTrackEncoder(config, frameTimebase(fps), start, (p) => write(() => muxer!.addVideo(p)));
    cleanups.push(() => video.close());
    const audio = choice && new AudioTrackEncoder(choice, (p) => { if (Math.round((p.pts / 1e6) * RATE) >= samples + sound!.priming) return; if (muxer) write(() => muxer!.addAudio(p)); else early.push(p); });
    if (audio) cleanups.push(() => audio.close());
    // 结尾多送一段静音，把编码器里滞留的声音推出来
    const tail = samples + (sound?.priming ?? 0) + 2048;
    const feed = async (untilMs: number) => {
      while (audio && session && audio.samples < tail && audio.samples < untilMs * PER_MS) {
        check();
        const at = audio.samples, n = Math.min(AUDIO_STEP, at < samples ? samples - at : tail - at);
        await audio.encode(at < samples ? await session.pull(n) : [new Float32Array(n), new Float32Array(n)]);
      }
    };
    const { renderer, canvas } = open(width, height), keyEvery = Math.max(1, Math.round(fps * KEY_SECONDS)), us = (i: number) => Math.round((i * 1e6) / fps);
    for (let i = 0; i < count; i++) {
      check();
      if (failure) throw failure;
      await Promise.all([feed((i * 1000) / fps + 600), renderer.render(draft, ROOT, startMs + frameToMs(i, fps))]);
      await video.encode(new VideoFrame(canvas, { timestamp: us(i), duration: us(i + 1) - us(i), alpha: 'discard' }), i % keyEvery === 0);
      if (i % 30 === 0) await writing;
      step(i);
    }
    await feed(Infinity);
    check();
    await Promise.all([video.flush(), audio?.flush()]);
    report({ phase: 'finalize', ratio: 1, etaMs: 0 });
    await writing;
    if (failure) throw failure;
    if (!muxer) throw new MediaError('视频编码失败');
    await (muxer as Muxer).finish(samples);
    return result(await output.close(format === 'webm' ? 'video/webm' : 'video/mp4'), format, wanted, choice?.kind ?? null, Math.round((count * 1000) / fps));
  } catch (error) {
    await sink?.abort();
    if (signal?.aborted) throw signal.reason;
    if (error instanceof MediaError) throw error;
    console.warn('导出失败', error);
    throw new MediaError(error instanceof DOMException && error.name === 'QuotaExceededError' ? '磁盘空间不足，无法保存导出文件' : `导出失败：${error instanceof Error ? error.message : String(error)}`);
  } finally { for (const c of cleanups.reverse()) c(); }
}
