import { readFileSync, writeFileSync } from 'node:fs';
import { expect, fixture, manifest, test } from '../../support/app.ts';
import { decodeCodes } from './util.ts';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

test('各种格式导入后信息准确，逐帧、倒序、随机取帧都命中正确的帧', async ({ app, page }) => {
  test.setTimeout(240_000);
  await app.newProject();
  const names = ['counter.mp4', 'counter.mov', 'counter.mkv', 'vp9.webm', 'vfr.mp4', 'rotated.mp4', 'sixty.mp4', 'portrait.mp4'], ids = await app.importFixtures(...names), truth = manifest(), { assets } = await app.draft();
  names.forEach((name, i) => {
    const a = assets[ids[i]!]!, m = truth[name]!;
    expect(a, name).toMatchObject({ type: 'video', width: m.width, height: m.height, fps: m.fps, hasAudio: m.audioCodec !== null });
    expect(Math.abs(a.durationMs - m.durationMs), `${name} 时长`).toBeLessThan(25);
  });
  const id = (name: string) => ids[names.indexOf(name)]!;
  const cases: [string, number, number[]][] = [
    ['counter.mp4', 30, range(180)], ['counter.mp4', 30, range(180).reverse()], ['counter.mp4', 30, [5, 170, 3, 100, 99, 98, 97, 150, 151, 60, 61, 59, 179, 0, 30, 29, 31]],
    ['counter.mov', 30, range(120)], ['counter.mkv', 30, range(120).reverse()], ['vp9.webm', 30, range(120)], ['rotated.mp4', 30, range(60)], ['sixty.mp4', 60, range(180)], ['portrait.mp4', 25, range(100)],
  ];
  for (const [name, fps, frames] of cases) expect(await decodeCodes(page, id(name), frames.map((f) => (f * 1000) / fps)), name).toEqual(frames);
  // 可变帧率：没有新帧时保持上一帧
  expect(await decodeCodes(page, id('vfr.mp4'), range(118).map((f) => (f * 1000) / 30))).toEqual(range(118).map((f) => (f < 60 ? f : 60 + Math.floor((f - 60) / 3) * 3)));
});

test('图片、动图、声音与损坏文件', async ({ app, page }) => {
  test.setTimeout(240_000);
  await app.newProject();
  const names = ['photo.jpg', 'photo.webp', 'alpha.png', 'anim.gif', 'music.mp3', 'tone.m4a', 'beat-120bpm.wav', 'warm.cube'], ids = await app.importFixtures(...names), { assets } = await app.draft(), a = (n: string) => assets[ids[names.indexOf(n)]!]!;
  expect(a('photo.jpg')).toMatchObject({ type: 'image', width: 1600, height: 1067, durationMs: 0 });
  expect(a('photo.webp')).toMatchObject({ type: 'image', width: 900, height: 1200 });
  expect(a('anim.gif')).toMatchObject({ type: 'image', durationMs: 1000, fps: 10, width: 200 });
  expect(a('music.mp3')).toMatchObject({ type: 'audio', durationMs: 20000, hasAudio: true });
  expect(a('tone.m4a')).toMatchObject({ type: 'audio', durationMs: 5000 });
  expect(a('beat-120bpm.wav')).toMatchObject({ type: 'audio', durationMs: 16000 });
  expect(a('warm.cube')).toMatchObject({ type: 'lut' });
  // 动图随时间换帧
  const keys = await page.evaluate(async (id) => { const s = window.opencut.services().media.createFrameSource(), asset = window.opencut.draft().assets[id]!, out: string[] = []; for (const sourceMs of [0, 50, 100, 950]) out.push((await s.getFrame({ asset, sourceMs, stream: 'x' }))!.key.split('#')[1]!); s.dispose(); return out; }, ids[names.indexOf('anim.gif')]!);
  expect(keys).toEqual(['0', '0', '1', '9']);

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('region', { name: '资源面板' }).getByRole('button', { name: '导入', exact: true }).click();
  await (await chooser).setFiles([fixture('broken.mp4')]);
  await expect(page.getByText(/视频已损坏或格式不受支持/)).toBeVisible();
  expect(Object.keys((await app.draft()).assets)).toHaveLength(names.length);
});

