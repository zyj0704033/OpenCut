import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import { TimelineDriver } from './driver.ts';

// 多人共用的测试机负载很高，时限放宽；只影响等待上限，不影响判断
test.describe.configure({ timeout: 300_000 });

test('联动与声音：分离音频一起裁剪、解除联动、停用间隙、粘贴属性', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), [video, photo] = await app.importFixtures('counter.mp4', 'photo.jpg');
  const [a, b] = await t.add(call('add_clip', { assetId: video!, sourceStartMs: 1000, sourceEndMs: 4000 }), call('add_clip', { assetId: photo!, durationMs: 2000 }));
  await page.locator(`[data-clip="${a}"]`).click();
  await page.keyboard.press('Control+Shift+KeyS');
  const audio = (await t.tracks()).find((x) => x.type === 'audio')!.clips[0]!;
  expect(audio).toMatchObject({ startMs: 0, durationMs: 3000 });
  // 建立联动后，裁视频右边缘，声音跟着裁
  await page.locator(`[data-clip="${a}"]`).click(); await page.locator(`[data-clip="${audio.id}"]`).click({ modifiers: ['Control'], position: { x: 60, y: 8 } });
  await page.locator(`[data-clip="${a}"]`).click({ button: 'right' }); await page.getByRole('menuitem', { name: '联动所选片段' }).click();
  await page.locator(`[data-clip="${a}"]`).click();
  const edge = (await page.locator(`[data-clip="${a}"] [data-part=end]`).boundingBox())!, px = await t.px();
  await t.drag({ x: edge.x + 4, y: edge.y + 20 }, { x: edge.x + 4 - 1000 * px, y: edge.y + 20 });
  const cut = (await t.clip(a!)).durationMs;
  expect(cut).toBeLessThan(2200);
  expect((await t.clip(audio.id)).durationMs).toBe(cut);
  await page.locator(`[data-clip="${a}"]`).click({ button: 'right' }); await page.getByRole('menuitem', { name: '取消联动' }).click();
  expect((await t.clip(audio.id)).linkId).toBeNull();

  // 非磁吸轨道：右键删除间隙
  const x1 = (await t.add(call('add_text', { content: '一', atMs: 0, durationMs: 1000 })))[0]!, track = (await t.clip(x1)).trackId;
  const x2 = (await t.add(call('add_text', { content: '二', atMs: 2500, durationMs: 1000, trackId: track })))[0]!;
  await page.mouse.click(await t.x(1800), await t.y(track), { button: 'right' });
  await page.getByRole('menuitem', { name: '删除此处间隙' }).click();
  expect((await t.clip(x2)).startMs).toBe(1000);

  // 粘贴属性
  await app.run(call('set_properties', { clipIds: [a!], properties: { 'transform.scale': 0.5, opacity: 0.4 } }));
  await page.locator(`[data-clip="${a}"]`).click(); await page.keyboard.press('Control+KeyC');
  await page.locator(`[data-clip="${b}"]`).click(); await page.keyboard.press('Control+Shift+KeyV');
  await page.getByText('不透明度与混合').click();
  await page.getByRole('button', { name: '应用到 1 个片段' }).click();
  expect(await t.clip(b!)).toMatchObject({ transform: { scale: 0.5 }, opacity: 1 });
});

