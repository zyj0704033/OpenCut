import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { call } from '@opencut/core';
import { expect, test, type AppDriver, type Rgb } from '../../support/app.ts';
import { extractFrame } from '../../support/video.ts';
import { exportFile } from './util.ts';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string;
const dir = mkdtempSync(join(tmpdir(), 'opencut-alpha-')), at = (name: string) => join(dir, name);
const W = 320, H = 180, FRAMES = 90;
const RED: Rgb = [220, 40, 40], GREEN: Rgb = [30, 200, 60], WHITE: Rgb = [255, 255, 255], UNDER: Rgb = [40, 60, 200], BLACK: Rgb = [0, 0, 0];

/**
 * 每帧自上而下：整行不透明；半透明 128；透明度 = 40 + 2n；横向 0→255 的渐变；画面里的帧号条码；透明度里的帧号条码。
 * 前三行左红、中绿、右白。画面与透明度各带一份帧号，因此两路解码错开一帧也能看出来。
 */
function pattern(): Buffer {
  const out = Buffer.alloc(W * H * 4 * FRAMES);
  for (let n = 0, i = 0; n < FRAMES; n++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    const bit = ((n >> Math.floor((x * 12) / W)) & 1) * 255, color = y < 120 ? (x < 107 ? RED : x < 214 ? GREEN : WHITE) : y < 150 ? [bit, bit, bit] : GREEN;
    out.set(color, i);
    out[i + 3] = y < 30 ? 255 : y < 60 ? 128 : y < 90 ? 40 + 2 * n : y < 120 ? Math.round((255 * x) / (W - 1)) : y < 150 ? 255 : bit;
  }
  return out;
}
const raw = ['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', '30', '-i', '-'];
const vp9 = ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '6', '-crf', '12', '-b:v', '0', '-g', '30'], vp8 = ['-c:v', 'libvpx', '-auto-alt-ref', '0', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '4M', '-crf', '6', '-g', '30'];
const tags = (range: string) => ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', range];
const FILES = {
  'vp9.webm': [...raw, '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuva420p', ...tags('tv'), ...vp9],
  // 全范围，只有容器写明
  'full.webm': [...raw, '-vf', 'scale=out_color_matrix=bt709:out_range=pc,format=yuva420p', ...tags('pc'), ...vp9],
  // 没有任何颜色标记：ffmpeg 与浏览器都按 BT.601
  'untagged.webm': [...raw, '-vf', 'format=yuva420p', ...vp9],
  // VP8 的两路码流各自决定关键帧，位置并不一致
  'vp8.webm': [...raw, '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuva420p', ...tags('tv'), ...vp8],
};
test.beforeAll(() => {
  const input = pattern();
  for (const [name, args] of Object.entries(FILES)) execFileSync(ffmpeg, ['-v', 'error', '-y', ...args, at(name)], { input });
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=0x${UNDER.map((v) => v.toString(16).padStart(2, '0')).join('')}:s=${W}x${H}:r=30:d=4`, '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', ...tags('tv'), '-c:v', 'libx264', '-crf', '8', at('under.mp4')]);
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function load(app: AppDriver, ...names: string[]): Promise<string[]> {
  const input = await app.page.evaluateHandle(() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; return i; });
  await input.setInputFiles(names.map(at));
  return input.evaluate((i) => window.opencut.importFiles([...i.files!]));
}
/** 下层蓝色视频，上层透明视频 */
async function stack(app: AppDriver, name: string): Promise<{ over: string; asset: string; under: string }> {
  await app.newProject();
  const [under, asset] = await load(app, 'under.mp4', name);
  const [a, b] = await app.run(call('add_clip', { assetId: under! }), call('add_clip', { assetId: asset!, trackId: 'new', atMs: 0 }));
  await app.page.evaluate(([width, height]) => window.opencut.services().media.player.setViewport({ width: width!, height: height! }), [W, H]);
  return { over: b!.clipId as string, under: a!.clipId as string, asset: asset! };
}
const mix = (c: Rgb, a: number, under: Rgb = UNDER): Rgb => c.map((v, i) => v * a + under[i]! * (1 - a)) as Rgb;
const near = (actual: Rgb, expected: Rgb, tolerance: number, note: string) => expect(actual.every((v, i) => Math.abs(v - expected[i]!) <= tolerance), `${note}：实际 ${actual}，应为 ${expected.map(Math.round)}`).toBe(true);
/** 一次读出预览画面上的若干点，保证来自同一帧 */
const points = (page: Page, list: [number, number][]): Promise<Rgb[]> => page.evaluate((l) => l.map(([x, y]) => { const hex = window.opencut.services().media.player.pickColor(x, y)!; return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]; }), list);
const px = (x: number, y: number): [number, number] => [(x + 0.5) / W, (y + 0.5) / H];
const XS = [50, 160, 270], COLORS = [RED, GREEN, WHITE], cells = Array.from({ length: 12 }, (_, k) => ((k + 0.5) * W) / 12);
const PROBES: [number, number][] = [...[15, 45, 75].flatMap((y) => XS.map((x) => px(x, y))), ...[20, 60, 135, 190, 240, 300].map((x) => px(x, 105)), ...cells.map((x) => px(x, 135)), ...cells.map((x) => px(x, 165))];
/** 核对整幅画面：n 为应显示的素材帧 */
function check(got: Rgb[], n: number, note: string, tolerance = 5, under: Rgb = UNDER): void {
  [1, 128 / 255, (40 + 2 * n) / 255].forEach((a, row) => COLORS.forEach((c, i) => near(got[row * 3 + i]!, mix(c, a, under), tolerance, `${note} 第 ${row + 1} 行 第 ${i + 1} 色`)));
  [20, 60, 135, 190, 240, 300].forEach((x, i) => near(got[9 + i]!, mix(COLORS[x < 107 ? 0 : x < 214 ? 1 : 2]!, x / (W - 1), under), tolerance + 1, `${note} 渐变 x=${x}`));
  cells.forEach((_, k) => {
    const on = (n >> k) & 1;
    near(got[15 + k]!, on ? WHITE : BLACK, 24, `${note} 画面帧号第 ${k} 位`);
    near(got[27 + k]!, on ? GREEN : under, 24, `${note} 透明度帧号第 ${k} 位`);
  });
}
/** 画面与透明度各自的帧号 */
const codes = (got: Rgb[]) => ({ color: cells.reduce((v, _, k) => v | (got[15 + k]![0] > 128 ? 1 << k : 0), 0), alpha: cells.reduce((v, _, k) => v | (got[27 + k]![1] > 130 ? 1 << k : 0), 0) });

for (const name of Object.keys(FILES)) {
  test(`${name}：定位、逐帧、倒序、随机取帧，颜色与透明度都准确`, async ({ app, page }) => {
    const { asset } = await stack(app, name);
    expect((await app.draft()).assets[asset]).toMatchObject({ type: 'video', width: W, height: H, fps: 30, hasAlpha: true });
    for (const n of [0, 1, 2, 29, 30, 31, 89, 45, 44, 12, 70]) { await app.seek((n * 1000) / 30); check(await points(page, PROBES), n, `${name} 第 ${n} 帧`); }
    const all = Array.from({ length: FRAMES }, (_, i) => i);
    const format = await page.evaluate(async (id) => { const s = window.opencut.services().media.createFrameSource(), f = await s.getFrame({ asset: window.opencut.draft().assets[id]!, sourceMs: 0, stream: 't' }), r = (f!.source as VideoFrame).format; s.dispose(); return r; }, asset);
    expect(format).toBe('I420A');
    const read = (order: number[]) => page.evaluate(async ({ id, order: list, w, h }) => {
      const s = window.opencut.services().media.createFrameSource(), out: [number, number][] = [];
      for (const n of list) {
        const f = (await s.getFrame({ asset: window.opencut.draft().assets[id]!, sourceMs: (n * 1000) / 30, stream: 't' }))!.source as VideoFrame, data = new Uint8Array(f.allocationSize()), planes = await f.copyTo(data);
        const code = (p: PlaneLayout, y: number) => { let v = 0; for (let k = 0; k < 12; k++) if (data[p.offset + y * p.stride + Math.floor(((k + 0.5) * w) / 12)]! > 128) v |= 1 << k; return v; };
        if (planes.length !== 4 || f.codedHeight !== h) throw new Error('格式不符');
        out.push([code(planes[0]!, 135), code(planes[3]!, 165)]);
      }
      s.dispose();
      return out;
    }, { id: asset, order, w: W, h: H });
    for (const order of [all, [...all].reverse(), [80, 3, 79, 78, 40, 41, 0, 89, 88, 30, 29]]) expect(await read(order)).toEqual(order.map((n) => [n, n]));
  });
}

test('连续播放：画面与透明度始终是同一帧，画面在推进', async ({ app, page }) => {
  await stack(app, 'vp8.webm');
  const seen = await page.evaluate(async (list) => {
    const { player } = window.opencut.services().media, store = window.opencut.stores.playback, canvas = document.querySelector<HTMLCanvasElement>('[data-testid=preview-canvas]')!, out: { color: number; alpha: number; timeMs: number; size: number }[] = [];
    const g = new OffscreenCanvas(160, 90).getContext('2d', { willReadFrequently: true })!;
    // 软件渲染很慢：小画布、慢放，一次取回整幅
    player.setViewport({ width: 160, height: 90 }); store.setState({ rate: 0.25 });
    await player.seek(0); player.play();
    const until = performance.now() + 60_000;
    while (store.getState().timeMs < 2800 && performance.now() < until) {
      await new Promise(requestAnimationFrame);
      if (!store.getState().playing || store.getState().timeMs >= 2950) continue;
      g.drawImage(canvas, 0, 0, 160, 90);
      const { data } = g.getImageData(0, 0, 160, 90), code = (y: number, k: number, level: number) => list.reduce((v, x, bit) => v | (data[(y * 160 + Math.floor(x / 2)) * 4 + k]! > level ? 1 << bit : 0), 0);
      out.push({ color: code(67, 0, 128), alpha: code(82, 1, 130), timeMs: Math.round(store.getState().timeMs), size: canvas.width });
    }
    player.pause(); store.setState({ rate: 1 });
    return out;
  }, cells);
  for (const { color, alpha } of seen) expect(alpha).toBe(color);
  expect(new Set(seen.map((r) => r.color)).size, '播放中出现过的不同画面').toBeGreaterThan(4);
  seen.forEach((r, i) => expect(r.color, JSON.stringify(seen)).toBeGreaterThanOrEqual(seen[i - 1]?.color ?? 0));
});

test('倒放、变速、定格、混合、蒙版、不透明度、调色都保留透明', async ({ app, page }) => {
  const { over, asset } = await stack(app, 'vp9.webm'), look = async (ms: number) => { await app.seek(ms); return points(page, PROBES); };
  await app.run(call('set_reversed', { clipIds: [over], reversed: true }));
  for (const ms of [0, 500, 1000, 1033, 2900]) { const got = await look(ms), { color, alpha } = codes(got); expect(alpha).toBe(color); expect(Math.abs(color - (89 - ms * 0.03))).toBeLessThanOrEqual(1); check(got, color, `倒放 ${ms}`); }
  await app.run(call('set_reversed', { clipIds: [over], reversed: false }), call('set_speed', { clipIds: [over], rate: 2 }));
  check(await look(1000), 60, '两倍速');
  await app.run(call('set_speed', { clipIds: [over], rate: 1 }));
  // 混合模式按 W3C 公式，半透明处同样成立
  await app.run(call('set_properties', { clipIds: [over], properties: { blendMode: 'multiply' } }));
  let got = await look(500);
  COLORS.forEach((c, i) => near(got[3 + i]!, mix(c.map((v, k) => (v * UNDER[k]!) / 255) as Rgb, 128 / 255), 5, `正片叠底 ${i}`));
  await app.run(call('set_properties', { clipIds: [over], properties: { blendMode: 'normal', opacity: 0.5 } }));
  got = await look(500);
  COLORS.forEach((c, i) => { near(got[i]!, mix(c, 0.5), 5, `不透明度 ${i}`); near(got[3 + i]!, mix(c, 64 / 255), 5, `不透明度 × 半透明 ${i}`); });
  await app.run(call('set_properties', { clipIds: [over], properties: { opacity: 1, 'color.saturation': -100 } }));
  got = await look(500);
  // 去色只影响素材自身，露出的下层仍是蓝色
  for (const k of cells.keys()) if (!((15 >> k) & 1)) near(got[27 + k]!, UNDER, 6, `调色后透明处 ${k}`);
  const gray = got[3]!.map((v, i) => (v - UNDER[i]! * (127 / 255)) / (128 / 255)) as Rgb;
  expect(Math.max(...gray) - Math.min(...gray), `去色 ${gray}`).toBeLessThan(12);
  await app.run(call('set_properties', { clipIds: [over], properties: { 'color.saturation': 0 } }), call('set_mask', { clipIds: [over], mask: { resourceId: 'mask_circle' } }));
  got = await look(500);
  near((await points(page, [px(2, 2)]))[0]!, UNDER, 5, '蒙版外'); near(got[4]!, mix(GREEN, 128 / 255), 5, '蒙版内');
  // 盖在上面时，取画面做缩略图也保留透明
  const thumb = await page.evaluate(async ([id, w, h]) => {
    const image = (await window.opencut.services().media.getThumbnail(window.opencut.draft().assets[id as string]!, 0, 180))!, c = new OffscreenCanvas(w as number, h as number), g = c.getContext('2d')!;
    g.drawImage(image, 0, 0, w as number, h as number);
    return [[50, 15], [50, 45], [50, 165]].map(([x, y]) => [...g.getImageData(x!, y!, 1, 1).data]);
  }, [asset, W, H]);
  near(thumb[0]!.slice(0, 3) as Rgb, RED, 6, '缩略图'); expect(thumb.map((p) => p[3]!)).toEqual([255, expect.closeTo(128, -0.7), expect.closeTo(0, -0.7)]);
});

test('定格与解码器被收回后仍透明', async ({ app, page }) => {
  await page.addInitScript(() => {
    const live = new Set<{ decoder: VideoDecoder; error: (e: DOMException) => void }>(), Native = VideoDecoder;
    (window as unknown as { reclaim(odd: number): void }).reclaim = (odd) => { let i = 0; for (const d of live) if (i++ % 2 === odd) { if (d.decoder.state !== 'closed') d.decoder.close(); d.error(new DOMException('Codec reclaimed due to inactivity.', 'QuotaExceededError')); live.delete(d); } };
    window.VideoDecoder = class extends Native { constructor(init: VideoDecoderInit) { super(init); live.add({ decoder: this, error: init.error }); } };
  });
  const { over } = await stack(app, 'vp9.webm');
  // 只收回其中一路：两路须一起从关键帧重来
  for (const [odd, ms] of [[0, 1500], [1, 700], [0, 2400], [1, 2433]] as const) { await page.evaluate((o) => (window as unknown as { reclaim(odd: number): void }).reclaim(o), odd); await app.seek(ms); check(await points(page, PROBES), Math.round(ms * 0.03), `收回后 ${ms}`); }
  await app.run(call('freeze_frame', { clipId: over, atMs: 1000, durationMs: 800 }));
  for (const ms of [1000, 1400, 1766]) { await app.seek(ms); check(await points(page, PROBES), 30, `定格 ${ms}`); }
  await app.seek(2000); check(await points(page, PROBES), 36, '定格之后');
});

test('显卡解出、读不到平面格式的画面同样合成正确', async ({ app, page }) => {
  await page.addInitScript(() => { const real = Object.getOwnPropertyDescriptor(VideoFrame.prototype, 'format')!.get!; Object.defineProperty(VideoFrame.prototype, 'format', { get(this: VideoFrame) { const f = real.call(this) as string | null; return f === 'I420' ? null : f; } }); });
  const { asset } = await stack(app, 'vp9.webm');
  expect(await page.evaluate(async (id) => { const s = window.opencut.services().media.createFrameSource(), f = await s.getFrame({ asset: window.opencut.draft().assets[id]!, sourceMs: 0, stream: 't' }), r = (f!.source as VideoFrame).format; s.dispose(); return r; }, asset)).toBe('RGBA');
  for (const n of [0, 37, 12]) { await app.seek((n * 1000) / 30); check(await points(page, PROBES), n, `第 ${n} 帧`); }
});

test('导出成片：逐帧核对混合后的颜色', async ({ app }, info) => {
  await stack(app, 'vp9.webm');
  const { path } = await exportFile(app, info, { width: W, height: H, videoBitrate: 12_000_000 });
  for (const n of [0, 1, 29, 30, 31, 47, 89]) { const f = await extractFrame(path, n); check(PROBES.map(([x, y]) => f.at(x, y)), n, `成片第 ${n} 帧`, 9); }
  // 没有下层时透明处为画布底色
  const [clip] = (await app.draft()).tracks.find((t) => t.main)!.clips;
  await app.run(call('delete_clips', { clipIds: [clip!.id] }));
  await app.seek(500); check(await points(app.page, PROBES), 15, '黑底', 5, BLACK);
});
