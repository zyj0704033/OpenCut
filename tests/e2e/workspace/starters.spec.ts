import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';

test.describe.configure({ timeout: 480_000 });

test('示例工程：从首页打开，画面、声音与标记齐全，再次打开保留修改', async ({ app, page }, info) => {
  await page.goto('/');
  await page.getByRole('button', { name: /打开示例工程/ }).click();
  await page.getByTestId('preview-canvas').waitFor();
  const draft = await app.draft();
  expect(draft.tracks.flatMap((t) => t.clips).length).toBeGreaterThan(60);
  // 每个镜头取一帧：都有内容，且彼此不同
  const looks = await page.evaluate(async (times) => {
    const out: { mean: number; spread: number }[] = [];
    for (const t of times) {
      const image = await createImageBitmap(await window.opencut.capture(t, 90)), c = new OffscreenCanvas(image.width, image.height), g = c.getContext('2d')!;
      g.drawImage(image, 0, 0);
      const { data } = g.getImageData(0, 0, c.width, c.height), v: number[] = [];
      for (let i = 0; i < data.length; i += 4) v.push((data[i]! + data[i + 1]! * 2 + data[i + 2]!) / 4);
      const mean = v.reduce((a, b) => a + b, 0) / v.length; out.push({ mean, spread: Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) });
    }
    return out;
  }, [3000, 7500, 13000, 19000, 24000, 30000, 33800, 40000]);
  for (const [i, l] of looks.entries()) expect(l.spread, `第 ${i} 个镜头`).toBeGreaterThan(12);
  expect(new Set(looks.map((l) => Math.round(l.mean))).size).toBeGreaterThan(5);
  const peak = await page.evaluate(async () => { const a = await window.opencut.services().media.renderAudio(window.opencut.draft(), { fromMs: 26000, toMs: 28000 }); return Math.max(...a.channels[0]!.map(Math.abs)); });
  expect(peak).toBeGreaterThan(0.2); expect(peak).toBeLessThanOrEqual(1);
  await app.screenshot(info.outputPath('demo.png'));

  await app.run(call('rename_project', { name: '我的一日' }));
  await page.getByRole('button', { name: /返回首页|首页/ }).first().click();
  await expect(page.locator('[data-project]').filter({ hasText: '我的一日' })).toBeVisible();
  await page.getByRole('button', { name: /打开示例工程/ }).click();
  await page.getByTestId('preview-canvas').waitFor();
  expect((await app.draft()).name).toBe('我的一日');
});

test('首页模板：新建草稿并套用；直接关闭标签页的草稿回到首页后补上封面', async ({ app, page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '使用模板 知识口播' }).click();
  await page.getByRole('dialog', { name: /知识口播/ }).getByRole('button', { name: '套用模板' }).click();
  await expect.poll(async () => (await app.draft()).tracks.find((t) => t.main)!.clips.length, { timeout: 60_000 }).toBe(4);
  expect((await app.draft()).canvas.ratio).toBe('9:16');
  await page.evaluate(() => window.opencut.saveNow());
  await page.goto('about:blank'); await page.goto('/');
  await expect(page.locator('[data-project]').filter({ hasText: '知识口播' }).locator('img').first()).toBeVisible({ timeout: 90_000 });
});

test('查看素材不丢时间线播放头：插入、标尺和返回都以原位置为准', async ({ app, page }) => {
  await app.newProject();
  const [photo] = await app.importFixtures('photo.jpg', 'counter.mp4');
  await app.run(call('add_clip', { assetId: photo!, durationMs: 6000 }));
  await app.seek(4000);
  const video = page.locator('[data-asset]').filter({ hasText: 'counter.mp4' });
  await video.click();
  await expect(page.getByTestId('asset-bar')).toBeVisible();
  await expect(page.getByTestId('current-time')).toHaveText('00:00:00:00');
  await page.getByRole('button', { name: '返回时间线画面' }).click();
  await expect(page.getByTestId('current-time')).toHaveText('00:00:04:00');
  await video.click();
  await page.getByRole('tab', { name: '文本' }).first().click(); await page.getByRole('button', { name: '默认文本' }).click();
  expect((await app.draft()).tracks.flatMap((t) => t.clips).find((c) => c.type === 'text')!.startMs).toBe(4000);
  await page.getByRole('tab', { name: '媒体' }).first().click(); await video.click();
  const ruler = (await page.getByTestId('timeline-ruler').boundingBox())!;
  await page.mouse.click(ruler.x + 200, ruler.y + 10);
  await expect(page.getByTestId('asset-bar')).toHaveCount(0);
});
