import { call } from '@opencut/core';
import { expect, expectColor, test } from '../../support/app.ts';
import { TimelineDriver } from '../timeline/driver.ts';
import { canvasPoint, clip, inspector, select } from './helpers.ts';

test.use({ actionTimeout: 20_000, launchOptions: async ({ launchOptions }, use) => use({ ...launchOptions, args: [...(launchOptions.args ?? []), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }) });

test('连点「+」按点击顺序排列；片尾停在最后一帧；裁剪时播放器显示裁到的画面', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app);
  await app.importFixtures('counter.mp4', 'photo.jpg', 'portrait.mp4');
  for (const name of ['counter.mp4', 'photo.jpg', 'portrait.mp4']) { const card = page.getByRole('option', { name }); await card.hover(); await card.getByRole('button', { name: `添加${name}` }).click(); }
  const d = await app.draft();
  expect((await t.main()).clips.map((c) => ('assetId' in c ? d.assets[c.assetId]!.name : ''))).toEqual(['counter.mp4', 'photo.jpg', 'portrait.mp4']);

  const [first, ...rest] = await t.order();
  await app.run(call('delete_clips', { clipIds: rest }));
  const { durationMs } = await t.clip(first!);
  await app.seek(durationMs);
  expect(await page.evaluate(() => window.opencut.stores.playback.getState().timeMs)).toBe(durationMs);
  const last = await app.frameNumber();
  expect(last).toBeGreaterThan(durationMs / 1000 * 30 - 3);

  await app.seek(500);
  await select(app, first!);
  const edge = await t.at(first!, 1);
  await t.drag({ x: edge.x - 3, y: edge.y }, { x: await t.x(1000), y: edge.y }, { hold: async () => {
    const end = (await t.shown()).tracks.flatMap((x) => x.clips).find((c) => c.id === first)!.durationMs;
    expect(Math.abs(end - 1000)).toBeLessThan(150);
    await expect.poll(() => app.frameNumber()).toBe(Math.round(end * 30 / 1000) - 1);
  } });
  // 松手后画面回到播放头
  await expect.poll(() => app.frameNumber()).toBe(15);
});