test('缩略图与波形；刷新后素材、画面、波形仍在；文件丢失时不崩溃', async ({ app, page }) => {
  test.setTimeout(180_000);
  await app.newProject();
  const [video, music, still] = await app.importFixtures('counter.mov', 'speech-gaps.wav', 'photo.jpg');
  await app.run({ name: 'add_clip', params: { assetId: video } });
  const analyze = () => page.evaluate(async ([v, m, s]) => {
    const { services, draft } = window.opencut, { media } = services(), { assets } = draft();
    const size = async (id: string, ms: number, h: number) => { const i = await media.getThumbnail(assets[id]!, ms, h); return i && [i.width, i.height]; };
    const wave = (await media.getWaveform(assets[m]!))!, loud = (from: number, to: number) => Math.max(...wave.peaks.slice(from / 10, to / 10));
    return { sizes: [await size(v!, 1000, 60), await size(v!, 3500, 300), await size(s!, 0, 150)], rate: wave.rate, count: wave.peaks.length, levels: [loud(100, 1400), loud(1600, 2400), loud(2600, 3900), loud(7100, 7900)], videoWave: (await media.getWaveform(assets[v]!))!.peaks.length, cached: media.peekThumbnail(assets[v]!, 1000, 60) !== null };
  }, [video!, music!, still!] as [string, string, string]);
  const first = await analyze();
  expect(first).toMatchObject({ sizes: [[114, 64], [640, 360], [240, 160]], rate: 100, count: 800, videoWave: 400, cached: true });
  expect([first.levels[0]! > 0.2, first.levels[1]! < 0.01, first.levels[2]! > 0.2, first.levels[3]! < 0.01]).toEqual([true, true, true, true]);

  await page.evaluate(() => window.opencut.saveNow());
  await page.reload();
  await page.getByTestId('preview-canvas').waitFor();
  await app.seek(2000);
  expect(await app.frameNumber()).toBe(60);
  expect(await analyze()).toEqual(first);

  // 模拟浏览器清除了素材文件
  await page.evaluate(async () => { const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('assets'); for await (const k of dir.keys()) await dir.removeEntry(k); await window.opencut.saveNow(); });
  await page.reload();
  await page.getByTestId('preview-canvas').waitFor();
  await app.seek(1000);
  const lost = await page.evaluate(async (id) => { const { services, draft } = window.opencut, asset = draft().assets[id]!; return [await services().media.getThumbnail(asset, 0, 60), await services().media.decodeAudio(asset), (await services().media.renderAudio(draft(), { toMs: 200 })).channels[0]!.every((v) => v === 0)]; }, video!);
  expect(lost).toEqual([null, null, true]);
  await page.getByRole('button', { name: '导出', exact: true }).first().click();
  await expect(page.getByRole('dialog', { name: '导出' }).getByRole('alert')).toContainText('有 1 个素材的文件找不到了，导出后对应位置会是空白：counter.mov');
  await page.keyboard.press('Escape');
  // 重新导入同一文件后自动恢复
  await app.importFixtures('counter.mov');
  await page.waitForTimeout(1800);
  await app.seek(2000);
  expect(await app.frameNumber()).toBe(60);
});

test('画面数据部分损坏的视频仍可剪辑：坏掉的一段停在上一张好画面，之后恢复', async ({ app, page }, info) => {
  test.setTimeout(180_000);
  await app.newProject();
  const data = readFileSync(fixture('counter.mp4')), path = info.outputPath('damaged.mp4');
  for (let i = Math.floor(data.length * 0.36), n = 0; n < 400; n++) data[i + ((n * 7919) % Math.floor(data.length * 0.07))] = (n * 131) % 256;
  writeFileSync(path, data);
  const input = await page.evaluateHandle(() => { const i = document.createElement('input'); i.type = 'file'; return i; });
  await input.setInputFiles(path);
  const [id] = await input.evaluate((i) => window.opencut.importFiles([...i.files!]));
  const codes = await decodeCodes(page, id!, range(180).map((f) => (f * 1000) / 30)), keys = 30;
  expect(codes.every((c) => c !== null)).toBe(true);
  expect(codes.slice(0, keys)).toEqual(range(keys));
  expect(codes.slice(-keys)).toEqual(range(180).slice(-keys));
});
