import { writeFileSync } from 'node:fs';
import { clipEnd, type Draft } from '@opencut/core';
import { expect, test, fixture, type Rgb } from '../support/app.ts';
import { extractAudio, extractFrame, probeFile, rms } from '../support/video.ts';
import { MockModel } from './ai/mock-model.ts';
import { inspector, tab } from './workspace/helpers.ts';

/** 像用户一样从头剪一条片子：全程只用鼠标、键盘和系统文件框，不调用内部接口；最后把成片与预览逐点比较 */
test('完整剪辑一条片子并导出', async ({ app, page }, info) => {
  test.setTimeout(1_500_000);
  let count = 0;
  const shot = (name: string) => app.screenshot(info.outputPath(`${String(++count).padStart(2, '0')}-${name}.png`));
  const panel = (title: string) => page.getByRole('tablist', { name: '资源' }).getByRole('tab', { name: title, exact: true }).click();
  const all = async () => (await app.draft()).tracks.flatMap((t) => t.clips);
  const main = async () => (await app.draft()).tracks.find((t) => t.main)!.clips;
  const nameOf = (d: Draft, assetId: string) => d.assets[assetId]!.name;
  const order = async () => { const d = await app.draft(); return (await main()).map((c) => ('assetId' in c ? nameOf(d, c.assetId) : c.type)); };
  const pick = async (files: string[], open: () => Promise<void>) => { const chooser = page.waitForEvent('filechooser'); await open(); await (await chooser).setFiles(files); };
  const goto = async (time: string) => { await page.getByTestId('current-time').click(); await page.getByLabel('跳转到').fill(time); await page.keyboard.press('Enter'); };
  const add = async (resource: string) => { const card = page.locator(`[role=tabpanel] [data-resource="${resource}"], [data-resource="${resource}"]`).first(); await expect(async () => { await card.hover({ timeout: 5000 }); await card.getByRole('button', { name: /^添加/ }).click({ timeout: 5000 }); }).toPass({ timeout: 60_000 }); };
  const search = async (text: string) => page.getByRole('region', { name: '资源面板' }).getByPlaceholder(/^搜索/).fill(text);
  const clipBox = async (id: string) => (await page.locator(`[data-clip="${id}"]`).boundingBox())!;
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 }); await page.mouse.move(to.x, to.y, { steps: 5 }); await page.waitForTimeout(200); await page.mouse.up(); await page.waitForTimeout(200); };
  const select = async (id: string) => { const b = await clipBox(id); await page.locator(`[data-clip="${id}"]`).click({ position: { x: Math.min(b.width / 2, 40), y: b.height / 2 } }); await expect(page.locator(`[data-clip="${id}"][data-selected]`)).toBeVisible(); };

  // ---------- 新建与导入 ----------
  await page.goto('/');
  await page.getByRole('button', { name: /16:9/ }).first().click();
  await page.getByTestId('preview-canvas').waitFor();
  await pick(['counter.mp4', 'photo.jpg', 'portrait.mp4', 'greenscreen.mp4'].map(fixture), () => page.getByRole('button', { name: '导入' }).first().click());
  await expect(page.locator('[data-asset]')).toHaveCount(4);
  const asset = (name: string) => page.locator('[data-asset]').filter({ hasText: name });
  await asset('counter.mp4').dblclick();
  await expect.poll(async () => (await main()).length).toBe(1);

  // ---------- 分割、删除、追加、换序 ----------
  await goto('2'); await page.keyboard.press('Control+KeyB');
  await goto('4'); await page.keyboard.press('Control+KeyB');
  expect((await main()).map((c) => c.durationMs)).toEqual([2000, 2000, 2000]);
  await select((await main())[1]!.id); await page.keyboard.press('Delete');
  expect((await main()).map((c) => c.durationMs)).toEqual([2000, 2000]);
  await page.keyboard.press('End'); await asset('photo.jpg').dblclick();
  await page.keyboard.press('End'); await asset('portrait.mp4').dblclick();
  expect(await order()).toEqual(['counter.mp4', 'counter.mp4', 'photo.jpg', 'portrait.mp4']);
  await page.keyboard.press('Shift+KeyZ'); await page.waitForTimeout(300);
  const [first, second, photo, portrait] = (await main()).map((c) => c.id) as [string, string, string, string];
  // 照片拖到两段视频之间
  { const p = await clipBox(photo), s = await clipBox(second); await drag({ x: p.x + p.width / 2, y: p.y + p.height / 2 }, { x: s.x + 6, y: s.y + s.height / 2 }); }
  expect(await order()).toEqual(['counter.mp4', 'photo.jpg', 'counter.mp4', 'portrait.mp4']);
  // 拖右边缘把照片裁到约 3 秒
  { const b = await clipBox(photo), px = b.width / (await all()).find((c) => c.id === photo)!.durationMs; await drag({ x: b.x + b.width - 2, y: b.y + b.height / 2 }, { x: b.x + 3000 * px, y: b.y + b.height / 2 }); }
  const cut = (await all()).find((c) => c.id === photo)!.durationMs;
  expect(cut).toBeGreaterThan(2700); expect(cut).toBeLessThan(3300);
  await shot('剪切');

  // ---------- 转场、滤镜、特效 ----------
  await select(first); await panel('转场'); await search('叠化'); await add('transition_dissolve');
  await expect(page.locator(`[data-transition="${first}"]`)).toBeVisible();
  await select(photo); await panel('滤镜'); await search('胶卷');
  // 拖到片段上：只作用于它
  await page.locator('[data-resource="filter_portra"]').dragTo(page.locator(`[data-clip="${photo}"]`), { targetPosition: { x: 30, y: 30 } });
  await expect.poll(async () => { const c = (await all()).find((x) => x.id === photo)!; return 'filter' in c && c.filter?.resourceId; }).toBe('filter_portra');
  await goto('0'); await panel('特效'); await search('胶片颗粒'); await add('effect_film_grain');
  expect((await all()).some((c) => c.type === 'effect')).toBe(true);

  // ---------- 文字、贴纸、音乐 ----------
  await goto('0:00.5'); await panel('文本'); await page.getByRole('button', { name: '默认文本' }).click();
  await page.getByTestId('text-inspector').getByLabel('文字内容').fill('周末去哪儿');
  const text = (await all()).find((c) => c.type === 'text')!;
  // 在画布上把标题往上拖
  { const c = (await page.getByTestId('preview-canvas').boundingBox())!; await drag({ x: c.x + c.width / 2, y: c.y + c.height / 2 }, { x: c.x + c.width / 2, y: c.y + c.height * 0.25 }); }
  const moved = (await all()).find((c) => c.id === text.id)!;
  expect('transform' in moved && moved.transform.y).toBeLessThan(-0.18);
  await panel('贴纸'); await search('爱心'); await add('sticker_heart_beat');
  expect((await all()).some((c) => c.type === 'sticker')).toBe(true);
  await goto('0'); await panel('音频'); await search('旅行'); await add('music_acoustic_travel');
  const music = (await all()).find((c) => c.type === 'audio')!;
  expect(music.startMs).toBe(0);
  await shot('文字贴纸音乐');

  // ---------- 关键帧、曲线变速、蒙版 ----------
  await select(photo); await tab(page, '画面');
  const startOf = async (id: string) => (await all()).find((c) => c.id === id)!.startMs;
  await goto(String((await startOf(photo)) / 1000 + 0.2));
  const scale = inspector(page).getByLabel('缩放数值');
  await inspector(page).getByRole('button', { name: '缩放关键帧' }).click();
  await goto(String((await startOf(photo)) / 1000 + 2.4)); await scale.fill('140'); await page.keyboard.press('Enter');
  expect((await all()).find((c) => c.id === photo)!.keyframes['transform.scale']).toHaveLength(2);
  await shot('关键帧');
  await select(second); await tab(page, '变速');
  await inspector(page).getByRole('radio', { name: '曲线变速' }).click(); await inspector(page).locator('[data-tile="speed_montage"]').click();
  const curved = (await all()).find((c) => c.id === second)!;
  expect('speed' in curved && curved.speed.mode).toBe('curve');
  await shot('曲线变速');
  await select(portrait); await tab(page, '画面');
  await inspector(page).getByRole('radio', { name: '蒙版' }).click(); await page.locator('[data-tile="mask_circle"]').click();
  await inspector(page).getByRole('radio', { name: '背景' }).click(); await inspector(page).getByRole('radio', { name: '模糊' }).click(); await inspector(page).getByRole('button', { name: '柔和' }).click();
  await goto(String((await startOf(portrait)) / 1000 + 1)); await shot('蒙版与背景');

  // ---------- 绿幕画中画 ----------
  await panel('媒体');
  { const from = (await asset('greenscreen.mp4').boundingBox())!, track = (await page.locator('[data-main] [data-track]').boundingBox())!, b = await clipBox(photo);
    await page.mouse.move(from.x + 40, from.y + 30); await page.mouse.down(); await page.mouse.move(b.x + 10, track.y - 40, { steps: 8 }); await page.mouse.move(b.x + 2, track.y - 6, { steps: 6 }); await page.waitForTimeout(300); await page.mouse.up(); }
  await expect.poll(async () => { const d = await app.draft(); return d.tracks.some((t) => !t.main && t.type === 'video' && t.clips.length > 0); }).toBe(true);
  const green = (await app.draft()).tracks.find((t) => !t.main && t.type === 'video')!.clips[0]!;
  await goto(String(green.startMs / 1000 + 0.6)); await select(green.id); await tab(page, '画面');
  await inspector(page).getByRole('radio', { name: '抠像' }).click(); await inspector(page).getByRole('button', { name: '色度抠图' }).click();
  await inspector(page).getByRole('button', { name: '从画面取色' }).click();
  { const c = (await page.getByTestId('preview-canvas').boundingBox())!; await page.mouse.click(c.x + c.width * 0.9, c.y + c.height * 0.15); }
  await expect.poll(async () => { const c = (await all()).find((x) => x.id === green.id)!; return 'chromaKey' in c && c.chromaKey ? parseInt(c.chromaKey.color.slice(3, 5), 16) : 0; }).toBeGreaterThan(150);
  await shot('绿幕抠像');
  // 抠掉后绿色不再占满画面
  const corner = await app.pixel(0.9, 0.15);
  expect(corner[1] - Math.max(corner[0], corner[2]), `抠像后的角落 ${corner}`).toBeLessThan(90);

  // 配乐比画面长：在片尾处裁掉右边
  const picture = Math.max(...(await main()).map(clipEnd));
  await goto(String(picture / 1000)); await select(music.id); await page.keyboard.press('KeyW');
  expect(clipEnd((await all()).find((c) => c.id === music.id)!)).toBe(picture);

  // ---------- 字幕 ----------
  const srt = info.outputPath('demo.srt');
  writeFileSync(srt, '1\n00:00:00,200 --> 00:00:01,800\n出发去看海\n\n2\n00:00:02,500 --> 00:00:04,500\n风是咸的\n');
  await panel('字幕'); await page.getByRole('radio', { name: '导入文件' }).click();
  await pick([srt], () => page.getByRole('button', { name: /选择.*文件/ }).click());
  await expect.poll(async () => (await all()).filter((c) => c.type === 'text' && c.caption).length).toBe(2);

  // ---------- AI 助手 ----------
  const mock = new MockModel([
    { text: '我把开头的标题换成更醒目的样式，再把配乐压低一些。', calls: [{ name: 'apply_edits', args: { label: '标题与配乐', commands: [{ name: 'set_text_style', params: { clipIds: [text.id], presetId: 'style_gold_pop' } }, { name: 'set_properties', params: { clipIds: [music.id], properties: { 'audio.volume': 0.4 } } }] } }] },
    { text: '完成了：标题改成综艺金黄，配乐降到 40%。' },
  ]);
  const url = await mock.start();
  try {
    await page.keyboard.press('Control+KeyK'); await page.getByRole('button', { name: '连接大模型' }).click();
    const dialog = page.getByRole('dialog', { name: 'AI 设置' });
    await dialog.getByRole('button', { name: '服务商' }).click(); await page.getByRole('menuitemcheckbox', { name: '自定义' }).click();
    await dialog.getByRole('textbox', { name: '接口地址' }).fill(url); await dialog.getByLabel('密钥').fill('test-key');
    await dialog.getByRole('button', { name: '测试连接并读取模型' }).click(); await expect(dialog.getByText(/连接成功/)).toBeVisible();
    await dialog.getByRole('button', { name: '保存' }).click();
    const box = page.getByLabel('对助手说'); await box.fill('标题醒目一点，音乐小声点'); await box.press('Enter');
    const card = page.getByRole('region', { name: '修改方案' }).last();
    await expect(card).toContainText('标题与配乐'); await shot('AI方案');
    await card.getByRole('button', { name: '应用' }).click(); await expect(card).toContainText('已应用');
    await page.keyboard.press('Escape'); await page.getByRole('region', { name: 'AI 助手' }).getByRole('button', { name: '关闭' }).click();
  } finally { mock.stop(); }
  const styled = (await all()).find((c) => c.id === text.id)!;
  expect(styled.type === 'text' && styled.text.style.presetId).toBe('style_gold_pop');

  // ---------- 撤销恢复、刷新 ----------
  const done = await app.draft();
  await page.getByTestId('timeline-ruler').hover();
  for (let i = 0; i < 6; i++) await page.keyboard.press('Control+KeyZ');
  expect((await all()).filter((c) => c.type === 'text' && c.caption)).toHaveLength(0);
  for (let i = 0; i < 6; i++) await page.keyboard.press('Control+Shift+KeyZ');
  expect({ ...(await app.draft()), nextId: 0 }).toEqual({ ...done, nextId: 0 });
  await expect(page.getByTestId('save-state')).toContainText('已自动保存');
  await page.reload(); await page.getByTestId('preview-canvas').waitFor();
  expect({ ...(await app.draft()), nextId: 0 }).toEqual({ ...done, nextId: 0 });

  // ---------- 导出并与预览比对 ----------
  const total = Math.max(...(await main()).map(clipEnd)), times = [400, 1400, 3300, 4600, total - 1500].map((t) => Math.round((t * 30) / 1000)), grid: [number, number][] = [];
  for (let y = 1; y < 8; y++) for (let x = 1; x < 12; x++) grid.push([x / 12, y / 8]);
  const seen: Rgb[][] = [];
  for (const n of times) {
    await goto(((n * 1000) / 30 / 1000 + 0.004).toFixed(3)); await page.waitForTimeout(400);
    await app.seek((n * 1000) / 30);
    const colors: Rgb[] = []; for (const [x, y] of grid) colors.push(await app.pixel(x, y));
    seen.push(colors);
  }
  await page.keyboard.press('Control+KeyE');
  const dialog = page.getByRole('dialog', { name: '导出' });
  await expect(dialog.getByRole('button', { name: '导出', exact: true })).toBeEnabled();
  await dialog.getByRole('button', { name: '导出分辨率' }).click(); await page.getByRole('menuitemcheckbox', { name: /720P/ }).click();
  await shot('导出设置');
  const download = page.waitForEvent('download', { timeout: 900_000 });
  await dialog.getByRole('button', { name: '导出', exact: true }).click();
  const file = info.outputPath('成片.mp4'); await (await download).saveAs(file);
  await expect(page.getByTestId('export-result')).toBeVisible(); await shot('导出完成');
  const probe = await probeFile(file), longest = Math.max(...(await all()).map(clipEnd));
  expect(probe.video).toMatchObject({ codec_name: 'h264', width: 1280, height: 720 });
  expect(Math.abs(probe.durationMs - longest)).toBeLessThan(80);
  expect(rms(await extractAudio(file), 48000, 1000, 5000)).toBeGreaterThan(0.01);
  for (const [i, n] of times.entries()) {
    const frame = await extractFrame(file, n);
    // 胶片颗粒逐像素随机、缩放后边缘略有差异，因此看中位误差
    const errors = grid.map(([x, y], k) => Math.max(...frame.at(x, y).map((v, c) => Math.abs(v - seen[i]![k]![c]!)))).sort((a, b) => a - b);
    expect(errors[Math.floor(errors.length / 2)], `第 ${n} 帧与预览的中位色差`).toBeLessThan(26);
  }
});
