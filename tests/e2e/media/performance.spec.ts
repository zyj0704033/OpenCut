import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import type { Page } from '@playwright/test';
import { call, catalog } from '@opencut/core';
import { expect, fixture, test } from '../../support/app.ts';
import { mixdown } from './util.ts';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string;
/** 放大成 4K：条码仍可读 */
function uhd(path: string, seconds: number, gop: number): string {
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', fixture('long-gop.mp4'), '-t', String(seconds), '-vf', 'scale=3840:2160:flags=neighbor', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '32', '-g', String(gop), '-keyint_min', String(gop), '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'copy', path]);
  return path;
}
async function importPath(page: Page, path: string): Promise<string> {
  const h = await page.evaluateHandle(() => { const i = document.createElement('input'); i.type = 'file'; return i; });
  await h.setInputFiles(path);
  return (await h.evaluate((i) => window.opencut.importFiles([...i.files!])))[0]!;
}
/** 主线程连续占用超过 50 毫秒的任务 */
const watchLongTasks = (page: Page) => page.addInitScript(() => {
  const list: { at: number; ms: number }[] = [];
  (window as unknown as { longTasks: typeof list }).longTasks = list;
  new PerformanceObserver((l) => { for (const e of l.getEntries()) list.push({ at: e.startTime, ms: e.duration }); }).observe({ type: 'longtask' });
});
/** 等打开草稿、生成缩略图等工作告一段落 */
const settle = (page: Page) => page.evaluate(async () => {
  const { longTasks } = window as unknown as { longTasks: unknown[] };
  for (let quiet = 0, n = -1; quiet < 3;) { await new Promise((r) => setTimeout(r, 1000)); quiet = longTasks.length === n ? quiet + 1 : 0; n = longTasks.length; }
});
const tasksSince = (page: Page, from: number) => page.evaluate((t) => { const l = (window as unknown as { longTasks: { at: number; ms: number }[] }).longTasks.filter((x) => x.at >= t), span = performance.now() - t; return { span, worst: Math.max(0, ...l.map((x) => x.ms)), share: l.reduce((n, x) => n + x.ms, 0) / span }; }, from);
const now = (page: Page) => page.evaluate(() => performance.now());

