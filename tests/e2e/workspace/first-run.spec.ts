import { expect, fixture, test } from '../../support/app.ts';

test.describe.configure({ timeout: 300_000 });
test.use({ actionTimeout: 40_000 });

test('新用户：从空草稿到第一刀，每一步都有指引', async ({ app, page }, info) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await app.newProject();
  const guide = page.getByTestId('guide'), lane = page.getByTestId('empty-lane'), coach = page.getByTestId('coach');
  await expect(guide.locator('[data-now]')).toContainText('导入素材');
  const chooser = page.waitForEvent('filechooser');
  await lane.getByRole('button', { name: '导入素材' }).click();
  await (await chooser).setFiles(['counter.mp4', 'photo.jpg', 'music.mp3'].map(fixture));
  await expect(guide.locator('[data-now]')).toContainText('放到时间线');
  await app.screenshot(info.outputPath('imported.png'));
  await lane.getByRole('button', { name: '按顺序添加全部 3 个素材' }).click();
  await expect(guide).toBeHidden(); await expect(lane).toBeHidden();
  const draft = await app.draft(), main = draft.tracks.find((t) => t.main)!, sound = draft.tracks.find((t) => t.type === 'audio')!;
  // 画面按导入顺序相接，音乐从头开始铺在下面
  expect(main.clips.map((c) => c.type)).toEqual(['video', 'image']);
  expect(sound.clips.map((c) => c.startMs)).toEqual([0]);

  await expect(coach).toContainText('剪一刀');
  const ruler = (await page.getByTestId('timeline-ruler').boundingBox())!, px = await page.evaluate(() => window.opencut.stores.ui.getState().pxPerSecond);
  await page.mouse.click(ruler.x + 16 + 2 * px, ruler.y + 10);
  await page.keyboard.press('Control+KeyB');
  await expect.poll(async () => (await app.draft()).tracks.find((t) => t.main)!.clips.length).toBe(3);
  // 没有选中时只切主轨，音乐保持完整
  expect((await app.draft()).tracks.find((t) => t.type === 'audio')!.clips).toHaveLength(1);
  await expect(coach).not.toContainText('剪一刀');
  await app.screenshot(info.outputPath('coach.png'));
  await page.keyboard.press('Backspace');
  await expect(coach).toContainText('第一刀完成');
  await coach.getByRole('button', { name: '知道了' }).click();
  await expect(coach).toBeHidden();
  await page.reload();
  await page.getByTestId('timeline-ruler').waitFor();
  await expect(coach).toBeHidden();
});

for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080], [2560, 1440]] as const) {
  test(`窗口 ${width}×${height}：各面板都在界内，播放器够大`, async ({ app, page }, info) => {
    await page.setViewportSize({ width, height });
    await app.newProject();
    const boxes = await Promise.all(['资源面板', '属性面板'].map(async (name) => (await page.getByRole('region', { name }).boundingBox())!)), canvas = (await page.getByTestId('preview-canvas').boundingBox())!, line = (await page.getByTestId('timeline').boundingBox())!;
    for (const b of [...boxes, canvas, line]) { expect(b.x).toBeGreaterThanOrEqual(0); expect(b.y).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(width); expect(b.y + b.height).toBeLessThanOrEqual(height); }
    expect(canvas.x).toBeGreaterThanOrEqual(boxes[0]!.x + boxes[0]!.width); expect(canvas.x + canvas.width).toBeLessThanOrEqual(boxes[1]!.x);
    expect(canvas.width).toBeGreaterThan(width * 0.33);
    // 导出按钮与导航完整可见
    for (const l of [page.getByRole('button', { name: '导出', exact: true }), page.locator('[data-panel="template"]')]) await expect(l).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight])).toEqual([0, 0]);
    await app.screenshot(info.outputPath(`${width}.png`));
  });
}
