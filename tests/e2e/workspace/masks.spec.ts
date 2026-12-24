import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import { canvasPoint, clip, drag, inspector, select, steps, tab } from './helpers.ts';

// 软件渲染且多任务并行时单条用例可能要几分钟
test.describe.configure({ timeout: 480_000 });
test.use({ actionTimeout: 40_000 });

test('多个蒙版：添加、合并方式、画布上切换、排序、停用、删除', async ({ app, page }, info) => {
  await app.newProject({ ratio: '16:9' });
  const [asset] = await app.importFixtures('photo.jpg'), [r] = await app.run(call('add_clip', { assetId: asset!, durationMs: 3000 })), id = r!.clipId as string;
  await app.seek(500); await select(app, id); await tab(page, '画面');
  const panel = inspector(page), masks = async () => (await clip<'image'>(app, id)).masks;
  await panel.getByRole('radio', { name: '蒙版' }).click();
  await panel.locator('[data-tile="mask_circle"]').click();
  await panel.getByRole('button', { name: '添加', exact: true }).click();
  await page.locator('.ui-popover [data-tile="mask_rectangle"]').click();
  await expect.poll(async () => (await masks()).map((m) => m.resourceId)).toEqual(['mask_circle', 'mask_rectangle']);
  await panel.getByRole('radio', { name: '相减' }).click();
  expect((await masks())[1]!.mode).toBe('subtract');

  // 当前是矩形：拖动只动它
  const at = await canvasPoint(page, 0.5, 0.5), w = (await page.getByTestId('preview-canvas').boundingBox())!.width;
  await drag(page, { x: at.x + 14, y: at.y + 14 }, { x: at.x + 14 + w * 0.12, y: at.y + 14 });
  let m = await masks();
  expect(m[1]!.x).toBeGreaterThan(0.05); expect(m[0]!.x).toBe(0);
  // 点另一个蒙版的轮廓切换过去，之后拖动的是圆形
  await expect(page.locator('[data-other-mask]')).toHaveCount(1);
  await panel.locator('[role="option"][data-mask]').first().click();
  await expect(panel.locator('[role="option"][data-mask]').first()).toHaveAttribute('aria-selected', 'true');
  await drag(page, { x: at.x + 14, y: at.y + 14 }, { x: at.x + 14, y: at.y + 60 });
  m = await masks();
  expect(m[0]!.y).toBeGreaterThan(0.03); expect(m[1]!.y).toBe(0);
  await app.screenshot(info.outputPath('masks.png'));
  // 在画布上按住另一个蒙版的轮廓，直接切换并拖动它。浏览器按尖角上限估算描边范围，外框比轮廓每边大 20 像素
  const other = (await page.locator('[data-other-mask]').boundingBox())!, x1 = m[1]!.x, edge = { x: other.x + other.width - 20, y: other.y + 50 };
  await drag(page, edge, { x: edge.x + w * 0.08, y: edge.y });
  await expect(panel.locator('[role="option"][data-mask]').nth(1)).toHaveAttribute('aria-selected', 'true');
  m = await masks();
  expect(m[1]!.x).toBeGreaterThan(x1 + 0.04); expect(m[0]!.x).toBe(0);

  const menu = async (index: number, name: string) => { await panel.locator('[role="option"][data-mask]').nth(index).click({ button: 'right' }); await page.getByRole('menuitem', { name }).click(); };
  await menu(0, '下移'); expect((await masks()).map((x) => x.resourceId)).toEqual(['mask_rectangle', 'mask_circle']);
  await menu(0, '复制蒙版'); expect(await masks()).toHaveLength(3);
  const n = await steps(page);
  await menu(0, '删除蒙版'); expect(await masks()).toHaveLength(2); expect(await steps(page)).toBe(n + 1);
  await panel.locator('[data-tile="none"]').or(panel.getByRole('button', { name: '无', exact: true })).first().click();
  expect(await masks()).toEqual([]);
});

