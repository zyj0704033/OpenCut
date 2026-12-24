import { readFileSync } from 'node:fs';
import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import { extractAudio, probeFile } from '../../support/video.ts';
import { exportFile, flashes, onsets, readFrames } from './util.ts';

const FRAME = 1000 / 30;

test('裁剪、变速、倒放后导出：逐帧正确，时长精确，声画误差小于一帧', async ({ app }, info) => {
  test.setTimeout(400_000);
  await app.newProject();
  const [asset] = await app.importFixtures('counter.mov');
  // 时间线：0.5–2.5 秒原速｜0.5–2.5 秒 2 倍速｜1.5–2.5 秒 0.5 倍速｜2–3 秒倒放
  const clips: string[] = [];
  for (const sourceStartMs of [500, 500, 1500, 2000]) {
    const [r] = await app.run(call('add_clip', { assetId: asset!, sourceStartMs, durationMs: sourceStartMs === 500 ? 2000 : 1000 }));
    clips.push(r!.clipId as string);
  }
  await app.run(call('set_speed', { clipIds: [clips[1]!], rate: 2 }), call('set_speed', { clipIds: [clips[2]!], rate: 0.5 }), call('set_reversed', { clipIds: [clips[3]!], reversed: true }));
  const spans = (await app.draft()).tracks.find((t) => t.main)!.clips.map((c) => [c.startMs, c.durationMs]);
  expect(spans).toEqual([[0, 2000], [2000, 1000], [3000, 2000], [5000, 1000]]);

  const { path, result, progress } = await exportFile(app, info), file = await probeFile(path);
  expect(result).toMatchObject({ durationMs: 6000, videoCodec: 'h264', fileName: '成片.mp4' });
  expect(file.video).toMatchObject({ codec_name: 'h264', nb_read_frames: '180', r_frame_rate: '30/1' });
  expect(Number(file.video!.duration)).toBe(6);
  expect(Number(file.audio!.duration)).toBeCloseTo(6, 3);
  expect(progress.at(-1)).toMatchObject({ phase: 'finalize', ratio: 1 });
  for (let i = 1; i < progress.length; i++) if (progress[i]!.phase === progress[i - 1]!.phase) expect(progress[i]!.ratio).toBeGreaterThanOrEqual(progress[i - 1]!.ratio);

  const frames = await readFrames(path), codes = frames.map((f) => f.code);
  expect(codes.slice(0, 60)).toEqual(Array.from({ length: 60 }, (_, i) => 15 + i));
  expect(codes.slice(60, 90)).toEqual(Array.from({ length: 30 }, (_, i) => 15 + i * 2));
  expect(codes.slice(90, 150)).toEqual(Array.from({ length: 60 }, (_, i) => 45 + Math.floor(i / 2)));
  // 倒放从出点前最后一帧开始
  const back = codes.slice(150);
  expect(back[0]).toBe(89);
  for (let i = 1; i < 30; i++) expect(back[i - 1]! - back[i]!).toBeGreaterThanOrEqual(0);
  expect(back[29]).toBeLessThanOrEqual(61);

  // 正放部分每次闪白都有对应的提示音
  const seen = flashes(frames, 30).filter((t) => t < 5000), heard = onsets(await extractAudio(path));
  expect(seen).toHaveLength(5);
  for (const t of seen) expect(Math.min(...heard.map((h) => Math.abs(h - t))), `闪白 ${t}ms，提示音 ${heard.map(Math.round)}`).toBeLessThan(FRAME);
});

test('转场、曲线变速与定格：声画仍对齐', async ({ app }, info) => {
  test.setTimeout(400_000);
  await app.newProject();
  const [asset] = await app.importFixtures('counter.mov');
  const [a] = await app.run(call('add_clip', { assetId: asset!, sourceStartMs: 0, durationMs: 1500 }));
  await app.run(call('add_clip', { assetId: asset!, sourceStartMs: 1500, durationMs: 2000 }));
  const main = (await app.draft()).tracks.find((t) => t.main)!.clips;
  await app.run(
    call('add_transition', { clipIds: [a!.clipId as string], resourceId: 'transition_dissolve', durationMs: 400 }),
    call('set_speed', { clipIds: [main[1]!.id], points: [{ x: 0, rate: 0.6 }, { x: 0.5, rate: 2 }, { x: 1, rate: 0.6 }] }),
  );
  // 末尾定格 0.5 秒
  const end = (await app.draft()).tracks.find((t) => t.main)!.clips.at(-1)!;
  await app.run(call('freeze_frame', { clipId: end.id, atMs: end.startMs + end.durationMs - 100, durationMs: 500 }));
  const total = (await app.draft()).tracks.find((t) => t.main)!.clips.reduce((m, c) => Math.max(m, c.startMs + c.durationMs), 0);
  const { path } = await exportFile(app, info), file = await probeFile(path), frames = await readFrames(path);
  expect(Number(file.video!.nb_read_frames)).toBe(Math.round((total * 30) / 1000));
  const still = frames.slice(-15).map((f) => f.code);
  expect(Math.max(...still) - Math.min(...still), '定格期间画面不变，之后还有约 3 帧余下内容').toBeLessThanOrEqual(3);
  const seen = flashes(frames, 30), heard = onsets(await extractAudio(path));
  expect(seen.length).toBeGreaterThanOrEqual(3);
  for (const t of seen) expect(Math.min(...heard.map((h) => Math.abs(h - t))), `闪白 ${seen.map(Math.round)}，提示音 ${heard.map(Math.round)}`).toBeLessThan(FRAME);
});

