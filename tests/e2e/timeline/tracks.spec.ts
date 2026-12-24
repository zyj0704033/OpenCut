import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import { TimelineDriver } from './driver.ts';

// 多人共用的测试机负载很高，时限放宽；只影响等待上限，不影响判断
test.describe.configure({ timeout: 300_000 });
test.use({ actionTimeout: 40_000 });

test('视频片段的音量线：拖动、双击加关键帧、上下拖关键帧时间不变、横向拖仍是移动', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app); await t.detachPreview();
  const [video, photo] = await app.importFixtures('counter.mp4', 'photo.jpg');
  const [a, b] = await t.add(call('add_clip', { assetId: video!, sourceStartMs: 0, sourceEndMs: 4000 }), call('add_clip', { assetId: photo!, durationMs: 1500 }));
  const volume = async (id: string) => ((await t.clip(id)) as { audio: { volume: number } }).audio.volume;
  // 从下往上找到音量线：指针变成上下箭头的位置
  const line = async (fx: number) => {
    const box = (await page.locator(`[data-clip="${a}"]`).boundingBox())!, x = box.x + box.width * fx;
    for (let y = box.y + box.height - 2; y > box.y + 20; y -= 2) { await page.mouse.move(x, y); await t.settle(); if (await page.evaluate(([px, py]) => { const e = document.elementFromPoint(px!, py!); return e ? getComputedStyle(e).cursor : ''; }, [x, y]) === 'ns-resize') return { x, y: y - 2 }; }
    throw new Error('没有找到音量线');
  };
  let p = await line(0.4);
  await t.drag(p, { x: p.x, y: p.y + 6 });
  const lowered = await volume(a!);
  expect(lowered).toBeLessThan(0.95); expect(lowered).toBeGreaterThan(0);
  expect((await t.clip(a!)).startMs).toBe(0);
  await page.keyboard.press('Control+KeyZ');
  expect(await volume(a!)).toBe(1);

  p = await line(0.25); await page.mouse.dblclick(p.x, p.y);
  p = await line(0.7); await page.mouse.dblclick(p.x, p.y);
  const keys = async () => (await t.clip(a!)).keyframes['audio.volume']!;
  expect(await keys()).toHaveLength(2);
  const times = (await keys()).map((k) => k.timeMs), dot = (await page.locator(`[data-clip="${a}"] [data-part="key"]`).first().boundingBox())!;
  const from = { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 };
  await t.drag(from, { x: from.x + 2, y: from.y + 7 });
  expect((await keys()).map((k) => k.timeMs)).toEqual(times);
  expect(Number((await keys())[0]!.value)).toBeLessThan(0.95);
  await page.keyboard.press('Control+KeyZ'); await page.keyboard.press('Control+KeyZ'); await page.keyboard.press('Control+KeyZ');

  p = await line(0.5);
  await t.drag(p, { x: p.x + 300, y: p.y + 2 });
  expect(await t.order()).toEqual([b, a]);
  expect(await volume(a!)).toBe(1);
});

