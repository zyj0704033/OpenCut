import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { call } from '@opencut/core';
import ffmpeg from 'ffmpeg-static';
import { expect, fixture, test, type AppDriver } from '../../support/app.ts';

test.describe.configure({ timeout: 240_000 });

const openTools = async (page: Page) => { await page.keyboard.press('Control+KeyK'); await page.getByRole('tab', { name: '智能工具' }).click(); };
/** 展开工具卡片并点击其中的按钮，等结果提示 */
async function use(page: Page, title: string, button: string, done: RegExp): Promise<void> {
  const card = page.locator('[data-open]').filter({ hasText: title });
  if (!await card.count()) await page.getByRole('button', { name: new RegExp(`^${title}`) }).click();
  // 提示几秒后消失，机器繁忙时可能错过，因此从点击前就开始记录
  await page.evaluate(() => {
    const w = window as unknown as { toasts: string[] };
    w.toasts = [];
    new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n instanceof HTMLElement) for (const t of n.matches('.ui-toast') ? [n] : n.querySelectorAll('.ui-toast')) w.toasts.push(t.textContent ?? ''); }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByRole('button', { name: button, exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { toasts: string[] }).toasts.join('\n')), { timeout: 90_000 }).toMatch(done);
}
const clipsOf = async (app: AppDriver) => (await app.draft()).tracks.flatMap((t) => t.clips);
const undo = (page: Page) => page.evaluate(() => { window.opencut.editor.undo(); });

test('智能去静音：剪掉静音并左移，一步撤销', async ({ app, page }) => {
  await app.newProject();
  const [asset] = await app.importFixtures('speech-gaps.wav');
  await app.run(call('add_clip', { assetId: asset! }));
  const before = await clipsOf(app);
  await openTools(page);
  await use(page, '智能去静音', '剪掉静音', /剪掉/);
  const after = (await clipsOf(app)).sort((a, b) => a.startMs - b.startMs), total = (c: typeof after) => c.reduce((n, x) => n + x.durationMs, 0);
  expect(after.length).toBeGreaterThan(1);
  expect(total(after)).toBeLessThan(total(before));
  after.forEach((c, i) => { if (i) expect(c.startMs).toBe(after[i - 1]!.startMs + after[i - 1]!.durationMs); });
  await undo(page);
  expect(await clipsOf(app)).toEqual(before);
});

test('镜头分割：在切换处切开，误差不超过一帧', async ({ app, page }, info) => {
  await app.newProject();
  // 三个内容不同的镜头：2 秒、1.5 秒、2.5 秒
  const video = info.outputPath('shots.mp4'), fit = 'scale=640:360:force_original_aspect_ratio=increase,crop=640:360,setsar=1,fps=30,format=yuv420p';
  execFileSync(ffmpeg as unknown as string, ['-v', 'error', '-y', '-loop', '1', '-t', '2', '-i', fixture('photo.jpg'), '-f', 'lavfi', '-t', '1.5', '-i', 'testsrc2=s=640x360:r=30', '-f', 'lavfi', '-t', '2.5', '-i', 'mandelbrot=s=640x360:r=30:start_scale=0.4',
    '-filter_complex', `[0]${fit}[a];[1]${fit}[b];[2]${fit}[c];[a][b][c]concat=n=3:v=1[v]`, '-map', '[v]', '-c:v', 'libx264', '-preset', 'veryfast', video]);
  const input = await page.evaluateHandle(() => { const i = document.createElement('input'); i.type = 'file'; return i; });
  await input.setInputFiles(video);
  const [asset] = await input.evaluate((i) => window.opencut.importFiles([...i.files!]));
  await app.run(call('add_clip', { assetId: asset! }));
  await openTools(page);
  await use(page, '镜头分割', '自动分割', /3 段|2 处/);
  const starts = (await clipsOf(app)).map((c) => c.startMs).sort((a, b) => a - b);
  expect(starts).toHaveLength(3);
  expect(Math.abs(starts[1]! - 2000)).toBeLessThanOrEqual(34);
  expect(Math.abs(starts[2]! - 3500)).toBeLessThanOrEqual(34);
});