test('WebM、GIF、WAV、MP3 导出与区间导出', async ({ app }, info) => {
  test.setTimeout(400_000);
  await app.newProject();
  const [asset] = await app.importFixtures('counter.mov');
  await app.run(call('add_clip', { assetId: asset! }));
  const range = { startMs: 1000, endMs: 2000 };

  const webm = await exportFile(app, info, { format: 'webm', videoCodec: 'vp9', range }), w = await probeFile(webm.path);
  expect(w.video).toMatchObject({ codec_name: 'vp9', nb_read_frames: '30', r_frame_rate: '30/1' });
  expect(w.audio).toMatchObject({ codec_name: 'opus' });
  expect(Math.abs(w.durationMs - 1000)).toBeLessThan(3);
  expect((await readFrames(webm.path)).map((f) => f.code)).toEqual(Array.from({ length: 30 }, (_, i) => 30 + i));
  expect(onsets(await extractAudio(webm.path))[0]).toBeLessThan(8);

  const gif = await exportFile(app, info, { format: 'gif', fps: 10, range }), g = await probeFile(gif.path);
  expect(g.video).toMatchObject({ codec_name: 'gif', width: 320, height: 180, nb_read_frames: '10' });
  // 逐帧延时之和（百分之一秒）
  const raw = readFileSync(gif.path);
  let delay = 0;
  for (let i = 0; (i = raw.indexOf(Buffer.from([0x21, 0xf9, 4]), i)) >= 0; i += 8) delay += raw.readUInt16LE(i + 4);
  expect(delay).toBe(100);
  expect((await readFrames(gif.path)).map((f) => f.code)).toEqual(Array.from({ length: 10 }, (_, i) => 30 + i * 3));

  const wav = await exportFile(app, info, { format: 'wav', range: { startMs: 500, endMs: 2500 } }), a = await probeFile(wav.path);
  expect(a.audio).toMatchObject({ codec_name: 'pcm_s16le', sample_rate: '48000', channels: 2 });
  expect(a.durationMs).toBe(2000);
  const heard = onsets(await extractAudio(wav.path));
  expect(heard).toHaveLength(2);
  expect(Math.abs(heard[0]! - 500)).toBeLessThan(2);

  const mp3 = await exportFile(app, info, { format: 'mp3', range: { startMs: 500, endMs: 2500 } }), sound = await extractAudio(mp3.path);
  expect((await probeFile(mp3.path)).audio).toMatchObject({ codec_name: 'mp3', sample_rate: '48000', channels: 2 });
  expect(sound.length).toBe(96000);
  expect(Math.abs(onsets(sound)[0]! - 500)).toBeLessThan(3);
});

