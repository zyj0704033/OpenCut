import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import { TimelineDriver } from './driver.ts';

// 多人共用的测试机负载很高，时限放宽；只影响等待上限，不影响判断
test.describe.configure({ timeout: 300_000 });

test('移动：吸附与参考线、跨轨、自动建轨、Esc 取消，每次拖动一步历史', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), { a, b, text } = await t.basic();
  const textTrack = (await t.clip(text)).trackId, steps = await t.steps();

  // 拖到第一段结尾（2000ms）附近自动吸附并出现参考线；预览期间不进历史
  const from = await t.at(text), px = await t.px();
  await t.drag(from, { x: from.x + 1500 * px + 4, y: from.y }, { hold: async () => {
    await expect(page.getByTestId('snap-line')).toBeVisible();
    expect((await t.shown()).tracks.flatMap((x) => x.clips).find((c) => c.id === text)!.startMs).toBe(2000);
    expect((await t.clip(text)).startMs).toBe(500);
  } });
  expect(await t.clip(text)).toMatchObject({ startMs: 2000, durationMs: 1000, trackId: textTrack });
  expect(await t.steps()).toBe(steps + 1);
  await expect(page.getByTestId('snap-line')).toHaveCount(0);

  // 关闭吸附后按实际位置落下
  await page.keyboard.press('n');
  const second = await t.at(text);
  await t.drag(second, { x: second.x - 5, y: second.y });
  expect((await t.clip(text)).startMs).toBeGreaterThan(1850);
  expect((await t.clip(text)).startMs).toBeLessThan(2000);
  await page.keyboard.press('n');

  // Esc 取消
  const before = await t.clip(text), start = await t.at(text);
  await page.mouse.move(start.x, start.y); await page.mouse.down(); await page.mouse.move(start.x + 90, start.y, { steps: 4 }); await t.settle();
  await page.keyboard.press('Escape'); await page.mouse.up();
  expect(await t.clip(text)).toEqual(before);
  await expect(page.getByTestId('timeline-bubble')).toHaveCount(0);

  // 主轨片段拖到最上方：自动新建画中画轨，主轨补位
  const top = (await t.tracksBox()).top, middle = await t.at(b);
  await t.drag(middle, { x: middle.x, y: top - 12 }, { hold: async () => { await expect(page.getByTestId('insert-line')).toBeVisible(); await expect(page.getByTestId('drag-ghost').locator('[data-floating]')).toBeVisible(); } });
  const moved = await t.clip(b), tracks = await t.tracks();
  expect(tracks[tracks.length - 1]!.id).toBe(moved.trackId);
  expect(tracks[tracks.length - 1]).toMatchObject({ type: 'video', main: false });
  expect((await t.main()).clips.map((c) => c.startMs)).toEqual([0, 2000]);

  // 再拖回主轨第一段之前
  const back = await t.at(b), first = await t.at(a, 0.2);
  await t.drag(back, first);
  expect((await t.order())[0]).toBe(b);
  expect((await t.tracks()).some((x) => x.id === moved.trackId), '清空的轨道自动移除').toBe(false);
});

test('主轨磁吸：拖动换序时让位，指针不动时不来回跳', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), { a, b, c } = await t.basic();
  const from = await t.at(a), to = await t.at(b, 0.8);
  await t.drag(from, to, { hold: async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 6; i++) { await page.mouse.move(to.x + (i % 2), to.y); await t.settle(); seen.add((await t.shown()).tracks.find((x) => x.main)!.clips.map((x) => x.id).join()); }
    expect([...seen]).toEqual([[b, a, c].join()]);
  } });
  expect(await t.order()).toEqual([b, a, c]);
  expect((await t.main()).clips.map((x) => x.startMs)).toEqual([0, 3000, 5000]);
  // 关闭磁吸后可以留出空隙
  await page.keyboard.press('p');
  const last = await t.at(c);
  await t.drag(last, { x: last.x + 120, y: last.y });
  expect((await t.clip(c)).startMs).toBeGreaterThan(6800);
  await page.keyboard.press('Control+KeyZ'); await page.keyboard.press('Control+KeyZ'); await page.keyboard.press('Control+KeyZ');
  expect(await t.order()).toEqual([a, b, c]);
});