test('框选目标跟踪：文字绑定目标，画布拖动仍跟手，可取消；防抖可开关', async ({ app, page }, info) => {
  await app.newProject({ ratio: '16:9' });
  const [video] = await app.importFixtures('counter.mp4');
  const [v, t] = await app.run(call('add_clip', { assetId: video!, sourceStartMs: 0, sourceEndMs: 1500 }), call('add_text', { content: '目标', atMs: 0, durationMs: 1500 })), text = t!.clipId as string, host = v!.clipId as string;
  await app.seek(300); await select(app, text); await tab(page, '画面');
  const panel = inspector(page);
  await panel.getByRole('button', { name: '框选要跟踪的目标' }).click();
  await expect(page.getByTestId('target-layer')).toBeVisible();
  // 框住圆环左上一段，形状与颜色都有明显边界
  await drag(page, await canvasPoint(page, 0.24, 0.1), await canvasPoint(page, 0.46, 0.45));
  await expect(page.getByTestId('target-box')).toBeVisible();
  await app.screenshot(info.outputPath('target.png'));
  await page.getByRole('button', { name: '开始跟踪' }).click();
  await expect.poll(async () => (await clip<'text'>(app, text)).follow?.clipId ?? null, { timeout: 240_000 }).toBe(host);
  await expect(page.getByTestId('follow-mark')).toBeVisible();
  // 跟随时在画布上拖动，框和指针走的距离一致
  const box = page.getByTestId('selection-box'), b0 = (await box.boundingBox())!, from = { x: b0.x + b0.width / 2, y: b0.y + b0.height / 2 };
  await drag(page, from, { x: from.x + 90, y: from.y + 110 });
  const b1 = (await box.boundingBox())!;
  expect(Math.abs(b1.x - b0.x - 90)).toBeLessThan(9); expect(Math.abs(b1.y - b0.y - 110)).toBeLessThan(9);
  await app.screenshot(info.outputPath('following.png'));
  await panel.getByRole('button', { name: '取消跟踪' }).click();
  expect((await clip<'text'>(app, text)).follow).toBeNull();

  await select(app, host); await panel.getByRole('radio', { name: '基础' }).click();
  const section = panel.locator('.ui-section', { hasText: '视频防抖' }), check = section.locator('.ui-check');
  await check.scrollIntoViewIfNeeded(); await check.click();
  await expect.poll(async () => (await clip<'video'>(app, host)).stabilize?.strength ?? null, { timeout: 180_000 }).toBe(0.5);
  await expect(page.getByTestId('stabilize-cut')).toBeVisible();
  await check.click();
  expect((await clip<'video'>(app, host)).stabilize).toBeNull();
});

test('美颜预设与单项、转场原声淡化、仅音频导出', async ({ app, page }) => {
  await app.newProject({ ratio: '16:9' });
  const [video] = await app.importFixtures('counter.mp4');
  const [a] = await app.run(call('add_clip', { assetId: video!, sourceStartMs: 0, sourceEndMs: 1500 }), call('add_clip', { assetId: video!, sourceStartMs: 3000, sourceEndMs: 4500 })), id = a!.clipId as string;
  await select(app, id); await tab(page, '画面');
  const panel = inspector(page);
  await panel.getByRole('radio', { name: '美颜' }).click();
  await panel.getByRole('radio', { name: '自然' }).click();
  expect((await clip<'video'>(app, id)).beauty!.smooth).toBeGreaterThan(0);
  await panel.getByLabel('瘦脸数值').fill('40'); await page.keyboard.press('Enter');
  expect((await clip<'video'>(app, id)).beauty!.slimFace).toBeCloseTo(0.4);
  await panel.getByRole('radio', { name: '原图' }).click();
  expect(Object.values((await clip<'video'>(app, id)).beauty ?? {}).every((v) => v === 0)).toBe(true);

  await app.run(call('add_transition', { clipIds: [id], resourceId: 'transition_dissolve' }));
  await page.evaluate((c) => window.opencut.stores.editor.setState({ selectedClipIds: [], selectedTransition: c }), id);
  await panel.getByRole('switch', { name: '原声淡化' }).click();
  expect((await clip<'video'>(app, id)).transition!.audioCrossfade).toBe(false);

  await page.getByRole('button', { name: '导出', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: '仅音频' }).click();
  await dialog.getByRole('radio', { name: '单声道' }).click();
  await dialog.getByRole('button', { name: '采样率' }).or(dialog.getByRole('combobox', { name: '采样率' })).first().click();
  await page.getByRole('menuitemcheckbox', { name: /44\.1/ }).click();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '导出', exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.(mp3|m4a|wav)$/);
  await expect(page.getByText('导出完成')).toBeVisible();
  const decoded = await dialog.locator('audio').evaluate(async (el: HTMLAudioElement) => { const buffer = await (await fetch(el.src)).arrayBuffer(), view = new Uint8Array(buffer); let i = 0; while (i < view.length && !(view[i] === 0xff && (view[i + 1]! & 0xe0) === 0xe0)) i++; return { rate: (view[i + 2]! >> 2) & 3, mode: view[i + 3]! >> 6 }; });
  // MP3 帧头：采样率序号 0 为 44100，声道模式 3 为单声道
  expect(decoded).toEqual({ rate: 0, mode: 3 });
});
