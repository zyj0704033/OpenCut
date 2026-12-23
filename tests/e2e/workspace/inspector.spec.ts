import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import { center, clip, dragBy, inspector, select, slide, steps, tab } from './helpers.ts';

// 软件渲染且多任务并行时单条用例可能要几分钟
test.describe.configure({ timeout: 480_000 });

test('属性：关键帧开关、重置、多选混合值', async ({ app, page }, info) => {
  await app.newProject({ ratio: '16:9' });
  const [photo] = await app.importFixtures('photo.jpg');
  const [a, b] = await app.run(call('add_clip', { assetId: photo!, durationMs: 4000 }), call('add_clip', { assetId: photo!, durationMs: 4000 })), id = a!.clipId as string, other = b!.clipId as string;
  await select(app, id); await tab(page, '画面');
  const panel = inspector(page), opacity = panel.getByRole('slider', { name: '不透明度', exact: true }), key = panel.getByRole('button', { name: '不透明度关键帧' });

  await app.seek(1000); await key.click();
  await app.seek(3000);
  await expect(key).toHaveAttribute('aria-pressed', 'false');
  await slide(opacity, 0.25);
  let c = await clip<'image'>(app, id);
  expect(c.keyframes.opacity!.map((k) => k.timeMs)).toEqual([1000, 3000]);
  expect(c.keyframes.opacity![1]!.value).toBeCloseTo(0.25, 1);
  await expect(key).toHaveAttribute('aria-pressed', 'true');
  await app.seek(2000);
  await expect(panel.getByLabel('不透明度数值')).toHaveValue(/^6[0-9.]+%$/);
  // 关键帧之间跳转
  await key.hover(); await panel.getByRole('button', { name: '上一个关键帧' }).last().click();
  await expect(page.getByTestId('current-time')).toHaveText('00:00:01:00');
  await app.screenshot(info.outputPath('keyframe.png'));
  await key.click();
  c = await clip<'image'>(app, id);
  expect(c.keyframes.opacity!.map((k) => k.timeMs)).toEqual([3000]);
  await panel.getByRole('button', { name: '重置不透明度' }).click();
  c = await clip<'image'>(app, id);
  expect([c.opacity, c.keyframes.opacity]).toEqual([1, undefined]);

  // 数值框输入与上下键
  const scale = panel.getByLabel('缩放数值');
  await scale.fill('150'); await page.keyboard.press('Enter');
  expect((await clip<'image'>(app, id)).transform.scale).toBe(1.5);
  await scale.focus(); await page.keyboard.press('ArrowDown');
  expect((await clip<'image'>(app, id)).transform.scale).toBeCloseTo(1.49);
  await page.keyboard.press('Escape');

  // 多选：值不同显示占位，改动同时生效
  await select(app, id, other);
  await expect(panel.getByText('已选中 2 个图片片段')).toBeVisible();
  await expect(panel.getByLabel('缩放数值')).toHaveValue('—');
  const before = await steps(page);
  await panel.getByLabel('缩放数值').fill('80'); await page.keyboard.press('Enter');
  expect([(await clip<'image'>(app, id)).transform.scale, (await clip<'image'>(app, other)).transform.scale]).toEqual([0.8, 0.8]);
  expect(await steps(page)).toBe(before + 1);
});