test('导出时界面保持流畅：渲染与编码都不在界面线程', async ({ app, page }) => {
  test.setTimeout(300_000);
  await watchLongTasks(page);
  await app.newProject();
  const [asset] = await app.importFixtures('long-gop.mp4');
  await app.run(call('add_clip', { assetId: asset!, durationMs: 2000 }), call('add_text', { content: '标题文字', durationMs: 2000 }), call('set_filter', { clipIds: ['$0.clipId'], resourceId: catalog.list('filter')[0]!.id }));
  await app.seek(500);
  // 封面截图用的渲染器闲置 20 秒后释放，会短暂占用界面线程；等它过去再量，结果只反映导出本身
  await settle(page); await page.waitForTimeout(21_000); await settle(page);
  const from = await now(page);
  const ticks = await page.evaluate(async () => {
    let n = 0, on = true;
    const tick = () => { n++; if (on) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const seen: string[] = [];
    const r = await window.opencut.services().media.exporter.run(window.opencut.draft(), { name: 'x', format: 'mp4', width: 640, height: 360, fps: 30, videoCodec: 'h264', videoBitrate: 2e6, audioBitrate: 128_000 }, { onProgress: (p) => { if (seen.at(-1) !== p.phase) seen.push(p.phase); } });
    on = false;
    return { n, size: r.blob.size, seen };
  });
  const { span, worst, share } = await tasksSince(page, from);
  console.log(`导出 ${Math.round(span)}ms，界面最长占用 ${Math.round(worst)}ms，占比 ${(share * 100).toFixed(1)}%，动画帧 ${ticks.n}`);
  expect(ticks.size).toBeGreaterThan(20_000);
  expect(ticks.seen).toEqual(['prepare', 'video', 'finalize']);
  expect(worst).toBeLessThan(250);
  expect(share).toBeLessThan(0.05);
});

test('4K 素材：代理在操作间隙生成且不卡界面，定位时先出近似画面再到准确帧', async ({ app, page }, info) => {
  test.setTimeout(400_000);
  await watchLongTasks(page);
  await page.addInitScript(() => {
    const log: boolean[] = [], proxies = new WeakSet<Worker>(), post = Worker.prototype.postMessage as (this: Worker, ...a: unknown[]) => void;
    (window as unknown as { proxyPaused: boolean[] }).proxyPaused = log;
    (Worker.prototype as { postMessage: unknown }).postMessage = function (this: Worker, ...a: unknown[]) { if (proxies.has(this) && typeof a[0] === 'object' && a[0] && 'pause' in a[0]) log.push(a[0].pause as boolean); post.apply(this, a); };
    window.Worker = new Proxy(Worker, { construct(Native, args: [string, WorkerOptions?]) { const w = new Native(...args); if (args[1]?.name === 'opencut-proxy') proxies.add(w); return w; } });
  });
  await app.newProject();
  const long = await importPath(page, uhd(info.outputPath('uhd.mp4'), 5, 150));
  await app.run(call('add_clip', { assetId: long }));
  await page.evaluate(() => window.opencut.services().media.player.setViewport({ width: 320, height: 180 }));
  // 目标离关键帧最远：等待期间画面已在变化，最后停在准确的帧
  const { progress, paused } = await page.evaluate(async () => {
    const { player } = window.opencut.services().media, canvas = document.querySelector<HTMLCanvasElement>('[data-testid=preview-canvas]')!, o = new OffscreenCanvas(12, 1), g = o.getContext('2d', { willReadFrequently: true })!;
    const read = () => { g.drawImage(canvas, 0, canvas.height * 0.935, canvas.width, canvas.height * 0.03, 0, 0, 12, 1); return [...g.getImageData(0, 0, 12, 1).data].filter((_, i) => i % 4 === 1).reduce((n, v, k) => (v > 128 ? n | (1 << k) : n), 0); };
    await player.seek(0);
    const seen = [read()];
    let done = false;
    const seeking = player.seek(4900).then(() => { done = true; });
    while (!done) { await new Promise((r) => setTimeout(r, 20)); const f = read(); if (f !== seen.at(-1)) seen.push(f); }
    // 取帧期间代理线程应处于暂停
    const paused = (window as unknown as { proxyPaused: boolean[] }).proxyPaused.at(-1);
    await seeking;
    return { progress: [...seen, read()], paused };
  });
  console.log('定位途中显示的帧', progress.join(' '));
  expect(paused).toBe(true);
  expect(progress[0]).toBe(0); expect(progress.at(-1)).toBe(147);
  for (let i = 1; i < progress.length; i++) expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1]!);
  await settle(page);
  const from = await now(page);
  await expect.poll(() => page.evaluate(async (id) => { const a = window.opencut.draft().assets[id]!; if (a.source.kind !== 'file') return false; const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('media-cache', { create: true }); return dir.getFileHandle(`proxy-${a.source.key}`).then((h) => h.getFile()).then((f) => f.size > 0, () => false); }, long), { timeout: 200_000, intervals: [1000] }).toBe(true);
  const { span, worst, share } = await tasksSince(page, from);
  console.log(`生成代理 ${Math.round(span)}ms，界面最长占用 ${Math.round(worst)}ms，占比 ${(share * 100).toFixed(1)}%`);
  expect(share).toBeLessThan(0.1);
  // 换用代理后内容不变
  await page.waitForTimeout(500);
  await app.seek(2000); expect(await app.frameNumber()).toBe(60);
});

