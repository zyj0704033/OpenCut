import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import { TimelineDriver } from './driver.ts';

// 多人共用的测试机负载很高，时限放宽；只影响等待上限，不影响判断
test.describe.configure({ timeout: 300_000 });

test('从面板拖入：主轨插入预览、放到新轨道、离开即还原', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), { a, b, c, photo } = await t.basic(), steps = await t.steps();
  await page.getByRole('tab', { name: '媒体' }).click();
  const card = page.locator(`[data-asset="${photo}"]`), box = (await card.boundingBox())!, y = await t.y((await t.main()).id);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + 60, { steps: 4 });
  await page.mouse.move(await t.x(2100), y, { steps: 6 });
  await expect(page.locator('[data-clip][data-state=new]')).toHaveCount(1);
  expect((await t.shown()).tracks.find((x) => x.main)!.clips.map((x) => x.id).filter((id) => ![a, b, c].includes(id))).toHaveLength(1);
  expect(await t.steps()).toBe(steps);
  // 移出时间线：预览消失
  await page.mouse.move(700, 300, { steps: 5 });
  await expect(page.locator('[data-clip][data-state=new]')).toHaveCount(0);
  expect((await t.shown()).tracks.find((x) => x.main)!.clips).toHaveLength(3);
  await page.mouse.move(await t.x(2100), y, { steps: 6 });
  await expect(page.locator('[data-clip][data-state=new]')).toHaveCount(1);
  await page.mouse.up();
  await expect.poll(async () => (await t.order()).length).toBe(4);
  expect((await t.order()).indexOf(a)).toBe(0);
  expect((await t.order()).indexOf(b)).toBe(2);
  expect(await t.steps()).toBe(steps + 1);

  // 拖到最上方：新建画中画轨
  const top = (await t.tracksBox()).top;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + 60, { steps: 4 }); await page.mouse.move(await t.x(1000), top - 12, { steps: 6 });
  await expect(page.getByTestId('insert-line')).toBeVisible();
  await page.mouse.up();
  await expect.poll(async () => (await t.tracks()).filter((x) => x.type === 'video').length).toBe(2);
  const overlay = (await t.tracks()).find((x) => x.type === 'video' && !x.main)!;
  expect(Math.abs(overlay.clips[0]!.startMs - 1000)).toBeLessThan(140);
});