test('变速：倍数、时长、曲线编辑与撤销', async ({ app, page }, info) => {
  await app.newProject();
  const [asset] = await app.importFixtures('counter.mp4');
  const [r] = await app.run(call('add_clip', { assetId: asset! })), id = r!.clipId as string, full = (await clip<'video'>(app, id)).durationMs;
  await select(app, id); await tab(page, '变速');
  const panel = inspector(page);
  await panel.getByLabel('倍数数值').fill('2'); await page.keyboard.press('Enter');
  expect((await clip<'video'>(app, id)).durationMs).toBe(full / 2);
  await panel.getByLabel('变速后时长').fill('4'); await page.keyboard.press('Enter');
  expect((await clip<'video'>(app, id)).durationMs).toBe(4000);

  await panel.getByRole('radio', { name: '曲线变速' }).click();
  await panel.locator('[data-tile="speed_hero"]').click();
  const hero = await clip<'video'>(app, id);
  expect(hero.speed).toMatchObject({ mode: 'curve', presetId: 'speed_hero' });
  await expect(page.getByTestId('speed-curve')).toBeVisible();
  const before = await steps(page), points = page.locator('[data-point]');
  const count = await points.count();
  await page.getByTestId('speed-curve').scrollIntoViewIfNeeded();
  await dragBy(points.nth(2), 0, -40, { hold: () => app.screenshot(info.outputPath('curve.png')) });
  const edited = await clip<'video'>(app, id);
  expect(await steps(page)).toBe(before + 1);
  expect(edited.durationMs).toBeLessThan(hero.durationMs);
  expect(edited.speed).toMatchObject({ mode: 'curve', presetId: null });
  // 双击删点、播放头处加点
  await points.nth(2).dblclick();
  await expect(points).toHaveCount(count - 1);
  await app.seek(Math.round((await clip<'video'>(app, id)).durationMs * 0.35));
  await panel.getByRole('button', { name: '在播放头处添加控制点' }).click();
  await expect(points).toHaveCount(count);
  await panel.getByRole('button', { name: '无', exact: true }).click();
  expect((await clip<'video'>(app, id)).speed).toEqual({ mode: 'constant', rate: 1 });
  await panel.getByRole('switch', { name: '倒放' }).click();
  expect((await clip<'video'>(app, id)).reversed).toBe(true);
});