test('裁剪：实时预览、素材边界、磁吸补位、左右边缘', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), [video] = await app.importFixtures('counter.mp4');
  const [a, b] = await t.add(call('add_clip', { assetId: video!, sourceStartMs: 1000, sourceEndMs: 4000 }), call('add_clip', { assetId: video!, sourceStartMs: 0, sourceEndMs: 2000 }));
  const px = await t.px(), edge = async (id: string, side: 'start' | 'end') => { await page.locator(`[data-clip="${id}"]`).hover(); const e = (await page.locator(`[data-clip="${id}"] [data-part=${side}]`).boundingBox())!; return { x: e.x + e.width / 2, y: e.y + e.height / 2 }; };

  const right = await edge(a!, 'end');
  await t.drag(right, { x: right.x - 1000 * px, y: right.y }, { hold: async () => {
    expect((await t.shown()).tracks[0]!.clips[1]!.startMs, '后一段实时跟随').toBeLessThan(2200);
    await expect(page.getByTestId('timeline-bubble')).toContainText('2.0s');
  } });
  expect(await t.clip(a!)).toMatchObject({ startMs: 0, durationMs: 2000, source: { startMs: 1000, durationMs: 2000 } });
  expect((await t.clip(b!)).startMs).toBe(2000);

  // 向右拉过素材结尾：停在素材末端并提示
  const again = await edge(a!, 'end');
  await t.drag(again, { x: again.x + 6000 * px, y: again.y }, { hold: () => expect(page.getByTestId('timeline-bubble')).toContainText('已到尽头') });
  expect(await t.clip(a!)).toMatchObject({ durationMs: 5000, source: { startMs: 1000, durationMs: 5000 } });

  // 左边缘：拖动中其他片段不动、边缘跟手，松手后补位
  const left = await edge(a!, 'start'), nextBefore = (await page.locator(`[data-clip="${b}"]`).boundingBox())!.x;
  await t.drag(left, { x: left.x + 1000 * px, y: left.y }, { hold: async () => {
    expect((await page.locator(`[data-clip="${b}"]`).boundingBox())!.x).toBeCloseTo(nextBefore, 0);
    expect(Math.abs((await page.locator(`[data-clip="${a}"]`).boundingBox())!.x - (left.x + 1000 * px))).toBeLessThan(8);
  } });
  expect(await t.clip(a!)).toMatchObject({ startMs: 0, durationMs: 4000, source: { startMs: 2000, durationMs: 4000 } });
  await expect.poll(async () => (await page.locator(`[data-clip="${b}"]`).boundingBox())!.x).toBeLessThan(nextBefore - 900 * px);
  // 画面随之改变：0ms 处是素材 2000ms = 第 60 帧
  await app.seek(0);
  expect(await app.frameNumber()).toBe(60);
});

test('键盘剪辑：分割、左右裁剪、删除、停用、复制、撤销', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), { a, b, text } = await t.basic();
  await app.seek(1000);
  await page.keyboard.press('Control+KeyB');
  expect((await t.main()).clips.map((c) => c.durationMs), '没有选中时切主轨').toEqual([1000, 1000, 3000, 1500]);
  await page.keyboard.press('Control+KeyZ');
  await page.locator(`[data-clip="${text}"]`).click();
  await page.keyboard.press('Control+KeyB');
  expect((await t.main()).clips).toHaveLength(3);
  expect((await t.tracks()).find((x) => x.type === 'text')!.clips.map((c) => [c.startMs, c.durationMs])).toEqual([[500, 500], [1000, 500]]);
  await page.keyboard.press('Control+KeyZ'); await page.keyboard.press('Escape');

  await page.keyboard.press('Control+Shift+KeyB');
  expect((await t.tracks()).flatMap((x) => x.clips)).toHaveLength(6);
  await page.keyboard.press('Control+KeyZ');

  await page.keyboard.press('q');
  expect(await t.clip(a)).toMatchObject({ startMs: 0, durationMs: 1000 });
  expect(await t.time(), '播放头跟到剪切处').toBe(0);
  await app.seek(2000); await page.keyboard.press('w');
  expect(await t.clip(b)).toMatchObject({ startMs: 1000, durationMs: 1000 });

  await page.locator(`[data-clip="${b}"]`).click();
  await page.keyboard.press('v');
  expect((await t.clip(b)).disabled).toBe(true);
  await page.keyboard.press('v');
  expect((await t.clip(b)).disabled).toBe(false);
  await page.keyboard.press('Control+KeyC'); await page.keyboard.press('Control+KeyV');
  expect((await t.main()).clips).toHaveLength(4);
  await page.keyboard.press('Delete');
  expect((await t.main()).clips).toHaveLength(3);

  // 上下方向键在剪切点之间跳转
  await app.seek(0); await page.keyboard.press('ArrowDown'); const first = await t.time(); await page.keyboard.press('ArrowDown');
  expect(await t.time()).toBeGreaterThan(first);
  await page.keyboard.press('ArrowUp');
  expect(await t.time()).toBe(first);
});