test('替换片段：右键选素材，效果与时长不变；按住 Alt 拖入直接替换', async ({ app, page }, info) => {
  await app.newProject();
  const t = new TimelineDriver(app), [a, b] = await app.importFixtures('counter.mp4', 'photo.jpg');
  const [id, next] = await t.add(call('add_clip', { assetId: a!, durationMs: 2000 }), call('add_clip', { assetId: a!, durationMs: 1000 }));
  await app.run(call('set_properties', { clipIds: [id!], properties: { 'transform.scale': 0.5, opacity: 0.8 } }));
  await page.locator(`[data-clip="${id}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '替换片段…' }).click();
  await app.screenshot(info.outputPath('replace.png'));
  await page.getByRole('dialog').getByRole('option', { name: 'photo.jpg' }).click();
  expect(await clip(app, id!)).toMatchObject({ assetId: b, durationMs: 2000, opacity: 0.8, transform: { scale: 0.5 } });

  const card = page.getByRole('option', { name: 'photo.jpg' }), to = await t.at(next!);
  const from = (await card.boundingBox())!;
  await page.mouse.move(from.x + 30, from.y + 30);
  await page.mouse.down();
  await page.mouse.move(to.x - 5, to.y, { steps: 5 });
  await page.keyboard.down('Alt');
  await page.mouse.move(to.x, to.y, { steps: 3 });
  await app.screenshot(info.outputPath('alt-drag.png'));
  await page.mouse.up(); await page.keyboard.up('Alt');
  await expect.poll(async () => (await t.main()).clips.length).toBe(2);
  expect(await clip(app, next!)).toMatchObject({ assetId: b, durationMs: 1000 });
});

test('加文字后直接打字；带入场动画的文字刚加上就看得见', async ({ app, page }, info) => {
  await app.newProject();
  await page.getByRole('tab', { name: '文本' }).click();
  await page.getByRole('button', { name: '默认文本' }).click();
  await expect(inspector(page).getByLabel('文字内容')).toBeFocused();
  await page.keyboard.type('直接输入');
  const [text] = (await app.draft()).tracks.flatMap((t) => t.clips).filter((c) => c.type === 'text');
  await page.getByTestId('timeline').click({ position: { x: 400, y: 10 } }).catch(() => undefined);
  await expect.poll(async () => (await clip<'text'>(app, text!.id)).text.content).toBe('直接输入');

  await app.run(call('delete_clips', { clipIds: [text!.id] }));
  await app.seek(0);
  await page.evaluate(() => window.opencut.insertItems([{ kind: 'resource', resourceId: 'template_lower_location' }]));
  await app.screenshot(info.outputPath('settled.png'));
  const ink = () => page.evaluate(async () => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="preview-canvas"]')!, g = Object.assign(document.createElement('canvas'), { width: 160, height: 90 }).getContext('2d')!;
    await window.opencut.services().media.player.seek(0);
    g.drawImage(c, 0, 0, 160, 90);
    const d = g.getImageData(0, 0, 160, 90).data; let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! > 200) n++;
    return n;
  });
  expect(await ink()).toBeGreaterThan(20);
});

test('录音：倒计时后边播边录，录好的声音落在开始的位置；放弃则什么都不留', async ({ app, page }, info) => {
  await app.newProject();
  const [a] = await app.importFixtures('counter.mp4');
  await app.run(call('add_clip', { assetId: a! }));
  await app.seek(1000);
  await page.getByRole('toolbar').getByRole('button', { name: '录音' }).click();
  const bar = page.getByRole('group', { name: '录音' });
  await expect(bar.getByRole('button', { name: '开始录音' })).toBeEnabled();
  await app.screenshot(info.outputPath('record-setup.png'));
  await bar.getByRole('button', { name: '开始录音' }).click();
  await expect(bar.getByRole('button', { name: '完成' })).toBeEnabled();
  await page.waitForTimeout(1500);
  await app.screenshot(info.outputPath('record-live.png'));
  await bar.getByRole('button', { name: '完成' }).click();
  await expect(bar).toHaveCount(0);
  const sound = async () => (await app.draft()).tracks.flatMap((t) => t.clips).filter((c) => c.type === 'audio');
  await expect.poll(async () => (await sound()).length).toBe(1);
  const [recorded] = await sound(), d = await app.draft();
  expect(recorded!.startMs).toBe(1000);
  expect(recorded!.durationMs).toBeGreaterThan(1000);
  expect(d.assets[(recorded as { assetId: string }).assetId]).toMatchObject({ name: '录音 1.wav', folder: '录音', type: 'audio' });
  expect(await page.evaluate(() => { const s = window.opencut.stores.playback.getState(); return { muted: s.muted, playing: s.playing }; })).toEqual({ muted: false, playing: false });

  await page.getByRole('toolbar').getByRole('button', { name: '录音' }).click();
  await bar.getByRole('button', { name: '开始录音' }).click();
  await expect(bar.getByRole('button', { name: '完成' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(bar.getByRole('button', { name: '开始录音' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  expect(await sound()).toHaveLength(1);
});

test('字幕：改字后按方向键不丢；拖动一条，整组一起移动', async ({ app, page }) => {
  await app.newProject();
  await app.run(call('add_captions', { captions: [0, 1, 2].map((i) => ({ startMs: i * 1000, endMs: i * 1000 + 900, text: `第${i}句` })) }));
  const list = async () => (await app.draft()).tracks.flatMap((t) => t.clips).filter((c) => c.type === 'text');
  const [first] = await list();
  await select(app, first!.id);
  await inspector(page).getByRole('tab', { name: '字幕' }).click();
  await page.getByLabel(/^字幕 /).first().click();
  await page.keyboard.press('End'); await page.keyboard.type('加长');
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await list()).map((c) => c.text.content)).toEqual(['第0句加长', '第1句', '第2句']);

  await select(app, first!.id);
  await app.seek(300);
  const at = await canvasPoint(page, 0.5, 0.5 + first!.transform.y);
  await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x, at.y - 40, { steps: 4 }); await page.mouse.move(at.x, at.y - 80, { steps: 4 }); await page.mouse.up();
  const ys = (await list()).map((c) => c.transform.y);
  expect(ys[0]).toBeLessThan(first!.transform.y - 0.05);
  expect(new Set(ys.map((y) => y.toFixed(4))).size).toBe(1);
});

test('抠图取色取到的是原片颜色，不受滤镜影响', async ({ app, page }) => {
  await app.newProject();
  const [a] = await app.importFixtures('greenscreen.mp4'), [r] = await app.run(call('add_clip', { assetId: a! }));
  const id = r!.clipId as string;
  await app.seek(500);
  const raw = await app.pixel(0.04, 0.06);
  await app.run(call('set_color', { clipIds: [id], basic: { temperature: 80, brightness: -60 } }), call('set_properties', { clipIds: [id], properties: { opacity: 0.5 } }));
  await select(app, id);
  await inspector(page).getByRole('radio', { name: '抠像' }).click();
  await inspector(page).getByRole('button', { name: '色度抠图' }).click();
  await inspector(page).getByRole('button', { name: '从画面取色' }).click();
  const at = await canvasPoint(page, 0.04, 0.06);
  await page.mouse.click(at.x, at.y);
  const { chromaKey } = await clip<'video'>(app, id);
  const picked = [1, 3, 5].map((i) => parseInt(chromaKey!.color.slice(i, i + 2), 16)) as [number, number, number];
  expectColor(picked, raw, 12);
});
