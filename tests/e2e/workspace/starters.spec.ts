import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';

test.describe.configure({ timeout: 480_000 });

test('示例工程：从首页打开，画面、声音与标记齐全，再次打开保留修改', async ({ app, page }, info) => {
  await page.goto('/');
  await page.getByRole('button', { name: /打开示例工程：一日/ }).click();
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
  await page.getByRole('button', { name: /打开示例工程：一日/ }).click();
  await page.getByTestId('preview-canvas').waitFor();
  expect((await app.draft()).name).toBe('我的一日');
});

test('动效示例：没装 Remotion 也能打开和播放，柱子在说出「涨」字时长起来', async ({ app, page }, info) => {
  await page.goto('/');
  await page.getByRole('button', { name: /打开示例工程：极光/ }).click();
  await page.getByTestId('preview-canvas').waitFor();
  const draft = await app.draft(), graphics = Object.values(draft.assets).filter((a) => a.graphic);
  expect(graphics.length).toBe(4);
  // 右侧空处原本是黑的；强调色出现的面积就是柱子的高度
  const bright = await page.evaluate(async (times) => {
    const out: number[] = [];
    for (const t of times) {
      const image = await createImageBitmap(await window.opencut.capture(t, 270)), c = new OffscreenCanvas(image.width, image.height), g = c.getContext('2d')!;
      g.drawImage(image, 0, 0);
      const { data, width } = g.getImageData(0, 0, c.width, c.height); let n = 0;
      for (let i = 0; i < data.length; i += 4) if ((i / 4) % width > width * 0.7 && data[i]! > 220 && data[i + 1]! > 140 && data[i + 2]! < 110) n++;
      out.push(n);
    }
    return out;
  }, [13_100, 13_500, 14_200]);
  expect(bright[0]!).toBeLessThan(200); expect(bright[1]!).toBeGreaterThan(bright[0]! + 300); expect(bright[2]!).toBeGreaterThan(bright[1]! * 1.3);
  await app.screenshot(info.outputPath('graphic-demo.png'));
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

test('模板占位：拖上去或选中后点「+」就换成自己的素材，一次多个依次填入', async ({ app, page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '使用模板 知识口播' }).click();
  await page.getByRole('dialog', { name: /知识口播/ }).getByRole('button', { name: '套用模板' }).click();
  const main = async () => (await app.draft()).tracks.find((t) => t.main)!.clips as { id: string; assetId: string; startMs: number; durationMs: number }[];
  await expect.poll(async () => (await main()).length, { timeout: 60_000 }).toBe(4);
  const before = await main(), ids = await app.importFixtures('photo.jpg', 'square.png');
  await page.locator(`[data-clip="${before[0]!.id}"]`).click();
  await page.evaluate((list) => window.opencut.insertItems(list.map((assetId) => ({ kind: 'asset' as const, assetId }))), ids);
  const filled = await main();
  expect(filled.map((c) => c.assetId)).toEqual([ids[0], ids[1], before[2]!.assetId, before[3]!.assetId]);
  // 节奏不变
  expect(filled.map((c) => [c.startMs, c.durationMs])).toEqual(before.map((c) => [c.startMs, c.durationMs]));

  const card = (await page.locator(`[data-asset="${ids[0]}"]`).boundingBox())!, to = (await page.locator(`[data-clip="${before[2]!.id}"]`).boundingBox())!;
  await page.mouse.move(card.x + 30, card.y + 30); await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2 - 6, to.y + to.height / 2, { steps: 5 }); await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 3 });
  await expect(page.getByText(/^替换「/)).toBeVisible();
  await page.mouse.up();
  await expect.poll(async () => (await main()).map((c) => c.assetId)).toEqual([ids[0], ids[1], ids[0], before[3]!.assetId]);
});