test('转场：拖拽添加、拉伸时长、删除', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), { a, b } = await t.basic();
  await page.getByRole('tab', { name: '转场' }).click();
  const card = page.locator('.ui-card').first(), box = (await card.boundingBox())!, y = await t.y((await t.main()).id);
  await page.mouse.move(box.x + 30, box.y + 30); await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 60, { steps: 4 }); await page.mouse.move(await t.x(4800), y, { steps: 6 });
  await expect(page.locator(`[data-clip="${b}"][data-state=target]`)).toBeVisible();
  await page.mouse.up();
  const mark = page.locator(`[data-transition="${b}"]`);
  await expect(mark).toBeVisible();
  const before = (await t.clip(b)) as { transition?: { durationMs: number } };
  const end = (await mark.locator('[data-part=transitionEnd]').boundingBox())!, px = await t.px();
  await t.drag({ x: end.x + 3, y: end.y + 8 }, { x: end.x + 3 + 200 * px, y: end.y + 8 });
  const after = (await t.clip(b)) as { transition?: { durationMs: number } };
  expect(Math.abs(after.transition!.durationMs - before.transition!.durationMs - 400)).toBeLessThan(60);
  await mark.click();
  await page.keyboard.press('Delete');
  await expect(mark).toHaveCount(0);
  // 右键菜单同样可加
  await page.locator(`[data-clip="${a}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '在片段后加转场' }).click();
  await expect(page.locator(`[data-transition="${a}"]`)).toBeVisible();
});

test('音频：波形、音量线、淡入淡出、节拍点与吸附', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app); await t.detachPreview();
  const [music] = await app.importFixtures('beat-120bpm.wav');
  const [id] = await t.add(call('add_clip', { assetId: music!, atMs: 0 })), clip = page.locator(`[data-clip="${id}"]`);
  // 波形画出来了
  await expect.poll(() => clip.locator('canvas').evaluate((c) => { const d = (c as HTMLCanvasElement).getContext('2d')!.getImageData(0, 20, (c as HTMLCanvasElement).width, 20).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; })).toBeGreaterThan(500);
  const volume = async () => ((await t.clip(id!)) as { audio?: { volume: number; fadeInMs: number; fadeOutMs: number } }).audio!;
  const box = (await clip.boundingBox())!, line = box.y + 18 + (48 - 18) * (1 - 0.68);
  await page.mouse.move(box.x + 300, line);
  await expect(clip).toHaveCSS('cursor', 'ns-resize');
  await t.drag({ x: box.x + 300, y: line }, { x: box.x + 300, y: line + 10 }, { hold: () => expect(page.getByTestId('timeline-bubble')).toContainText('dB') });
  expect((await volume()).volume).toBeLessThan(0.6);
  expect((await volume()).volume).toBeGreaterThan(0.1);
  // 淡入手柄
  const fade = (await clip.locator('[data-part=fadeIn]').boundingBox())!;
  await t.drag({ x: fade.x + 5, y: fade.y + 5 }, { x: fade.x + 5 + 1000 * await t.px(), y: fade.y + 5 });
  expect(Math.abs((await volume()).fadeInMs - 1000)).toBeLessThan(60);
  // 自动踩点：120 BPM = 每 500ms 一拍
  await clip.click({ button: 'right', position: { x: 200, y: 8 } });
  await page.getByRole('menuitem', { name: '自动踩点' }).click();
  await expect(clip.getByTestId('beats')).toBeVisible();
  const beats = ((await t.clip(id!)) as { beatsMs?: number[] }).beatsMs!, gaps = beats.slice(1).map((v, i) => v - beats[i]!);
  expect(beats.length).toBeGreaterThan(10);
  expect(gaps.reduce((x, y) => x + y, 0) / gaps.length).toBeGreaterThan(490);
  expect(gaps.reduce((x, y) => x + y, 0) / gaps.length).toBeLessThan(510);
  // 文字拖动时吸到节拍
  const [text] = await t.add(call('add_text', { content: '踩点', atMs: 3200, durationMs: 700 }));
  const from = await t.at(text!), target = beats.find((b) => b > 4300)!;
  await t.drag(from, { x: from.x + (target - 3200) * await t.px() + 5, y: from.y });
  expect(Math.abs((await t.clip(text!)).startMs - target)).toBeLessThan(35);
});

test('关键帧：点选定位、拖动、缓动、删除', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), { b } = await t.basic();
  await app.run(call('add_keyframes', { clipId: b, keyframes: [{ path: 'transform.scale', timeMs: 500, value: 1 }, { path: 'opacity', timeMs: 500, value: 1 }, { path: 'transform.scale', timeMs: 2000, value: 2 }] }));
  await page.locator(`[data-clip="${b}"]`).click({ position: { x: 90, y: 8 } });
  const keys = page.locator(`[data-clip="${b}"] [data-part=key]`);
  await expect(keys).toHaveCount(2);
  await keys.first().click();
  expect(await t.time()).toBe(2500);
  const k = (await keys.first().boundingBox())!, px = await t.px();
  await t.drag({ x: k.x + k.width / 2, y: k.y + k.height / 2 }, { x: k.x + k.width / 2 + 600 * px, y: k.y + k.height / 2 });
  const frames = (await t.clip(b)).keyframes;
  expect(Math.abs(frames['transform.scale']![0]!.timeMs - 1100)).toBeLessThan(60);
  expect(frames.opacity![0]!.timeMs, '同一时刻的关键帧一起移动').toBe(frames['transform.scale']![0]!.timeMs);
  await keys.first().click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: '缓入缓出' }).click();
  expect((await t.clip(b)).keyframes['transform.scale']![0]!.easing).toBe('easeInOut');
  await keys.last().click();
  await page.keyboard.press('Delete');
  await expect(keys).toHaveCount(1);
  expect((await t.main()).clips, '只删关键帧，不删片段').toHaveLength(3);
});

test('轨道头、复合片段、标记', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), { a, b, c, text } = await t.basic();
  const head = page.locator(`[data-head="${(await t.clip(text)).trackId}"]`);
  await head.getByRole('button', { name: '锁定轨道' }).click();
  const from = await t.at(text), locked = await t.clip(text);
  await t.drag(from, { x: from.x + 100, y: from.y });
  expect((await t.clip(text)).startMs, '锁定后拖不动').toBe(locked.startMs);
  await head.getByRole('button', { name: '解锁轨道' }).click();
  await head.getByRole('button', { name: '隐藏轨道' }).click();
  expect((await t.tracks()).find((x) => x.type === 'text')!.hidden).toBe(true);
  await head.getByRole('button', { name: '显示轨道' }).click();

  // 新建复合片段 → 双击进入 → 内部可编辑 → 返回
  await page.locator(`[data-clip="${b}"]`).click(); await page.locator(`[data-clip="${c}"]`).click({ modifiers: ['Control'] });
  await page.keyboard.press('Alt+KeyG');
  const compound = (await t.main()).clips[1]!;
  expect(compound).toMatchObject({ type: 'compound', startMs: 2000, durationMs: 4500 });
  await page.locator(`[data-clip="${compound.id}"]`).dblclick();
  await expect(page.getByRole('navigation', { name: '复合片段层级' })).toBeVisible();
  await expect(page.locator('[data-clip]')).toHaveCount(2);
  await app.seek(1000);
  await page.keyboard.press('Control+KeyB');
  await expect(page.locator('[data-clip]')).toHaveCount(3);
  await page.getByRole('button', { name: '主时间线' }).click();
  await expect(page.locator('[data-clip]')).toHaveCount(3);
  await page.locator(`[data-clip="${compound.id}"]`).click();
  await page.keyboard.press('Alt+Shift+KeyG');
  await expect(page.locator('[data-clip]')).toHaveCount(5);
  expect((await t.order())[0]).toBe(a);

  // 标记：添加、改名、拖动、删除
  await app.seek(1000); await page.keyboard.press('Escape'); await page.keyboard.press('m');
  const flag = page.locator('[data-marker]');
  await expect(flag).toHaveCount(1);
  await flag.dblclick({ position: { x: 5, y: 6 } });
  await page.getByLabel('标记名称').fill('高潮'); await page.keyboard.press('Enter');
  await expect(flag).toContainText('高潮');
  const m = (await flag.boundingBox())!;
  await t.drag({ x: m.x + 5, y: m.y + 6 }, { x: m.x + 5 + 500 * await t.px(), y: m.y + 6 });
  expect(Math.abs((await app.draft()).markers[0]!.timeMs - 1500)).toBeLessThan(40);
  await flag.click({ button: 'right', position: { x: 5, y: 6 } });
  await page.getByRole('menuitem', { name: '删除标记' }).click();
  await expect(flag).toHaveCount(0);
});

test('缩放与定位：滚轮以指针为锚、适应窗口、标尺拖动、悬停预览', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app); await t.basic();
  const x = await t.x(4000), y = await t.y((await t.main()).id);
  await page.mouse.move(x, y);
  await page.keyboard.down('Control');
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -100); await t.settle(); }
  await page.keyboard.up('Control');
  expect(await t.px()).toBeGreaterThan(0.12);
  expect(Math.abs(await t.x(4000) - x), '指针下的时刻保持不动').toBeLessThan(3);
  expect(await page.evaluate(() => window.devicePixelRatio)).toBe(1);
  await page.keyboard.press('Shift+KeyZ'); await t.settle();
  const last = (await page.locator('[data-main] [data-clip]').last().boundingBox())!, view = (await page.getByTestId('timeline').boundingBox())!;
  expect(last.x + last.width).toBeLessThan(view.x + view.width);
  expect(last.x + last.width).toBeGreaterThan(view.x + view.width * 0.85);

  const ruler = (await page.getByTestId('timeline-ruler').boundingBox())!;
  await page.mouse.click(await t.x(3000), ruler.y + 10);
  expect(Math.abs(await t.time() - 3000)).toBeLessThan(40);
  await t.drag({ x: await t.x(3000), y: ruler.y + 10 }, { x: await t.x(5000) - 2, y: ruler.y + 10 });
  expect(await t.time(), '播放头吸附到剪切点').toBe(5000);

  // 悬停预览不改变播放头
  await page.mouse.move(await t.x(1000), y);
  await expect(page.getByTestId('timeline-bubble')).toContainText('00:00:01');
  expect(await t.time()).toBe(5000);
  // 画面在播放器中临时切到悬停处，移开后恢复
  expect(await page.evaluate(() => window.opencut.stores.playback.getState().scrubMs)).toBeGreaterThan(900);
  await page.mouse.move(700, 200);
  expect(await page.evaluate(() => window.opencut.stores.playback.getState().scrubMs)).toBeNull();
  await page.mouse.move(await t.x(1000), y);
  // 缩放移除了指针下的片段后，移到别处仍会收起
  await t.setZoom(1200); await page.mouse.move(700, 200);
  await expect(page.getByTestId('timeline-bubble')).toHaveCount(0);
  await page.keyboard.press('Shift+KeyZ'); await t.settle();
  await page.keyboard.press('s');
  await page.mouse.move(await t.x(1200), y);
  await expect(page.getByTestId('timeline-bubble')).toHaveCount(0);
});

test('大草稿：1200 个片段只渲染可见部分，拖动与缩放保持流畅', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), [photo] = await app.importFixtures('photo.jpg');
  await page.evaluate((assetId) => {
    const calls = [];
    for (let i = 0; i < 600; i++) calls.push({ name: 'add_clip', params: { assetId, durationMs: 1000 } });
    for (let i = 0; i < 600; i += 200) window.opencut.run(calls.slice(i, i + 200));
    window.opencut.run([{ name: 'add_captions', params: { captions: Array.from({ length: 600 }, (_, i) => ({ text: `第 ${i} 句字幕`, startMs: i * 1000, endMs: i * 1000 + 900 })) } }]);
  }, photo!);
  expect((await t.tracks()).flatMap((x) => x.clips)).toHaveLength(1200);
  await t.setZoom(60); await t.settle();
  expect(await page.locator('[data-clip]').count()).toBeLessThan(120);
  const from = await t.at((await t.order())[3]!);
  // 用 CPU 时间而非帧率衡量：测试机没有显卡
  const cost = await page.evaluate(() => { const w = window as unknown as { __cost: number[] }; w.__cost = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__cost.push(e.duration); }).observe({ entryTypes: ['longtask'] }); return 0; });
  expect(cost).toBe(0);
  await t.drag(from, { x: from.x + 250, y: from.y }, { steps: 20 });
  await page.evaluate(() => window.opencut.runAction('timeline.fit')); await t.settle();
  expect((await t.main()).clips.length).toBe(600);
  const long = await page.evaluate(() => (window as unknown as { __cost: number[] }).__cost);
  console.log(`长任务 ${long.length} 个，最长 ${Math.max(0, ...long).toFixed(0)}ms`);
  expect(Math.max(0, ...long)).toBeLessThan(1500);
});