test('机器变慢时播放先降低清晰度，停下立即恢复', async ({ app, page }) => {
  // 用按像素计时的空转模拟吃力的显卡
  await page.addInitScript(() => {
    const state = { perMegapixel: 0 };
    (window as unknown as { slowness: typeof state }).slowness = state;
    const draw = WebGL2RenderingContext.prototype.drawArrays;
    WebGL2RenderingContext.prototype.drawArrays = function (...args) { draw.apply(this, args); const v = this.getParameter(this.VIEWPORT) as Int32Array; if (state.perMegapixel) for (const until = performance.now() + (v[2]! * v[3]! * state.perMegapixel) / 1e6; performance.now() < until;); };
  });
  await app.newProject();
  const [asset] = await app.importFixtures('long-gop.mp4');
  await app.run(call('add_clip', { assetId: asset! }));
  await app.seek(500);
  const run = await page.evaluate(async () => {
    const { player } = window.opencut.services().media, store = window.opencut.stores.playback, canvas = document.querySelector<HTMLCanvasElement>('[data-testid=preview-canvas]')!;
    const full = [canvas.width, canvas.height], scales: number[] = [], off = store.subscribe((s, p) => { if (s.previewScale !== p.previewScale) scales.push(s.previewScale); });
    (window as unknown as { slowness: { perMegapixel: number } }).slowness.perMegapixel = 1200;
    player.play();
    const t0 = performance.now();
    while (store.getState().previewScale > 0.5 && performance.now() - t0 < 30_000) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 1000));
    const during = [canvas.width, canvas.height], playing = store.getState().playing;
    player.pause();
    (window as unknown as { slowness: { perMegapixel: number } }).slowness.perMegapixel = 0;
    const { timeMs } = store.getState();
    await player.seek(timeMs);
    off();
    return { full, during, after: [canvas.width, canvas.height], scales, playing, timeMs, scale: store.getState().previewScale };
  });
  console.log(JSON.stringify(run));
  expect(run.playing).toBe(true);
  expect(run.during[0]!).toBeLessThanOrEqual(run.full[0]! * 0.51);
  expect(run.during[0]! / run.during[1]!).toBeCloseTo(run.full[0]! / run.full[1]!, 1);
  expect(run.after).toEqual(run.full); expect(run.scale).toBe(1);
  expect(await app.frameNumber()).toBe(Math.floor((run.timeMs + 0.5) * 0.03));
});

test('片段很多时解码器数量有上限，停下后只留眼前的', async ({ app, page }) => {
  await page.addInitScript(() => {
    const live = new Set<VideoDecoder>(), Native = VideoDecoder;
    (window as unknown as { decoders(): number }).decoders = () => [...live].filter((d) => d.state !== 'closed').length;
    window.VideoDecoder = class extends Native { constructor(init: VideoDecoderInit) { super(init); live.add(this); } };
  });
  await app.newProject();
  const [asset] = await app.importFixtures('counter.mov');
  await app.run(...Array.from({ length: 40 }, (_, i) => call('add_clip', { assetId: asset!, trackId: 'main', sourceStartMs: (i % 30) * 100, durationMs: 500 })));
  await page.evaluate(() => window.opencut.services().media.player.setViewport({ width: 160, height: 90 }));
  const count = () => page.evaluate(() => (window as unknown as { decoders(): number }).decoders());
  let most = 0;
  for (let i = 0; i < 40; i += 1) { await app.seek(i * 500 + 100); most = Math.max(most, await count()); }
  // 播放器最多 12 路，另有缩略图一路
  expect(most).toBeLessThanOrEqual(13);
  await expect.poll(count, { timeout: 20_000 }).toBeLessThanOrEqual(6);
  expect(await app.frameNumber()).toBe(30);
});

