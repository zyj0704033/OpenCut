import { diskCache } from '../io/cache.ts';
import { Mp4Muxer } from '../io/mux.ts';
import { openMedia } from '../io/open.ts';
import { VideoIndex, VideoStream } from './stream.ts';

const SHORT_SIDE = 720, KEY_EVERY = 12;
const scope = self as unknown as { postMessage(m: unknown): void; onmessage: ((e: MessageEvent<{ key: string; blob: Blob } | { pause: boolean }>) => void) | null };
let paused = false, resume: (() => void) | null = null;

/** 生成小尺寸、关键帧密集的版本：帧的时刻与原片逐一对应，预览换用后画面内容不变 */
async function build(key: string, blob: Blob): Promise<boolean> {
  const info = await openMedia(blob);
  if (!info?.video) return false;
  const index = new VideoIndex(blob, info.video), { codedWidth: w, codedHeight: h } = info.video, k = Math.min(1, SHORT_SIDE / Math.min(w, h));
  const width = Math.max(2, Math.round((w * k) / 2) * 2), height = Math.max(2, Math.round((h * k) / 2) * 2), bitrate = Math.round(width * height * Math.max(24, info.video.fps) * 0.14);
  let config: VideoEncoderConfig | null = null;
  for (const codec of ['avc1.640033', 'avc1.4d0033', 'avc1.42e033']) { const c: VideoEncoderConfig = { codec, width, height, bitrate, latencyMode: 'realtime' }; if ((await VideoEncoder.isConfigSupported(c)).supported) { config = c; break; } }
  if (!config) return false;
  const sink = await diskCache.sink('proxy', key), stream = new VideoStream(index, { ahead: 8 }), canvas = new OffscreenCanvas(width, height), g = canvas.getContext('2d', { alpha: false })!;
  let done = false, muxer: Mp4Muxer | null = null, writing: Promise<void> = Promise.resolve(), failure: unknown = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const d = meta?.decoderConfig;
      if (d) muxer ??= new Mp4Muxer(sink, { expectedMs: info.video!.durationMs, audio: null, video: { codec: d.codec, description: new Uint8Array(ArrayBuffer.isView(d.description) ? (d.description as Uint8Array).slice().buffer : (d.description as ArrayBuffer)), width, height, timescale: 90000, frameTicks: 90000 / 30, color: null } });
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const packet = { data, pts: chunk.timestamp, duration: chunk.duration ?? 33333, key: chunk.type === 'key' };
      writing = writing.then(() => muxer!.addVideo(packet));
    },
    error: (e) => { failure = e; },
  });
  encoder.configure(config);
  try {
    for (let r = index.at(0), n = 0; r < index.count; r++, n++) {
      while (paused) await new Promise<void>((resolve) => { resume = resolve; });
      if (failure) throw failure;
      const got = await stream.get(index.times[r]! / 1000);
      if (!got) throw new Error('解码失败');
      g.drawImage(got.frame, 0, 0, width, height);
      const at = n ? index.times[r]! : 0, next = index.times[r + 1] ?? at + 33333, frame = new VideoFrame(canvas, { timestamp: Math.round(at), duration: Math.max(1, Math.round(next - at)) });
      encoder.encode(frame, { keyFrame: n % KEY_EVERY === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 4) await new Promise((resolve) => encoder.addEventListener('dequeue', resolve, { once: true }));
    }
    await encoder.flush();
    await writing;
    if (!muxer) return false;
    await (muxer as Mp4Muxer).finish(0);
    await sink.close('video/mp4');
    return (done = true);
  } finally { if (!done) await sink.abort(); stream.close(); if (encoder.state !== 'closed') encoder.close(); }
}
let queue: Promise<unknown> = Promise.resolve();
scope.onmessage = ({ data }) => {
  if ('pause' in data) { paused = data.pause; if (!paused) { resume?.(); resume = null; } return; }
  queue = queue.then(() => build(data.key, data.blob)).catch(() => false).then((ok) => scope.postMessage({ key: data.key, ok }));
};
