import { call, catalog } from '@opencut/core';
import type { TestInfo } from '@playwright/test';
import { expect, expectColor, test, type AppDriver } from '../../support/app.ts';
import { extractAudio, extractFrame, probeFile, rms } from '../../support/video.ts';
import { exportFile } from './util.ts';

/** 导出在单独的线程进行：需要界面线程代办的部分（抠像、人脸、矢量图、整段解码的声音）也必须正确 */
test('导出线程里的抠像、人脸、矢量图、文字与内置音乐都与预览一致', async ({ app, page }, info) => {
  await app.newProject();
  const [video] = await app.importFixtures('greenscreen.mp4');
  const svg = (await page.evaluate(() => window.opencut.importFiles([new File(['<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#ff00ff"/></svg>'], '方块.svg', { type: 'image/svg+xml' })])))[0]!;
  // 用固定的假结果代替模型：左半边保留
  await page.evaluate(() => {
    const { mattes, faces } = window.opencut.services(), log = { mattes: [] as string[], faces: [] as string[] };
    (window as unknown as { asked: typeof log }).asked = log;
    mattes.getMatte = async ({ frame, sourceMs, asset }) => {
      log.mattes.push(`${asset.id}@${Math.round(sourceMs)} ${frame.source.constructor.name} ${frame.width}x${frame.height} ${frame.key}`);
      const c = new OffscreenCanvas(64, 36), g = c.getContext('2d')!;
      g.fillStyle = '#000'; g.fillRect(0, 0, 64, 36); g.fillStyle = '#fff'; g.fillRect(0, 0, 32, 36);
      return { source: c, width: frame.width, height: frame.height, rotation: 0, key: `half:${frame.key}` };
    };
    faces.getFaces = async ({ frame }) => { log.faces.push(frame.source.constructor.name); return []; };
  });
  const [clip] = await app.run(
    call('add_clip', { assetId: video!, durationMs: 500 }),
    call('set_cutout', { clipIds: ['$0.clipId'], cutout: { target: 'person' } }), call('set_beauty', { clipIds: ['$0.clipId'], beauty: { smooth: 0.5 } }),
    call('set_background', { background: { type: 'color', color: '#2040c0' } }),
  );
  const [picture] = await app.run(call('add_clip', { assetId: svg, trackId: 'new', atMs: 0, durationMs: 500 }));
  await app.run(call('set_properties', { clipIds: [picture!.clipId as string], properties: { 'transform.scale': 0.2, 'transform.x': 0.35, 'transform.y': -0.3 } }), call('add_text', { content: '导出线程文字', atMs: 0, durationMs: 500, y: 0.35 }), call('add_clip', { assetId: catalog.list('music')[0]!.id, atMs: 0, durationMs: 500 }));
  expect(clip).toBeTruthy();
  const at = [[0.1, 0.2], [0.75, 0.6], [0.85, 0.2]] as const;
  await app.seek(200);
  const preview = await Promise.all(at.map(([x, y]) => app.pixel(x, y)));
  await page.evaluate(() => { const { asked } = window as unknown as { asked: { mattes: string[]; faces: string[] } }; asked.mattes.length = asked.faces.length = 0; });
  const { path } = await exportFile(app, info, { videoBitrate: 4_000_000 }), frame = await extractFrame(path, 6);
  // 左边是绿幕画面，右边被抠掉露出背景色，右上角是矢量图
  expectColor(frame.at(0.1, 0.2), [0, 214, 0], 30); expectColor(frame.at(0.75, 0.6), [0x20, 0x40, 0xc0], 30); expectColor(frame.at(0.85, 0.2), [255, 0, 255], 40);
  at.forEach(([x, y], i) => expectColor(frame.at(x, y), preview[i]!, 20));
  // 文字：下方出现白色笔画
  let white = 0;
  for (let y = 0.78; y < 0.92; y += 0.01) for (let x = 0.3; x < 0.7; x += 0.004) if (frame.at(x, y).every((v) => v > 200)) white++;
  expect(white).toBeGreaterThan(12);
  const asked = await page.evaluate(() => (window as unknown as { asked: { mattes: string[]; faces: string[] } }).asked);
  // 每一帧都用自己的时刻和画面去问（其间封面等截图也可能来问）
  for (let i = 0; i < 15; i++) expect(asked.mattes.some((m) => new RegExp(`@${Math.round((i * 1000) / 30)} VideoFrame 640x360 \\d+@${i}$`).test(m)), `第 ${i} 帧：${asked.mattes.join('、')}`).toBe(true);
  expect(asked.faces.length).toBeGreaterThanOrEqual(15);
  expect((await probeFile(path)).video).toMatchObject({ nb_read_frames: '15' });
  expect(rms(await extractAudio(path), 48000, 50, 450)).toBeGreaterThan(0.003);
});