test('播放听到的与离线混音一致：转场交叉淡化与余音', async ({ app, page }) => {
  // 在输出口旁路录音
  await page.addInitScript(() => {
    const parts: Float32Array[] = [], state = { parts, ready: false };
    (window as unknown as { tape: typeof state }).tape = state;
    const code = 'registerProcessor("tape", class extends AudioWorkletProcessor { process([x]) { this.port.postMessage(x[0] ? x[0].slice() : new Float32Array(128)); return true; } })';
    const connect = AudioNode.prototype.connect as (this: AudioNode, ...a: unknown[]) => AudioNode;
    (AudioNode.prototype as unknown as { connect: unknown }).connect = function (this: AudioNode, ...a: unknown[]) {
      const { context } = this;
      if (a[0] === context.destination && context instanceof AudioContext) void context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))).then(() => { const n = new AudioWorkletNode(context, 'tape'); n.port.onmessage = (e) => parts.push(e.data as Float32Array); connect.call(this, n); connect.call(n, context.destination); state.ready = true; });
      return connect.apply(this, a);
    };
  });
  await app.newProject();
  const [asset] = await app.importFixtures('long-gop.mp4', 'tone.m4a'), tone = Object.values((await app.draft()).assets).find((a) => a.name === 'tone.m4a')!.id;
  const [a] = await app.run(call('add_clip', { assetId: asset!, sourceStartMs: 1000, durationMs: 2050 }));
  await app.run(call('add_clip', { assetId: asset!, sourceStartMs: 9500, durationMs: 2500 }));
  await app.run(call('add_transition', { clipIds: [a!.clipId as string], resourceId: 'transition_dissolve', durationMs: 1000 }));
  const [t] = await app.run(call('add_clip', { assetId: tone, atMs: 300, durationMs: 700 }));
  await app.run(call('set_voice_effect', { clipIds: [t!.clipId as string], resourceId: 'voice_echo' }), call('set_properties', { clipIds: [t!.clipId as string], properties: { 'audio.volume': 0.3 } }));
  await page.evaluate(() => window.opencut.services().media.player.setViewport({ width: 96, height: 54 }));
  const heard = await page.evaluate(async () => {
    const { player } = window.opencut.services().media, store = window.opencut.stores.playback, { tape } = window as unknown as { tape: { parts: Float32Array[]; ready: boolean } };
    // 先播一下让录音就位
    player.play(); while (!tape.ready) await new Promise((r) => setTimeout(r, 20)); player.pause();
    await player.seek(0); await new Promise((r) => setTimeout(r, 300)); tape.parts.length = 0;
    player.play();
    const t0 = performance.now();
    while (store.getState().timeMs < 3600 && performance.now() - t0 < 60_000) await new Promise((r) => setTimeout(r, 50));
    player.pause();
    const out = new Float32Array(tape.parts.length * 128); tape.parts.forEach((p, i) => out.set(p, i * 128));
    return Array.from(out);
  });
  const [mix] = await mixdown(page, { toMs: 3600 });
  // 录音与混音只差一个起点：以最先出现的声音对齐，再微调
  const first = (x: ArrayLike<number>) => { let i = 0; while (i < x.length && Math.abs(x[i]!) < 0.05) i++; return i; };
  const rough = first(heard) - first(mix);
  let best = { shift: 0, error: Infinity };
  for (let shift = rough - 300; shift <= rough + 300; shift++) { let e = 0; for (let i = 2000; i < 7000; i += 3) e += ((heard[i + shift] ?? 0) - mix[i]!) ** 2; if (e < best.error) best = { shift, error: e }; }
  // 每 100 毫秒比较一次。测试机极忙时个别声音块会迟到而缺一小段，其余必须逐采样一致
  let same = 0, windows = 0;
  for (let ms = 100; ms < 3400; ms += 100) { let error = 0, signal = 0; for (let i = ms * 48; i < (ms + 100) * 48; i++) { error += ((heard[i + best.shift] ?? 0) - mix[i]!) ** 2; signal += mix[i]! ** 2; } windows++; if (error <= signal * 1e-6 + 1e-9) same++; }
  console.log(`播放与离线混音一致的区段 ${same}/${windows}`);
  expect(same / windows).toBeGreaterThan(0.7);
  // 余音确实在片段结束后仍可闻
  let tail = 0;
  for (let i = 1010 * 48; i < 1040 * 48; i++) tail = Math.max(tail, Math.abs(mix[i]!));
  expect(tail).toBeGreaterThan(0.01);
});
