import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import { canvasPoint, center, clip, drag, dragBy, inspector, select, steps, tab } from './helpers.ts';

// 软件渲染且多任务并行时单条用例可能要几分钟
test.describe.configure({ timeout: 480_000 });

test('画布：选中、移动吸附、缩放、旋转、框外取消、方向键微调', async ({ app, page }, info) => {
  await app.newProject({ ratio: '16:9' });
  const [photo] = await app.importFixtures('square.png');
  const [a, b] = await app.run(call('add_clip', { assetId: photo!, durationMs: 4000 }), call('add_text', { content: '标题', atMs: 0, durationMs: 4000, style: { fontSize: 14 } }));
  const text = b!.clipId as string, picture = a!.clipId as string;
  await app.seek(500);

  // 点中最上层的文字
  const middle = await canvasPoint(page, 0.5, 0.5);
  await page.mouse.click(middle.x, middle.y);
  expect(await page.evaluate(() => window.opencut.stores.editor.getState().selectedClipIds)).toEqual([text]);
  await expect(page.getByTestId('selection-box')).toHaveCount(1);

  // 拖动只产生一步历史，靠近中线会吸附
  const before = await steps(page);
  await drag(page, middle, await canvasPoint(page, 0.7, 0.505), { hold: () => app.screenshot(info.outputPath('move.png')) });
  let t = await clip<'text'>(app, text);
  expect(await steps(page)).toBe(before + 1);
  expect(t.transform.x).toBeCloseTo(0.2, 1);
  expect(t.transform.y).toBe(0);
  // 位置数值框以像素显示
  await tab(page, '画面');
  await expect(inspector(page).getByLabel('位置 X', { exact: true })).toHaveValue(String(Math.round(t.transform.x * 1920)));

  // 角点等比缩放，中心不动
  const box = (await page.getByTestId('selection-box').boundingBox())!;
  await dragBy(page.locator('[data-corner="se"]'), box.width / 2, box.height / 2);
  const scaled = await clip<'text'>(app, text);
  expect(scaled.transform.scale).toBeCloseTo(2, 1);
  expect(scaled.transform.x).toBeCloseTo(t.transform.x, 3);

  // 旋转到水平位置附近会吸附 90°
  const handle = await center(page.getByTestId('rotate-handle')), c = await center(page.getByTestId('selection-box')), r = handle.y - c.y;
  await drag(page, handle, { x: c.x - r, y: c.y + 2 }, { hold: () => app.screenshot(info.outputPath('rotate.png')) });
  t = await clip<'text'>(app, text);
  expect(t.transform.rotation).toBe(90);

  // Esc 取消拖动，草稿不变
  const at = await steps(page), start = await center(page.getByTestId('selection-box'));
  await page.mouse.move(start.x, start.y); await page.mouse.down(); await page.mouse.move(start.x - 60, start.y - 40, { steps: 4 });
  await page.keyboard.press('Escape'); await page.mouse.up();
  expect(await steps(page)).toBe(at);
  expect((await clip<'text'>(app, text)).transform).toEqual(t.transform);

  // 方向键微调合并为一步
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+ArrowLeft');
  expect((await clip<'text'>(app, text)).transform.x).toBeCloseTo(t.transform.x - 3 / 1920, 4);
  expect(await steps(page)).toBe(at + 1);

  // 按住 Shift 加选，两者一起移动
  const corner = await canvasPoint(page, 0.32, 0.9);
  await page.keyboard.down('Shift'); await page.mouse.click(corner.x, corner.y); await page.keyboard.up('Shift');
  expect((await page.evaluate(() => window.opencut.stores.editor.getState().selectedClipIds)).sort()).toEqual([picture, text].sort());
  const old = [await clip<'image'>(app, picture), await clip<'text'>(app, text)];
  await drag(page, corner, await canvasPoint(page, 0.4, 0.82));
  const next = [await clip<'image'>(app, picture), await clip<'text'>(app, text)];
  expect(next[0]!.transform.x - old[0]!.transform.x).toBeCloseTo(next[1]!.transform.x - old[1]!.transform.x, 6);
  expect(next[0]!.transform.x).not.toBe(old[0]!.transform.x);

  // 点画面外取消选择
  const outside = await canvasPoint(page, -0.015, 0.05);
  await page.mouse.click(outside.x, outside.y);
  await expect(page.getByTestId('selection-box')).toHaveCount(0);
});

test('画布上直接编辑文字，编辑时隐藏原文字', async ({ app, page }, info) => {
  await app.newProject({ ratio: '16:9' });
  const [r] = await app.run(call('add_text', { content: '旧标题', atMs: 0, durationMs: 3000, style: { fontSize: 20, color: '#ff0000' } })), id = r!.clipId as string;
  await app.seek(300);
  const p = await canvasPoint(page, 0.5, 0.5);
  await page.mouse.dblclick(p.x, p.y);
  const editor = page.getByRole('textbox', { name: '编辑文字' });
  await expect(editor).toBeFocused();
  // 画布中的原文字已隐藏
  await expect.poll(async () => { let red = 0; for (let i = 0; i < 24; i++) if ((await app.pixel(0.38 + i * 0.01, 0.5))[0] > 60) red++; return red; }).toBe(0);
  await page.keyboard.type('春天来了');
  await app.screenshot(info.outputPath('edit.png'));
  await page.keyboard.press('Enter'); await page.keyboard.type('第二行');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  expect((await clip<'text'>(app, id)).text.content).toBe('春天来了\n第二行');
  await expect.poll(async () => { let red = 0; for (let i = 0; i < 40; i++) if ((await app.pixel(0.3 + i * 0.01, 0.44))[0] > 60) red++; return red; }).toBeGreaterThan(0);
  // 清空等于放弃
  await page.mouse.dblclick(p.x, p.y);
  await page.keyboard.press('Control+A'); await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  expect((await clip<'text'>(app, id)).text.content).toBe('春天来了\n第二行');
});

