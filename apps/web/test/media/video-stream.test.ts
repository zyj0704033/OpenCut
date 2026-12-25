import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PacketList, type VideoTrack } from '@/engine/media/io/types.ts';
import { VideoIndex, VideoStream } from '@/engine/media/video/stream.ts';

/** 假解码器：每送入一包，稍后输出一帧；记下送入次数与是否从关键帧开始 */
let decoded: string[] = [], open = 0;
class FakeFrame {
  readonly timestamp: number; readonly duration = null; readonly format: string; readonly colorSpace = {}; readonly visibleRect = { width: 2, height: 2 }; readonly displayWidth = 2; readonly displayHeight = 2;
  readonly data: Uint8Array;
  constructor(data: Uint8Array, init: { timestamp: number; format: string }) { this.timestamp = init.timestamp; this.format = init.format; this.data = data.slice(); open++; }
  copyTo(out: Uint8Array, { layout }: { layout: { offset: number }[] }): Promise<void> { out.set(this.data.subarray(0, 4), layout[0]!.offset); return Promise.resolve(); }
  close(): void { open--; }
}
class FakeDecoder extends EventTarget {
  state = 'unconfigured'; decodeQueueSize = 0;
  private kind = ''; private fresh = true; private queue: { timestamp: number; type: string }[] = []; private readonly init: { output(f: FakeFrame): void }; private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(init: { output(f: FakeFrame): void }) { super(); this.init = init; }
  configure(c: { codec: string }): void { this.kind = c.codec; this.state = 'configured'; this.fresh = true; }
  decode(c: { timestamp: number; type: string }): void {
    if (this.fresh && c.type !== 'key') throw new DOMException('须从关键帧开始', 'DataError');
    this.fresh = false; decoded.push(this.kind); this.queue.push(c); this.decodeQueueSize++;
    this.timer ??= setTimeout(() => this.work());
  }
  private work(): void {
    this.timer = undefined;
    const c = this.queue.shift();
    if (!c) return;
    // 先出队再输出，两者之间隔一拍，与真实解码器一致
    this.decodeQueueSize--; this.dispatchEvent(new Event('dequeue'));
    setTimeout(() => { if (this.state === 'configured') this.init.output(new FakeFrame(new Uint8Array(4).fill((c.timestamp / 1000) % 256), { timestamp: c.timestamp, format: 'I420' })); });
    if (this.queue.length) this.timer = setTimeout(() => this.work());
  }
  reset(): void { this.queue = []; this.decodeQueueSize = 0; this.state = 'unconfigured'; clearTimeout(this.timer); this.timer = undefined; }
  close(): void { this.reset(); this.state = 'closed'; }
  async flush(): Promise<void> { while (this.queue.length) await new Promise((r) => setTimeout(r, 1)); await new Promise((r) => setTimeout(r, 2)); }
}
beforeEach(() => { decoded = []; open = 0; vi.stubGlobal('VideoDecoder', FakeDecoder); vi.stubGlobal('VideoFrame', FakeFrame); vi.stubGlobal('EncodedVideoChunk', class { constructor(init: object) { Object.assign(this, init); } }); });
afterEach(() => vi.unstubAllGlobals());

const FRAMES = 128;
function track(alphaKeys?: number[]): VideoTrack {
  const list = new PacketList();
  for (let i = 0; i < FRAMES; i++) list.push(i, 1, i * 40_000, 40_000, i === 0 || i === 90);
  const key = new Uint8Array(FRAMES);
  for (const k of alphaKeys ?? []) key[k] = 1;
  return { kind: 'video', codec: 'color', description: null, packets: list.done(), durationMs: FRAMES * 40, codedWidth: 2, codedHeight: 2, width: 2, height: 2, rotation: 0, fps: 25, ...(alphaKeys ? { alpha: { codec: 'alpha', key, offset: new Float64Array(FRAMES), size: new Uint32Array(FRAMES).fill(1) } } : {}) };
}
const blob = new Blob([new Uint8Array(FRAMES)]);

test('倒着逐帧取：成段解码并复用，不会每退几帧就从关键帧重来', async () => {
  const stream = new VideoStream(new VideoIndex(blob, track()), { ahead: 6 });
  for (let r = 85; r >= 0; r--) expect((await stream.get(r * 40))!.rank).toBe(r);
  expect(decoded.length).toBeLessThan(FRAMES * 3);
  stream.close(); await new Promise((r) => setTimeout(r, 10));
  expect(open, '画面全部释放').toBe(0);
});

test('透明通道的关键帧与画面错开时，任意定位都取到同一帧的透明度', async () => {
  const stream = new VideoStream(new VideoIndex(blob, track([0, 17, 60, 101])), { ahead: 6 });
  for (const r of [0, 1, 2, 95, 96, 30, 29, 28, 127, 126, 89, 90, 91, 61, 5, 120]) {
    const { frame, rank } = (await stream.get(r * 40))!, { format, data } = frame as unknown as FakeFrame;
    expect(rank).toBe(r); expect(format).toBe('I420A');
    // 前 4 字节为亮度，其后两个色度各 1 字节，再后为透明度
    expect([...data.subarray(0, 4)], `第 ${r} 帧画面`).toEqual([r, r, r, r]); expect([...data.subarray(6, 10)], `第 ${r} 帧透明度`).toEqual([r, r, r, r]);
  }
  expect(decoded).toContain('alpha');
  stream.close(); await new Promise((r) => setTimeout(r, 10));
  expect(open, '画面全部释放').toBe(0);
});