test('只导出声音：采样率与声道按所选输出', async ({ app, page }, info) => {
  await app.newProject();
  const [tone] = await app.importFixtures('tone.m4a');
  await app.run(call('add_clip', { assetId: tone! }));
  const caps = await page.evaluate(() => window.opencut.services().media.exporter.getCapabilities());
  // 能编码 AAC 时才提供 m4a，并告诉界面 MP4 里的声音会是什么编码
  expect(caps.formats.includes('m4a')).toBe(caps.audioCodecs.mp4 === 'aac');
  expect(caps.audioCodecs.webm).toBe('opus');
  for (const [format, audioSampleRate, audioChannels] of [['wav', 44100, 1], ['mp3', 44100, 2], ['mp3', 48000, 1], ...(caps.formats.includes('m4a') ? [['m4a', 44100, 2] as const] : [])] as const) {
    const { path, result } = await exportFile(app, info, { name: `${format}-${audioSampleRate}-${audioChannels}`, format, audioSampleRate, audioChannels, range: { startMs: 500, endMs: 2500 } });
    expect(result).toMatchObject({ videoCodec: null, durationMs: 2000 });
    expect((await probeFile(path)).audio).toMatchObject({ sample_rate: String(audioSampleRate), channels: audioChannels });
    const x = await extractAudio(path, 48000);
    expect(Math.abs(x.length - 96_000)).toBeLessThan(format === 'm4a' ? 1200 : 3);
    let crossings = 0;
    for (let i = 4801; i < 91_200; i++) if (x[i - 1]! < 0 && x[i]! >= 0) crossings++;
    expect(crossings / 1.8).toBeCloseTo(440, -0.3);
  }
  if (!caps.formats.includes('m4a')) expect(await page.evaluate(() => window.opencut.services().media.exporter.run(window.opencut.draft(), { name: 'x', format: 'm4a', width: 2, height: 2, fps: 30, videoCodec: 'h264', videoBitrate: 1, audioBitrate: 128_000 }).then(() => '', (e: Error) => e.message))).toContain('不能编码 AAC');
});

test('导出的字体与预览一致：后面才用到的字形分片也不会退回默认字体', async ({ app }, info) => {
  await app.newProject();
  const style = (fontId: string) => ({ fontId, fontSize: 24 });
  await app.run(
    call('add_text', { content: '一日', atMs: 0, durationMs: 300, style: style('font_smiley') }),
    // 第二段才用到同一款字体里的另一批字
    call('add_text', { content: '鹤鸣霓虹', atMs: 300, durationMs: 300, style: style('font_smiley') }),
  );
  await exportAndCompare(app, info, [100, 450]);
  const plain = await ink(app, 450);
  const [, second] = (await app.draft()).tracks.flatMap((t) => t.clips);
  await app.run(call('set_text_style', { clipIds: [second!.id], style: { fontId: 'font_sans' } }));
  // 对照：换成默认字体后字形明显不同，说明上面的比较确实分得出字体
  expect(overlap(plain, await ink(app, 450))).toBeLessThan(0.8);
});
const W = 160, H = 90;
/** 预览画面里的笔画，按 160×90 取样 */
async function ink(app: AppDriver, ms: number): Promise<boolean[]> {
  await app.seek(ms);
  return app.page.evaluate(async ({ ms: t, w, h }) => {
    const image = await createImageBitmap((await window.opencut.capture(t, 360))!), g = new OffscreenCanvas(640, 360).getContext('2d')!;
    g.drawImage(image, 0, 0, 640, 360);
    const { data } = g.getImageData(0, 0, 640, 360);
    return Array.from({ length: w * h }, (_, i) => data[((Math.floor(i / w) * 4 + 2) * 640 + (i % w) * 4 + 2) * 4]! > 128);
  }, { ms, w: W, h: H });
}
const overlap = (a: boolean[], b: boolean[]): number => { let both = 0, either = 0; a.forEach((v, i) => { if (v && b[i]) both++; if (v || b[i]) either++; }); return both / Math.max(1, either); };
async function exportAndCompare(app: AppDriver, info: TestInfo, times: number[]): Promise<void> {
  const { path } = await exportFile(app, info, { width: 640, height: 360, videoBitrate: 8_000_000 });
  for (const ms of times) {
    const frame = await extractFrame(path, Math.round((ms * 30) / 1000)), shown = await ink(app, ms), out = Array.from({ length: W * H }, (_, i) => frame.at(((i % W) * 4 + 2) / 640, (Math.floor(i / W) * 4 + 2) / 360)[0] > 128);
    expect(shown.filter(Boolean).length).toBeGreaterThan(150);
    expect(overlap(shown, out), `${ms} 毫秒处的文字`).toBeGreaterThan(0.9);
  }
}
