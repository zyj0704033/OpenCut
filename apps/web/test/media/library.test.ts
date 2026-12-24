import type { Asset } from '@opencut/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AssetFiles } from '@/contracts';
import { MediaLibrary } from '@/engine/media/video/library.ts';
import { ProxyBuilder } from '@/engine/media/video/proxy.ts';
import type { VideoIndex } from '@/engine/media/video/stream.ts';

const asset = (key: string, type: 'image' | 'video' = 'image') => ({ id: key, type, name: key, source: { kind: 'file', key } }) as unknown as Asset;
let missing = new Set<string>();
const files = { get: async ({ source }: Pick<Asset, 'source'>) => (missing.has((source as { key: string }).key) ? null : new Blob([new Uint8Array(32)])) } as unknown as AssetFiles;
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); missing = new Set(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test('照片再多，解码后的占用也有上限；常用的留下，淘汰的稍后真正释放', async () => {
  let open = 0, peak = 0;
  vi.stubGlobal('createImageBitmap', async () => { peak = Math.max(peak, ++open); return { width: 4000, height: 3000, close: () => { open--; } }; });
  const library = new MediaLibrary(files), favorite = asset('favorite');
  await library.image(favorite);
  for (let i = 0; i < 60; i++) { await library.image(asset(`p${i}`)); expect(library.peekImage(favorite), '一直在用的不被淘汰').toBeTruthy(); await library.image(favorite); await vi.advanceTimersByTimeAsync(5000); }
  await vi.advanceTimersByTimeAsync(60_000);
  // 每张 48MB，上限 384MB
  expect(open).toBeLessThanOrEqual(8);
  expect(peak).toBeLessThanOrEqual(16);
  // 被淘汰的再次使用时重新解码
  expect(library.peekImage(asset('p0'))).toBeUndefined();
  expect(await library.image(asset('p0'))).toMatchObject({ width: 4000 });
});
test('丢失的文件只短暂记住；重新导入后立即可用', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close: () => undefined }));
  const library = new MediaLibrary(files), a = asset('a'), b = asset('b');
  missing.add('a'); missing.add('b');
  expect(await library.image(a)).toBeNull(); expect(library.peekImage(a)).toBeNull();
  missing.clear();
  expect(library.restored('a')).toBe(true); expect(library.restored('other')).toBe(false);
  expect(await library.image(a)).toMatchObject({ width: 10 });
  expect(await library.image(b)).toMatchObject({ width: 10 });
});

/** 记录发给代理线程的消息 */
class FakeWorker { static last: FakeWorker; readonly sent: unknown[] = []; onmessage: unknown = null; onerror: unknown = null; constructor() { FakeWorker.last = this; } postMessage(m: unknown) { this.sent.push(m); } terminate() { /* 无需处理 */ } }
const heavy = { track: { codedWidth: 3840, codedHeight: 2160 }, blob: new Blob() } as unknown as VideoIndex, light = { track: { codedWidth: 1920, codedHeight: 1080 }, blob: new Blob() } as unknown as VideoIndex;
test('代理只在操作间隙生成：取帧、播放、导出期间暂停', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const library = new MediaLibrary(files), builder = new ProxyBuilder(library), paused = () => (FakeWorker.last.sent.filter((m) => typeof m === 'object' && m !== null && 'pause' in m) as { pause: boolean }[]).at(-1)?.pause ?? false;
  const end = library.activity.begin();
  library.onVideo!(asset('small', 'video'), light);
  expect(FakeWorker.last).toBeUndefined();
  library.onVideo!(asset('big', 'video'), heavy);
  // 首帧还没出来，不与它争抢
  expect(paused()).toBe(true);
  await vi.advanceTimersByTimeAsync(5000); expect(paused()).toBe(true);
  end(); await vi.advanceTimersByTimeAsync(500); expect(paused()).toBe(true);
  await vi.advanceTimersByTimeAsync(500); expect(paused()).toBe(false);
  // 播放：每帧都碰一下
  for (let i = 0; i < 100; i++) { library.activity.touch(); expect(paused()).toBe(true); await vi.advanceTimersByTimeAsync(33); }
  await vi.advanceTimersByTimeAsync(1000); expect(paused()).toBe(false);
  // 导出期间一直暂停，重复释放无副作用
  const release = builder.hold(), other = builder.hold();
  await vi.advanceTimersByTimeAsync(10_000); expect(paused()).toBe(true);
  release(); release(); await vi.advanceTimersByTimeAsync(1000); expect(paused()).toBe(true);
  other(); await vi.advanceTimersByTimeAsync(1000); expect(paused()).toBe(false);
});
test('缩略图等后台工作给取帧让路，但不会被长时间播放饿死', async () => {
  const { activity } = new MediaLibrary(files);
  let done = false;
  const end = activity.begin(), quiet = activity.quiet(600).then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(400); expect(done).toBe(false);
  end(); await vi.advanceTimersByTimeAsync(100); expect(done).toBe(true); await quiet;
  done = false; activity.begin(); void activity.quiet(600).then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(700); expect(done).toBe(true);
});