test('选择：框选、Ctrl 多选、点空白定位；Alt 拖动复制；编组一起移动', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), { a, b, c, text } = await t.basic();
  const box = await t.tracksBox();
  await t.drag({ x: await t.x(2600), y: box.bottom + 12 }, { x: await t.x(1200), y: box.top + 4 }, { hold: () => expect(page.getByTestId('marquee')).toBeVisible() });
  expect((await t.selected()).sort()).toEqual([a, b, text].sort());
  await page.locator(`[data-clip="${b}"]`).click({ modifiers: ['Control'] });
  expect((await t.selected()).sort()).toEqual([a, text].sort());
  await page.locator(`[data-clip="${a}"]`).click();
  expect(await t.selected()).toEqual([a]);
  await page.mouse.click(await t.x(1500), box.bottom + 12);
  expect(await t.selected()).toEqual([]);
  expect(Math.abs(await t.time() - 1500)).toBeLessThan(40);

  // Alt 拖动：原片段不动，副本落在目标处并被选中
  await page.keyboard.down('Alt');
  const from = await t.at(text);
  await t.drag(from, { x: from.x + 2000 * await t.px(), y: from.y });
  await page.keyboard.up('Alt');
  const texts = (await t.tracks()).filter((x) => x.type === 'text').flatMap((x) => x.clips);
  expect(texts).toHaveLength(2);
  expect(texts[0]).toMatchObject({ id: text, startMs: 500 });
  expect(await t.selected()).toEqual([texts[1]!.id]);

  // 编组后点一个选中全部，拖动一起走
  await page.locator(`[data-clip="${text}"]`).click(); await page.locator(`[data-clip="${texts[1]!.id}"]`).click({ modifiers: ['Control'] });
  await page.keyboard.press('Control+KeyG'); await page.keyboard.press('Escape');
  await page.locator(`[data-clip="${text}"]`).click();
  expect(await t.selected()).toHaveLength(2);
  const gap = texts[1]!.startMs - 500, start = await t.at(text);
  await t.drag(start, { x: start.x + 400 * await t.px(), y: start.y });
  const after = (await t.tracks()).filter((x) => x.type === 'text').flatMap((x) => x.clips);
  expect(after[0]!.startMs).toBeGreaterThan(700);
  expect(after[1]!.startMs - after[0]!.startMs).toBe(gap);
  expect(await t.order()).toEqual([a, b, c]);
});

test('分割工具：点哪里切哪里', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), { b } = await t.basic();
  await page.keyboard.press('b');
  const { x, y } = { x: await t.x(3500), y: await t.y((await t.main()).id) };
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
  expect((await t.main()).clips).toHaveLength(4);
  expect(Math.abs((await t.clip(b)).durationMs - 1500)).toBeLessThan(40);
  await page.keyboard.press('a');
  await page.mouse.click(x - 30, y);
  expect((await t.main()).clips).toHaveLength(4);
  expect(await t.selected()).toEqual([b]);
});
