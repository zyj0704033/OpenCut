import { ROOT, catalog, frameToMs, sequenceDuration, type Draft } from '@opencut/core';
import { MediaError, type ExportCapabilities, type ExportOptions, type ExportProgress, type ExportResult, type Exporter, type Renderer } from '@/contracts';
import type { AudioEngine, MixSession } from './audio/client.ts';
import { PER_MS, RATE } from './audio/constants.ts';
import { mp3FrameBytes } from './audio/mp3.ts';
import { AudioTrackEncoder, VideoTrackEncoder, audioFormat, chooseAudio, videoConfig } from './encode.ts';
import type { MediaDeps } from './index.ts';
import { Mp4Muxer, WebmMuxer, frameTimebase, type EncodedPacket, type Muxer, type VideoFormat } from './io/mux.ts';
import { openDiskSink, openMemorySink, pruneExports, type Sink } from './io/sink.ts';
import { MediaFrameSource } from './video/frames.ts';
import type { MediaLibrary } from './video/library.ts';
import type { ProxyBuilder } from './video/proxy.ts';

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
const openSink = (): Promise<Sink> => openDiskSink().catch((e: unknown) => { if (e instanceof MediaError) throw e; return openMemorySink(); });

function wavHeader(samples: number): Uint8Array<ArrayBuffer> {
  const v = new DataView(new ArrayBuffer(44)), size = Math.min(0xffffffff - 36, samples * 4), text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); v.setUint32(4, 36 + size, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, size, true);
  return new Uint8Array(v.buffer);
}

export function createExporter(deps: MediaDeps, engine: { library: MediaLibrary; audio: AudioEngine; proxies: ProxyBuilder }): Exporter {
  let capabilities: Promise<ExportCapabilities> | null = null;
  const detect = async (): Promise<ExportCapabilities> => {
    const list: ExportOptions['videoCodec'][] = ['h264', 'hevc', 'vp9', 'av1'], ok = await Promise.all(list.map((c) => videoConfig(c, 1280, 720, 30, 5_000_000)));
    const videoCodecs = list.filter((_, i) => ok[i]);
    let maxHeight = 1080;
    for (const [w, h] of [[2560, 1440], [3840, 2160]] as const) if ((await Promise.all(videoCodecs.map((c) => videoConfig(c, w, h, 30, 20_000_000)))).some(Boolean)) maxHeight = h;
    const mp4 = videoCodecs.some((c) => c !== 'vp9'), webm = videoCodecs.some((c) => c === 'vp9' || c === 'av1');
    return { formats: [...(mp4 ? ['mp4' as const] : []), ...(webm ? ['webm' as const] : []), 'gif', 'mp3', 'wav'], videoCodecs, maxHeight };
  };

  async function run(draft: Draft, options: ExportOptions, { onProgress, signal }: { onProgress?: (p: ExportProgress) => void; signal?: AbortSignal } = {}): Promise<ExportResult> {
    const total = sequenceDuration(draft), startMs = Math.max(0, options.range?.startMs ?? 0), endMs = Math.min(total, options.range?.endMs ?? total), durationMs = endMs - startMs;
    if (durationMs <= 0) throw new MediaError('没有可导出的内容');
    const cleanups: (() => void)[] = [], report = (p: ExportProgress) => onProgress?.(p), check = () => signal?.throwIfAborted();
    const result = (blob: Blob, extension: string, videoCodec: string | null, audioCodec: string | null, ms = durationMs): ExportResult => ({ blob, fileName: `${options.name.replace(/[\\/:*?"<>|\n]/g, '_').trim() || '未命名'}.${extension}`, mimeType: blob.type, durationMs: ms, videoCodec, audioCodec });
    const mix = async (): Promise<MixSession> => { const s = await engine.audio.open(draft, ROOT, startMs); cleanups.push(() => s.close()); return s; };
    const open = (width: number, height: number): { renderer: Renderer; canvas: OffscreenCanvas } => {
      const canvas = new OffscreenCanvas(width, height), frames = new MediaFrameSource(engine.library, { ahead: 10 });
      const renderer = deps.render.createRenderer(canvas, { frames, content: deps.content, mattes: deps.mattes, faces: deps.faces, files: deps.files, catalog });
      cleanups.push(() => { renderer.dispose(); frames.dispose(); });
      renderer.resize(width, height);
      return { renderer, canvas };
    };
    check();
    report({ phase: 'prepare', ratio: 0, etaMs: null });
    await pruneExports(1);
    engine.proxies.pause(true);
    cleanups.push(() => engine.proxies.pause(false));
    // 长时间导出时防止电脑休眠
    const lock = await navigator.wakeLock?.request('screen').catch(() => null);
    if (lock) cleanups.push(() => void lock.release().catch(() => undefined));
    let sink: Sink | null = null;
    try {
      if (options.format === 'mp3') {
        const session = await mix(), samples = Math.round(durationMs * PER_MS), eta = estimator(samples), kbps = options.audioBitrate / 1000;
        sink = await openSink();
        // 首帧存放总长度等信息，编码完才知道，先占位
        for (let at = 0; at < samples; at += AUDIO_STEP) {
          check();
          const n = Math.min(AUDIO_STEP, samples - at), { data } = await session.mp3(n, kbps);
          if (!at) await sink.append(new Uint8Array(mp3FrameBytes(kbps)));
          await sink.append(data);
          report({ phase: 'audio', ratio: (at + n) / samples, etaMs: eta(at + n) });
        }
        const { data, info } = await session.mp3(0, kbps);
        await sink.append(data);
        await sink.patch(0, info!);
        return result(await sink.close('audio/mpeg'), 'mp3', null, 'mp3');
      }
      if (options.format === 'wav') {
        const session = await mix(), samples = Math.round(durationMs * PER_MS), eta = estimator(samples);
        sink = await openSink();
        await sink.append(wavHeader(samples));
        for (let at = 0; at < samples; at += AUDIO_STEP) {
          check();
          const n = Math.min(AUDIO_STEP, samples - at), [l, r] = await session.pull(n), out = new Int16Array(n * 2);
          for (let i = 0; i < n; i++) { out[i * 2] = Math.max(-1, Math.min(1, l![i]!)) * 32767; out[i * 2 + 1] = Math.max(-1, Math.min(1, r![i]!)) * 32767; }
          await sink.append(new Uint8Array(out.buffer));
          report({ phase: 'audio', ratio: (at + n) / samples, etaMs: eta(at + n) });
        }
        return result(await sink.close('audio/wav'), 'wav', null, 'pcm');
      }

      const gif = options.format === 'gif', fps = gif ? Math.min(50, options.fps) : options.fps, width = Math.max(2, Math.round(options.width / 2) * 2), height = Math.max(2, Math.round(options.height / 2) * 2);
      // 与时间线帧数一致；不足一帧的尾巴按一帧计
      const count = Math.max(1, Math.round((durationMs * fps) / 1000)), eta = estimator(count);
      const step = (i: number) => report({ phase: 'video', ratio: (i + 1) / count, etaMs: eta(i + 1) });
      if (gif) {
        const { renderer, canvas } = open(width, height), worker = new Worker(new URL('./gif.worker.ts', import.meta.url), { type: 'module' });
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
  return { getCapabilities: () => (capabilities ??= detect()), run };
}