test('调节：基础、HSL、曲线、色轮、预设', async ({ app, page }, info) => {
  await app.newProject();
  const [photo, lut] = await app.importFixtures('photo.jpg', 'warm.cube');
  const [r, second] = await app.run(call('add_clip', { assetId: photo!, durationMs: 3000 }), call('add_clip', { assetId: photo!, durationMs: 3000 })), id = r!.clipId as string;
  await select(app, id); await tab(page, '调节');
  const panel = inspector(page);
  await slide(panel.getByRole('slider', { name: '亮度', exact: true }), 0.75);
  await panel.getByRole('button', { name: 'LUT', exact: true }).last().click(); await page.getByRole('menuitemcheckbox', { name: 'warm.cube' }).click();
  await panel.getByRole('radio', { name: 'HSL' }).click();
  await panel.getByRole('radio', { name: '绿', exact: true }).click();
  await slide(panel.getByRole('slider', { name: '饱和度', exact: true }), 0.1);
  await panel.getByRole('radio', { name: '曲线' }).click();
  const curve = (await page.getByTestId('tone-curve').boundingBox())!;
  await page.mouse.move(curve.x + curve.width / 2, curve.y + curve.height / 2); await page.mouse.down(); await page.mouse.move(curve.x + curve.width / 2, curve.y + curve.height / 4, { steps: 5 }); await page.mouse.up();
  await app.screenshot(info.outputPath('curves.png'));
  await panel.getByRole('radio', { name: '色轮' }).click();
  const wheel = page.locator('[data-wheel="shadows"]'), size = (await wheel.boundingBox())!.width;
  await dragBy(wheel, size / 4, 0);
  await app.screenshot(info.outputPath('wheels.png'));
  const { color } = await clip<'image'>(app, id);
  expect(color!.brightness).toBeCloseTo(50, -1);
  expect(color!.lut).toEqual({ assetId: lut, intensity: 1 });
  expect(color!.hsl!.green.saturation).toBeLessThan(-70);
  expect(color!.curves!.luma).toHaveLength(3); expect(color!.curves!.luma[1]!.y).toBeCloseTo(0.75, 1);
  expect(color!.wheels!.shadows.strength).toBeCloseTo(50, -1); expect(color!.wheels!.shadows.hue % 360).toBeLessThan(5);

  await panel.getByRole('button', { name: '保存预设' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('我的暖绿'); await page.keyboard.press('Enter');
  await panel.getByRole('button', { name: '应用全部' }).click();
  expect((await clip<'image'>(app, second!.clipId as string)).color).toEqual(color);
  await panel.getByRole('button', { name: '重置', exact: true }).last().click();
  expect((await clip<'image'>(app, id)).color).toBeNull();
  // 面板中的预设：套用到选中片段（LUT 属于草稿素材，不随预设保存）
  await page.getByRole('tab', { name: '调节' }).first().click();
  await page.getByRole('button', { name: '我的暖绿', exact: true }).dblclick();
  expect((await clip<'image'>(app, id)).color).toEqual({ ...color, lut: null });
});

test('动画、转场、背景、声音', async ({ app, page }, info) => {
  await app.newProject({ ratio: '16:9' });
  const [video, portrait] = await app.importFixtures('counter.mp4', 'portrait.mp4');
  const [a, b] = await app.run(call('add_clip', { assetId: video! }), call('add_clip', { assetId: portrait! })), id = a!.clipId as string, second = b!.clipId as string;
  await select(app, id); await tab(page, '动画');
  const panel = inspector(page);
  await panel.locator('[data-tile="anim_fade_in"]').click();
  expect((await clip<'video'>(app, id)).animations.in).toMatchObject({ resourceId: 'anim_fade_in', durationMs: 500 });
  await slide(panel.getByRole('slider', { name: '动画时长' }), 0.5);
  expect((await clip<'video'>(app, id)).animations.in!.durationMs).toBeGreaterThan(1500);
  await page.evaluate(() => window.opencut.services().media.player.pause());

  await app.run(call('add_transition', { clipIds: [id], resourceId: 'transition_dissolve' }));
  await page.evaluate((c) => window.opencut.stores.editor.setState({ selectedTransition: c, selectedClipIds: [] }), id);
  await expect(panel.getByText('转场参数')).toBeVisible();
  await panel.getByLabel('时长数值').fill('1.2'); await page.keyboard.press('Enter');
  expect((await clip<'video'>(app, id)).transition!.durationMs).toBe(1200);
  await app.screenshot(info.outputPath('transition.png'));
  await panel.getByRole('button', { name: '删除' }).click();
  expect((await clip<'video'>(app, id)).transition).toBeNull();

  await select(app, second); await app.seek(7000); await tab(page, '画面');
  await panel.getByRole('radio', { name: '背景' }).click();
  await panel.getByRole('button', { name: '背景色 #ffffff' }).click();
  expect((await clip<'video'>(app, second)).background).toEqual({ type: 'color', color: '#ffffff' });
  await expect.poll(async () => (await app.pixel(0.05, 0.5))[0]).toBeGreaterThan(240);
  await panel.getByRole('radio', { name: '模糊' }).click(); await panel.getByRole('button', { name: '柔和' }).click();
  await panel.getByRole('button', { name: '应用到全部片段' }).click();
  const draft = await app.draft();
  expect(draft.canvas.background).toEqual({ type: 'blur', amount: 0.4 });
  expect((await clip<'video'>(app, second)).background).toBeNull();

  await select(app, id); await tab(page, '音频');
  await panel.getByLabel('音量数值').fill('6'); await page.keyboard.press('Enter');
  expect((await clip<'video'>(app, id)).audio.volume).toBeCloseTo(2, 1);
  await panel.getByRole('radio', { name: '声音效果' }).click();
  await panel.locator('[data-tile="voice_robot"]').click();
  expect((await clip<'video'>(app, id)).audio.voiceEffect!.resourceId).toBe('voice_robot');
  await panel.getByRole('radio', { name: '基本' }).click();
  await panel.getByRole('button', { name: '分离为独立音频片段' }).click();
  expect((await clip<'video'>(app, id)).audioDetached).toBe(true);
  await select(app, id);
  await panel.getByRole('button', { name: '还原音频' }).click();
  expect((await clip<'video'>(app, id)).audioDetached).toBe(false);
  await center(panel);
});