test('蒙版手柄与裁剪', async ({ app, page }, info) => {
  await app.newProject({ ratio: '16:9' });
  const [asset] = await app.importFixtures('counter.mp4');
  const [r] = await app.run(call('add_clip', { assetId: asset! })), id = r!.clipId as string;
  await app.seek(500);
  await select(app, id);
  await tab(page, '画面');
  await inspector(page).getByRole('radio', { name: '蒙版' }).click();
  await page.locator('[data-tile="mask_rectangle"]').click();
  await expect(page.getByTestId('mask-area')).toBeVisible();
  const canvas = (await page.getByTestId('preview-canvas').boundingBox())!;
  const p = await canvasPoint(page, 0.5, 0.5);
  await drag(page, { x: p.x + 20, y: p.y + 20 }, { x: p.x + 20 + canvas.width * 0.1, y: p.y + 20 });
  let mask = (await clip<'video'>(app, id)).masks[0];
  expect(mask!.x).toBeCloseTo(0.1, 2); expect(mask!.y).toBe(0);
  await dragBy(page.locator('[data-mask-handle="右边"]'), canvas.width * 0.05, 0);
  mask = (await clip<'video'>(app, id)).masks[0];
  expect(mask!.width).toBeCloseTo(0.6, 2); expect(mask!.height).toBe(0.5);
  await dragBy(page.locator('[data-mask-handle="羽化"]'), 0, canvas.height * 0.1);
  mask = (await clip<'video'>(app, id)).masks[0];
  expect(mask!.feather).toBeCloseTo(0.2, 1);
  await app.screenshot(info.outputPath('mask.png'));
  await page.locator('[data-tile="mask_rectangle"]').locator('..').getByRole('button', { name: '无' }).click();
  expect((await clip<'video'>(app, id)).masks).toEqual([]);

  // 裁剪：先选 1:1，再拖右边缩窄
  await inspector(page).getByRole('radio', { name: '基础' }).click();
  await inspector(page).getByRole('button', { name: '裁剪画面' }).click();
  await page.getByRole('radio', { name: '1:1' }).click();
  await app.screenshot(info.outputPath('crop.png'));
  await page.getByRole('radio', { name: '自由' }).click();
  const frame = (await page.getByTestId('crop-frame').boundingBox())!;
  expect(frame.width / frame.height).toBeCloseTo(1, 1);
  await dragBy(page.locator('[data-crop-handle="1,0"]'), -frame.width / 4, 0);
  await page.getByRole('button', { name: '确定' }).click();
  const { crop } = await clip<'video'>(app, id);
  expect(crop.left).toBeCloseTo((1 - 9 / 16) / 2, 2);
  expect(1 - crop.left - crop.right).toBeCloseTo((9 / 16) * 0.75, 2);
  expect([crop.top, crop.bottom]).toEqual([0, 0]);
});

test('播放器：时间输入、逐帧、缩放、比例、静帧、取色抠图', async ({ app, page }, info) => {
  await app.newProject();
  const [asset] = await app.importFixtures('greenscreen.mp4');
  const [r] = await app.run(call('add_clip', { assetId: asset! })), id = r!.clipId as string;
  await page.getByTestId('current-time').click();
  await page.getByLabel('跳转到').fill('00:00:01:15'); await page.keyboard.press('Enter');
  await expect(page.getByTestId('current-time')).toHaveText('00:00:01:15');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('current-time')).toHaveText('00:00:01:16');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(page.getByTestId('current-time')).toHaveText('00:00:01:11');

  const fit = (await page.getByTestId('preview-canvas').boundingBox())!.width;
  await page.getByRole('button', { name: '预览缩放' }).click(); await page.getByRole('menuitemcheckbox', { name: '100%', exact: true }).click();
  expect((await page.getByTestId('preview-canvas').boundingBox())!.width).toBeGreaterThan(fit * 1.5);
  await page.keyboard.press('Control+0');
  expect((await page.getByTestId('preview-canvas').boundingBox())!.width).toBeCloseTo(fit, 0);

  await page.getByRole('button', { name: '画布比例' }).click(); await page.getByRole('menuitemcheckbox', { name: /9:16/ }).click();
  expect((await app.draft()).canvas).toMatchObject({ ratio: '9:16', width: 1080, height: 1920 });
  await page.keyboard.press('Control+Z');

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出静帧画面' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.png$/);

  // 从画面取色：按住前预览为原画面，点击后写入
  await select(app, id);
  await tab(page, '画面');
  await inspector(page).getByRole('radio', { name: '抠像' }).click();
  await inspector(page).getByRole('button', { name: '色度抠图' }).click();
  await inspector(page).getByRole('button', { name: '从画面取色' }).click();
  const p = await canvasPoint(page, 0.05, 0.05);
  await page.mouse.move(p.x, p.y);
  await app.screenshot(info.outputPath('pick.png'));
  await page.mouse.click(p.x, p.y);
  const color = (await clip<'video'>(app, id)).chromaKey!.color, [red, green, blue] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) as [number, number, number];
  expect(green).toBeGreaterThan(150); expect(red).toBeLessThan(90); expect(blue).toBeLessThan(90);
});