test('不同帧率导出、取消导出、空时间线', async ({ app, page }, info) => {
  test.setTimeout(400_000);
  await app.newProject();
  const none = await page.evaluate(() => window.opencut.services().media.exporter.run(window.opencut.draft(), { name: 'x', format: 'mp4', width: 320, height: 180, fps: 30, videoCodec: 'h264', videoBitrate: 1e6, audioBitrate: 128000 }).then(() => '', (e: Error) => `${e.name}:${e.message}`));
  expect(none).toBe('MediaError:没有可导出的内容');
  const [asset] = await app.importFixtures('counter.mov');
  await app.run(call('add_clip', { assetId: asset! }));
  for (const fps of [24, 60]) {
    const { path } = await exportFile(app, info, { name: `fps${fps}`, fps, range: { startMs: 0, endMs: 1000 } }), f = await probeFile(path);
    expect(f.video).toMatchObject({ nb_read_frames: String(fps), r_frame_rate: `${fps}/1` });
    expect(Number(f.video!.duration)).toBe(1);
    expect((await readFrames(path)).map((x) => x.code)).toEqual(Array.from({ length: fps }, (_, i) => Math.floor((i * 30) / fps + 0.02)));
  }
  const cancelled = await page.evaluate(async () => {
    const control = new AbortController(), files = async () => { let n = 0; const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('exports', { create: true }); for await (const _ of dir.keys()) n++; return n; };
    const before = await files();
    const name = await window.opencut.services().media.exporter.run(window.opencut.draft(), { name: 'x', format: 'mp4', width: 320, height: 180, fps: 30, videoCodec: 'h264', videoBitrate: 1e6, audioBitrate: 128000 }, { signal: control.signal, onProgress: (p) => { if (p.phase === 'video' && p.ratio > 0.05) control.abort(); } }).then(() => 'done', (e: Error) => e.name);
    return { name, left: (await files()) - before };
  });
  expect(cancelled.name).toBe('AbortError');
  expect(cancelled.left).toBeLessThanOrEqual(0);
});

test('片段很多时每一段都有画面：导出与逐段定位都正确，同屏二十层也不缺', async ({ app, page }, info) => {
  test.setTimeout(400_000);
  await app.newProject();
  const [asset] = await app.importFixtures('counter.mov');
  // 20 段，每段 4 帧，取自素材不同位置
  const starts = Array.from({ length: 20 }, (_, i) => ((i * 7) % 40) * 100), length = 4 * FRAME;
  await app.run(...starts.map((sourceStartMs) => call('add_clip', { assetId: asset!, trackId: 'main', sourceStartMs, durationMs: Math.round(length) })));
  const clips = (await app.draft()).tracks.find((t) => t.main)!.clips;
  expect(clips).toHaveLength(20);
  // 播放器依次停在每一段：画面下方的帧号条与素材时刻一致
  const read = () => page.evaluate(() => {
    const source = document.querySelector<HTMLCanvasElement>('[data-testid=preview-canvas]')!, c = new OffscreenCanvas(12, 1), g = c.getContext('2d')!;
    g.drawImage(source, 0, source.height * 0.935, source.width, source.height * 0.03, 0, 0, 12, 1);
    return [...g.getImageData(0, 0, 12, 1).data].filter((_, i) => i % 4 === 1).reduce((n, v, k) => (v > 128 ? n | (1 << k) : n), 0);
  });
  for (const [i, c] of clips.entries()) {
    await page.evaluate((t) => window.opencut.services().media.player.seek(t), c.startMs + 2);
    expect(Math.abs((await read()) - Math.round(starts[i]! / FRAME)), `定位到第 ${i + 1} 段`).toBeLessThanOrEqual(1);
  }
  const { path } = await exportFile(app, info), codes = (await readFrames(path)).map((f) => f.code);
  for (const [i, c] of clips.entries()) expect(Math.abs(codes[Math.round(c.startMs / FRAME)]! - Math.round(starts[i]! / FRAME)), `导出的第 ${i + 1} 段`).toBeLessThanOrEqual(1);

  // 同屏 20 层：4×5 排开，每格都要有画面
  await app.newProject();
  const [again] = await app.importFixtures('counter.mov');
  await app.run(...starts.map((sourceStartMs) => call('add_clip', { assetId: again!, trackId: 'new', atMs: 0, sourceStartMs, durationMs: 1000 })));
  const layers = (await app.draft()).tracks.flatMap((t) => t.clips);
  await app.run(...layers.map((c, i) => call('set_properties', { clipIds: [c.id], properties: { 'transform.scale': 0.2, 'transform.x': ((i % 5) - 2) * 0.2, 'transform.y': (Math.floor(i / 5) - 1.5) * 0.25 } })));
  const lit = await page.evaluate(async () => {
    const image = await createImageBitmap(await window.opencut.capture(40, 360)), c = new OffscreenCanvas(image.width, image.height), g = c.getContext('2d')!;
    g.drawImage(image, 0, 0);
    return Array.from({ length: 20 }, (_, i) => { const x = image.width * (0.5 + ((i % 5) - 2) * 0.2), y = image.height * (0.5 + (Math.floor(i / 5) - 1.5) * 0.25), { data } = g.getImageData(x - 40, y - 20, 80, 40); let sum = 0; for (let k = 0; k < data.length; k += 4) sum += data[k]! + data[k + 1]! + data[k + 2]!; return sum / data.length; });
  });
  expect(lit.filter((v) => v < 30)).toEqual([]);
});