test('拖动轨道头换层，主轨不能动；高度可拖、可复位、可整体切换', async ({ app, page }, info) => {
  await app.newProject();
  const t = new TimelineDriver(app), s = await t.basic();
  await t.add(call('add_sticker', { resourceId: 'sticker_star', atMs: 3000 }));
  const heads = () => page.locator('[data-head]').evaluateAll((l) => l.map((e) => (e as HTMLElement).innerText.trim().split('\n')[0]));
  const head = (name: string) => page.locator('[data-head]', { hasText: name });
  const before = await heads();
  expect([...before].sort()).toEqual(['主轨', '文字', '贴纸'].sort());
  const top = before[0]!, second = before[1]!, b = (await head(top).boundingBox())!, from = { x: b.x + 22, y: b.y + b.height / 2 };
  await t.drag(from, { x: from.x, y: from.y + 34 }, { hold: async () => { await app.screenshot(info.outputPath('reorder.png')); } });
  expect(await heads()).toEqual([second, top, '主轨']);
  await page.keyboard.press('Control+KeyZ');
  expect(await heads()).toEqual(before);
  // 拖动途中按 Esc 放弃
  await t.drag(from, { x: from.x, y: from.y + 34 }, { hold: () => page.keyboard.press('Escape') });
  expect(await heads()).toEqual(before);
  const m = (await head('主轨').boundingBox())!;
  await t.drag({ x: m.x + 22, y: m.y + 12 }, { x: m.x + 22, y: m.y - 60 });
  expect(await heads()).toEqual(before);

  // 下边缘跟着指针走
  const text = head('文字'), h0 = (await text.boundingBox())!.height, edge = (await text.locator('[data-part="resize"]').boundingBox())!, at = { x: edge.x + 40, y: edge.y + edge.height / 2 };
  await t.drag(at, { x: at.x, y: at.y + 16 });
  const grown = (await text.boundingBox())!;
  expect(grown.height - h0).toBeGreaterThan(12);
  expect(Math.abs(grown.y + grown.height - (at.y + 16))).toBeLessThan(5);
  const again = (await text.locator('[data-part="resize"]').boundingBox())!;
  await page.mouse.dblclick(again.x + 40, again.y + again.height / 2); await t.settle();
  expect((await text.boundingBox())!.height).toBe(h0);
  await head('主轨').click({ button: 'right', position: { x: 20, y: 12 } }); await page.getByRole('menuitemcheckbox', { name: '宽松' }).click(); await t.settle();
  expect((await text.boundingBox())!.height).toBeGreaterThan(h0);
  expect((await t.clip(s.a)).startMs).toBe(0);
});

test('逐帧精度：任何缩放下片段都贴着指针落在整帧上', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), s = await t.basic();
  // 离开其他片段的边缘，避免吸附影响
  await app.run(call('move_clips', { moves: [{ clipId: s.text, startMs: 300 }] }));
  for (const zoom of [120, 480]) {
    await t.setZoom(zoom); await t.settle();
    const start = (await t.clip(s.text)).startMs, box = (await page.locator(`[data-clip="${s.text}"]`).boundingBox())!, x = box.x + 40, y = box.y + box.height / 2, frame = zoom / 30;
    await page.mouse.move(x, y); await page.mouse.down();
    const frames = zoom === 120 ? 7 : 4, dx = frames * frame;
    await page.mouse.move(x + 8, y); await page.mouse.move(x + dx, y); await t.settle();
    const now = (await page.locator(`[data-clip="${s.text}"]`).boundingBox())!;
    expect(Math.abs(now.x - box.x - dx), `缩放 ${zoom}`).toBeLessThan(1);
    await page.mouse.up(); await t.settle();
    const after = (await t.clip(s.text)).startMs;
    expect(Math.round(((after - start) * 30) / 1000)).toBe(frames);
    expect(Math.abs((after * 30) / 1000 - Math.round((after * 30) / 1000))).toBeLessThan(0.03);
  }
});

test('导入的字体拖到文字上换字体，拖到空白处新建文字', async ({ app, page }) => {
  await app.newProject();
  const t = new TimelineDriver(app), s = await t.basic(), before = (await t.tracks()).length;
  const [font] = await app.importFixtures('../../../apps/web/public/content/fonts/anton/0.woff2');
  const card = async () => { const b = (await page.locator(`[data-asset="${font}"]`).boundingBox())!; return { x: b.x + 30, y: b.y + 25 }; };
  await t.drag(await card(), await t.at(s.text));
  expect(((await t.clip(s.text)) as { text: { style: { fontId: string } } }).text.style.fontId).toBe(font);
  const y = (await page.locator('[data-main] [data-track]').boundingBox())!.y;
  await t.drag(await card(), { x: await t.x(4000), y: y - 60 });
  const texts = (await t.tracks()).flatMap((x) => x.clips).filter((c) => c.type === 'text');
  expect(texts).toHaveLength(2); expect(texts.every((c) => c.text.style.fontId === font)).toBe(true);
  expect((await t.tracks()).length).toBeGreaterThanOrEqual(before);
});
