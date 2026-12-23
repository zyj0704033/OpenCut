import { call } from '@opencut/core';
import { expect, expectColor, fixture, test } from '../support/app.ts';
import { extractAudio, probeFile, readFrameNumber, rms } from '../support/video.ts';

/** 贯穿主流程：导入 → 剪辑 → 预览 → 保存重开 → 导出，成片内容逐项核对 */
test('从导入到导出的完整流程', async ({ app, page }, info) => {
  test.setTimeout(180_000);
  await app.newProject({ name: '冒烟测试' });

  // 通过界面导入
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入' }).first().click();
  await (await chooser).setFiles([fixture('counter.mp4'), fixture('photo.jpg')]);
  await expect.poll(async () => Object.keys((await app.draft()).assets).length).toBe(2);
  const [video, photo] = Object.keys((await app.draft()).assets) as [string, string];
  expect((await app.draft()).assets[video]).toMatchObject({ type: 'video', width: 1280, height: 720, hasAudio: true });

  await app.run(call('add_clip', { assetId: video }));
  await app.seek(1500);
  expect(await app.frameNumber()).toBe(45);

  // 剪掉 1-2 秒，后面自动补位
  await app.run(call('delete_ranges', { ranges: [{ startMs: 1000, endMs: 2000 }] }));
  await app.seek(1500);
  expect(await app.frameNumber()).toBe(75);

  const [, title] = await app.run(call('add_clip', { assetId: photo, durationMs: 2000 }), call('add_text', { content: '你好，世界', atMs: 500, durationMs: 2000, style: { fontSize: 14, color: '#ff0000' } }));
  await app.seek(1500);
  await page.keyboard.press('Mod+KeyZ'.replace('Mod', 'Control'));
  expect((await app.draft()).tracks).toHaveLength(1);
  await page.keyboard.press('Control+Shift+KeyZ');
  expect((await app.draft()).tracks).toHaveLength(2);
  await page.locator(`[data-clip="${title!.clipId as string}"]`).click();
  await app.screenshot(info.outputPath('editor.png'));

  // 刷新后内容仍在
  await page.evaluate(() => window.opencut.saveNow());
  const before = await app.draft();
  await page.reload();
  await page.getByTestId('preview-canvas').waitFor();
  expect(await app.draft()).toEqual(before);
  await app.seek(300);
  expect(await app.frameNumber()).toBe(9);

  // 以一半尺寸导出
  const download = page.waitForEvent('download');
  await page.evaluate(async () => {
    const { services, draft } = window.opencut;
    const r = await services().media.exporter.run(draft(), { name: 'smoke', format: 'mp4', width: 640, height: 360, fps: 30, videoCodec: 'h264', videoBitrate: 2_000_000, audioBitrate: 128_000, range: { startMs: 0, endMs: 3000 } });
    const a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = r.fileName; a.click();
  });
  const path = info.outputPath('smoke.mp4');
  await (await download).saveAs(path);
  const file = await probeFile(path);
  expect(file.video).toMatchObject({ codec_name: 'h264', width: 640, height: 360, nb_read_frames: '90' });
  expect(Math.abs(file.durationMs - 3000)).toBeLessThan(60);
  expect([await readFrameNumber(path, 9), await readFrameNumber(path, 70)]).toEqual([9, 100]);
  // 素材每整秒开头 0.1 秒有提示音；剪掉 1-2 秒后，素材第 2 秒落在 1 秒处
  const audio = await extractAudio(path);
  expect(rms(audio, 48000, 1010, 1090)).toBeGreaterThan(0.2);
  expect(rms(audio, 48000, 1300, 1900)).toBeLessThan(0.02);
});

test('界面基本操作：选中、分割、拖动参数、首页', async ({ app, page }) => {
  await app.newProject();
  const [asset] = await app.importFixtures('counter.mp4');
  await page.locator(`[data-asset="${asset}"]`).dblclick();
  await expect(page.locator('[data-clip]')).toHaveCount(1);
  await app.seek(2000);
  await page.keyboard.press('Control+KeyB');
  await expect(page.locator('[data-clip]')).toHaveCount(2);
  await page.locator('[data-clip]').nth(1).click();
  await page.keyboard.press('Delete');
  await expect(page.locator('[data-clip]')).toHaveCount(1);

  await page.locator('[data-clip]').click();
  const opacity = page.getByRole('slider', { name: '不透明度', exact: true }), box = (await opacity.boundingBox())!;
  const steps = await page.evaluate(() => window.opencut.editor.history.position);
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  const clip = (await app.draft()).tracks[0]!.clips[0]!;
  expect('opacity' in clip && Math.abs(clip.opacity - 0.5)).toBeLessThan(0.05);
  expect(await page.evaluate(() => window.opencut.editor.history.position), '一次拖动只产生一步历史').toBe(steps + 1);

  await app.seek(50);
  expectColor(await app.pixel(0.02, 0.5), [128, 128, 128], 12);
  await page.evaluate(() => window.opencut.closeProject());
  await expect(page.getByText('OpenCut').first()).toBeVisible();
  expect((await page.evaluate(() => window.opencut.services().projects.list())).length).toBeGreaterThan(0);
});