test('标记节拍与音乐卡点', async ({ app, page }) => {
  await app.newProject();
  const [video, photo, music] = await app.importFixtures('counter.mp4', 'photo.jpg', 'beat-120bpm.wav');
  await app.run(call('add_clip', { assetId: video! }), call('add_clip', { assetId: photo! }), call('add_clip', { assetId: video! }));
  const main = (await app.draft()).tracks.find((t) => t.main)!;
  const [added] = await app.run(call('add_clip', { assetId: music!, atMs: 0, trackId: 'new' }));
  await openTools(page);
  await use(page, '标记节拍', '标记', /120 ?BPM|节拍/i);
  const audio = (await clipsOf(app)).find((c) => c.id === added!.clipId)!, beats = (audio as { beatsMs?: number[] }).beatsMs!;
  expect(beats.length).toBeGreaterThan(5);
  const gaps = beats.slice(1).map((b, i) => b - beats[i]!).sort((a, b) => a - b);
  expect(Math.abs(gaps[gaps.length >> 1]! - 500)).toBeLessThanOrEqual(15);

  await use(page, '音乐卡点', '开始卡点', /卡点|节拍/);
  const cuts = (await app.draft()).tracks.find((t) => t.id === main.id)!.clips.slice(1).map((c) => c.startMs);
  expect(cuts.length).toBeGreaterThan(0);
  // 换算成节拍，切点都应落在整数拍附近
  for (const t of cuts) { const u = (t - beats[0]!) / 500; expect(Math.abs(u - Math.round(u)) * 500, `切点 ${t}`).toBeLessThanOrEqual(50); }
});

test('智能调色：偏暗偏黄的画面被校正', async ({ app, page }, info) => {
  await app.newProject();
  const dark = info.outputPath('dark.png');
  execFileSync(ffmpeg as unknown as string, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'gradients=s=640x360:c0=0x141210:c1=0x544b44:x0=0:y0=0:x1=640:y1=360', '-frames:v', '1', dark]);
  const input = await page.evaluateHandle(() => { const i = document.createElement('input'); i.type = 'file'; return i; });
  await input.setInputFiles(dark);
  const [asset] = await input.evaluate((i) => window.opencut.importFiles([...i.files!]));
  await app.run(call('add_clip', { assetId: asset! }));
  await openTools(page);
  await use(page, '智能调色', '开始调色', /调色/);
  const [clip] = await clipsOf(app), color = (clip as { color?: Record<string, number> }).color ?? {};
  expect(color.exposure ?? 0).toBeGreaterThan(5);
  expect(color.temperature ?? 0).toBeLessThan(-5);
});

test('导入与导出字幕文件', async ({ app, page }, info) => {
  await app.newProject();
  const path = info.outputPath('demo.srt');
  writeFileSync(path, '1\n00:00:00,500 --> 00:00:02,000\n第一句\n\n2\n00:00:02,500 --> 00:00:04,000\nSecond line\n');
  await page.getByRole('tab', { name: '字幕' }).click();
  await page.getByRole('radio', { name: '导入文件' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /选择.*文件/ }).click();
  await (await chooser).setFiles(path);
  await expect.poll(async () => (await clipsOf(app)).map((c) => [c.startMs, c.startMs + c.durationMs, c.type === 'text' ? c.text.content : ''])).toEqual([[500, 2000, '第一句'], [2500, 4000, 'Second line']]);
  await page.getByRole('button', { name: /2 条/ }).click();
  for (const [label, expected] of [['SRT 字幕', '00:00:00,500 --> 00:00:02,000'], ['ASS 字幕', 'Dialogue:'], ['LRC 歌词', '[00:00.50]']] as const) {
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出字幕' }).click();
    await page.getByRole('menuitem', { name: label }).click();
    expect(readFileSync(await (await download).path(), 'utf8'), label).toContain(expected);
  }
  // 选完菜单项后立刻再点，菜单照常打开；菜单开着时点按钮则关上
  const [reopened, closed] = await page.getByRole('button', { name: '导出字幕' }).evaluate(async (button: HTMLElement) => {
    const wait = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), menu = () => document.querySelector<HTMLElement>('[role=menu]');
    button.click(); await wait(); menu()!.querySelector<HTMLElement>('[role=menuitem]')!.click(); await wait();
    button.click(); await wait(); const again = menu() !== null;
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await wait(); button.click(); await wait();
    return [again, menu() === null];
  });
  expect([reopened, closed]).toEqual([true, true]);
});