test('拖入资源：滤镜落在片段上则套用，落在空白处则新建；桌面文件直接入轨', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), { a, b, c } = await t.basic();
  await page.getByRole('tab', { name: '滤镜' }).click();
  const drop = async (x: number, y: number) => {
    const box = (await page.locator('.ui-card').first().boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 30); await page.mouse.down(); await page.mouse.move(box.x + 60, box.y + 60, { steps: 4 });
    await page.mouse.move(x, y, { steps: 6 }); await page.mouse.move(x + 1, y); await t.settle(); await page.mouse.up(); await t.settle();
  };
  await drop(await t.x(3500), await t.y((await t.main()).id));
  expect(await t.clip(b)).toHaveProperty('filter.intensity');
  expect((await t.tracks()).some((x) => x.type === 'filter')).toBe(false);
  await drop(await t.x(1000), (await t.tracksBox()).top - 14);
  const filter = (await t.tracks()).find((x) => x.type === 'filter')!;
  expect(Math.abs(filter.clips[0]!.startMs - 1000)).toBeLessThan(140);

  // 模拟从桌面拖入图片文件
  const before = await t.order(), at = { x: await t.x(100), y: await t.y((await t.main()).id) };
  await page.evaluate(async ({ x, y }) => {
    const c = new OffscreenCanvas(40, 40); c.getContext('2d')!.fillRect(0, 0, 40, 40);
    const data = new DataTransfer(); data.items.add(new File([await c.convertToBlob()], '桌面图片.png', { type: 'image/png' }));
    const el = document.elementFromPoint(x, y)!;
    for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: data }));
  }, at);
  await expect.poll(async () => (await t.order()).length).toBe(4);
  expect((await t.order()).slice(1)).toEqual(before);
  expect(before).toEqual([a, b, c]);
  await expect(page.getByTestId('timeline-bubble')).toHaveCount(0);
});

test('播放跟随、滚动后不抢夺、定位时滚到可见', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app); await t.basic();
  await t.setZoom(700); await t.settle();
  const left = () => page.getByTestId('timeline').evaluate((e) => e.scrollLeft);
  // 向右跳到最后：自动滚过去
  await page.keyboard.press('End'); await t.settle();
  expect(await left()).toBeGreaterThan(2000);
  await page.keyboard.press('Home'); await t.settle();
  expect(await left()).toBeLessThan(20);
  await app.seek(1200);
  await page.keyboard.press('Space');
  await expect.poll(left, { timeout: 40_000 }).toBeGreaterThan(300);
  // 播放中主动滚走，播放头离开视野后不再跟随
  await page.getByTestId('timeline').evaluate((e) => { e.scrollLeft = 0; });
  await page.waitForTimeout(700);
  expect(await left(), '仍停在用户滚到的位置').toBe(0);
  await page.evaluate(() => window.opencut.services().media.player.pause());
});

test('随机操作：反复拖动、裁剪、撤销后草稿始终合法且界面无错误', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), { photo } = await t.basic();
  await app.run(call('add_clip', { assetId: photo, trackId: 'overlay', atMs: 1000, durationMs: 1500 }), call('add_sticker', { resourceId: 'sticker_star', atMs: 2500 }), call('add_adjustment_clip', { atMs: 500 }));
  let seed = 20240607;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const area = (await page.getByTestId('timeline').boundingBox())!;
  for (let i = 0; i < 16; i++) {
    const clips = await page.locator('[data-clip]').all(), box = (await clips[random(clips.length)]!.boundingBox())!;
    const edge = [0.5, 0.5, 0.02, 0.98][random(4)]!, from = { x: box.x + box.width * edge, y: box.y + box.height * 0.6 };
    if (from.x < area.x + 130 || from.x > area.x + area.width - 5 || from.y < area.y + 28 || from.y > area.y + area.height - 5) continue;
    await t.drag(from, { x: area.x + 130 + random(900), y: area.y + 30 + random(Math.floor(area.height) - 40) }, { steps: 2 });
    if (random(5) === 0) await page.keyboard.press('Control+KeyZ');
    const state = await page.evaluate(() => ({ previewing: window.opencut.stores.editor.getState().previewing, ids: window.opencut.draft().tracks.flatMap((x) => x.clips.map((c) => c.id)).sort() }));
    expect(state.previewing).toBe(false);
    expect((await page.locator('[data-clip]').evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.clip!))).sort(), '界面与草稿一致').toEqual(state.ids);
  }
  expect((await t.tracks()).flatMap((x) => x.clips).length).toBeGreaterThanOrEqual(6);
});
