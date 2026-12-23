import { ROOT, catalog, frameToMs, msToFrame, sequenceDuration, type Draft } from '@opencut/core';
import { ArrayBufferTarget as Mp4Target, Muxer as Mp4Muxer } from 'mp4-muxer';
import { MediaError, type ExportOptions, type ExportResult, type Exporter, type FrameSource, type PcmAudio } from '@/contracts';
import type { MediaDeps } from './index.ts';
import { renderAudio } from './audio.ts';

/** 音频优先 AAC，本机不支持时用 Opus */
async function audioConfig(bitrate: number): Promise<(AudioEncoderConfig & { kind: 'aac' | 'opus' }) | null> {
  const base = { sampleRate: 48000, numberOfChannels: 2, bitrate };
  for (const [kind, codec] of [['aac', 'mp4a.40.2'], ['opus', 'opus']] as const) if ((await AudioEncoder.isConfigSupported({ ...base, codec })).supported) return { ...base, codec, kind };
  return null;
}
function wav(pcm: PcmAudio): Blob {
  const n = pcm.channels[0]!.length, c = pcm.channels.length, view = new DataView(new ArrayBuffer(44 + n * c * 2));
  const text = (at: number, s: string) => [...s].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + n * c * 2, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, c, true);
  view.setUint32(24, pcm.sampleRate, true); view.setUint32(28, pcm.sampleRate * c * 2, true); view.setUint16(32, c * 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, n * c * 2, true);
  for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) view.setInt16(44 + (i * c + k) * 2, Math.max(-1, Math.min(1, pcm.channels[k]![i]!)) * 32767, true);
  return new Blob([view.buffer], { type: 'audio/wav' });
}
async function encodeAudio(pcm: PcmAudio, config: AudioEncoderConfig, onChunk: (c: EncodedAudioChunk, m?: EncodedAudioChunkMetadata) => void): Promise<void> {
  let failure: unknown;
  const encoder = new AudioEncoder({ output: onChunk, error: (e) => { failure = e; } });
  encoder.configure(config);
  const total = pcm.channels[0]!.length, size = 4800;
  for (let at = 0; at < total; at += size) {
    const frames = Math.min(size, total - at), data = new Float32Array(frames * 2);
    for (let c = 0; c < 2; c++) data.set((pcm.channels[c] ?? pcm.channels[0]!).subarray(at, at + frames), c * frames);
    const block = new AudioData({ format: 'f32-planar', sampleRate: pcm.sampleRate, numberOfFrames: frames, numberOfChannels: 2, timestamp: Math.round((at / pcm.sampleRate) * 1e6), data });
    encoder.encode(block); block.close();
  }
  await encoder.flush();
  encoder.close();
  if (failure) throw failure;
}

export function createExporter(deps: MediaDeps, createFrames: () => FrameSource): Exporter {
  return {
    getCapabilities: async () => ({ formats: ['mp4', 'wav'], videoCodecs: ['h264'], maxHeight: 2160 }),
    async run(draft: Draft, options: ExportOptions, { onProgress, signal } = {}): Promise<ExportResult> {
      const { startMs, endMs } = options.range ?? { startMs: 0, endMs: sequenceDuration(draft) };
      const durationMs = endMs - startMs;
      if (durationMs <= 0) throw new MediaError('没有可导出的内容');
      onProgress?.({ phase: 'audio', ratio: 0, etaMs: null });
      const pcm = await renderAudio(deps.files, draft, { fromMs: startMs, toMs: endMs, ...(signal ? { signal } : {}) });
      if (options.format === 'wav') return { blob: wav(pcm), fileName: `${options.name}.wav`, mimeType: 'audio/wav', durationMs, videoCodec: null, audioCodec: 'pcm' };
      const audio = await audioConfig(options.audioBitrate);
      const width = Math.round(options.width / 2) * 2, height = Math.round(options.height / 2) * 2;
      const candidates = ['avc1.640034', 'avc1.64002a', 'avc1.4d0034', 'avc1.42003e'].map((codec): VideoEncoderConfig => ({ codec, width, height, bitrate: options.videoBitrate, framerate: options.fps }));
      let config: VideoEncoderConfig | null = null;
      for (const c of candidates) if (!config && (await VideoEncoder.isConfigSupported(c)).supported) config = c;
      if (!config) throw new MediaError('当前浏览器无法编码该分辨率的 H.264 视频');
      const target = new Mp4Target();
      const muxer = new Mp4Muxer({ target, fastStart: 'in-memory', firstTimestampBehavior: 'offset', video: { codec: 'avc', width, height, frameRate: options.fps }, ...(audio ? { audio: { codec: audio.kind, numberOfChannels: 2, sampleRate: 48000 } } : {}) });
      let failure: unknown;
      const encoder = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => { failure = e; } });
      encoder.configure(config);
      const canvas = new OffscreenCanvas(width, height), frames = createFrames();
      const renderer = deps.render.createRenderer(canvas, { frames, content: deps.content, mattes: deps.mattes, files: deps.files, catalog });
      try {
        renderer.resize(width, height);
        const total = Math.max(1, msToFrame(durationMs, options.fps)), began = performance.now();
        for (let i = 0; i < total; i++) {
          signal?.throwIfAborted();
          if (failure) throw failure;
          await renderer.render(draft, ROOT, startMs + frameToMs(i, options.fps));
          const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / options.fps), duration: Math.round(1e6 / options.fps) });
          encoder.encode(frame, { keyFrame: i % Math.round(options.fps * 2) === 0 });
          frame.close();
          while (encoder.encodeQueueSize > 8) await new Promise((r) => { encoder.addEventListener('dequeue', r, { once: true }); });
          onProgress?.({ phase: 'video', ratio: (i + 1) / total, etaMs: ((performance.now() - began) / (i + 1)) * (total - i - 1) });
        }
        await encoder.flush();
        if (audio) await encodeAudio(pcm, audio, (c, m) => muxer.addAudioChunk(c, m));
        onProgress?.({ phase: 'finalize', ratio: 1, etaMs: 0 });
        muxer.finalize();
        return { blob: new Blob([target.buffer], { type: 'video/mp4' }), fileName: `${options.name}.mp4`, mimeType: 'video/mp4', durationMs, videoCodec: 'h264', audioCodec: audio?.kind ?? null };
      } finally { if (encoder.state !== 'closed') encoder.close(); renderer.dispose(); frames.dispose(); }
    },
  };
}
