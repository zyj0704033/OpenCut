import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import type { Page } from '@playwright/test';
import { call } from '@opencut/core';
import { expect, fixture, test } from '../../support/app.ts';
import { exportFile } from './util.ts';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string;
const OPTIONS = { name: 'x', format: 'mp4' as const, width: 320, height: 180, fps: 30, videoCodec: 'h264' as const, videoBitrate: 2_000_000, audioBitrate: 128_000 };
/** 从真实的文件选择入口导入 */
async function importPaths(page: Page, ...paths: string[]): Promise<string[]> {
  const h = await page.evaluateHandle(() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; return i; });
  await h.setInputFiles(paths);
  return h.evaluate((i) => window.opencut.importFiles([...i.files!]));
}
const exportsLeft = (page: Page) => page.evaluate(async () => { let n = 0; const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('exports', { create: true }); for await (const _ of dir.keys()) n++; return n; });
const alerts = (page: Page) => page.getByRole('alert');

test('空间不足：导入、导出、保存都说明原因，不留残余，腾出空间后恢复', async ({ app, page }) => {
  await app.newProject();
  const [asset] = await app.importFixtures('counter.mov');
  await app.run(call('add_clip', { assetId: asset! }));
  const cdp = await page.context().newCDPSession(page), origin = new URL(page.url()).origin;
  const { usage } = await page.evaluate(async () => { await window.opencut.saveNow(); return navigator.storage.estimate() as Promise<{ usage: number }>; });
  await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: usage + 100_000 });
  const before = await exportsLeft(page);

  expect(await importPaths(page, fixture('counter.mp4'))).toEqual([]);
  await expect(alerts(page).filter({ hasText: 'counter.mp4：磁盘空间不足' })).toBeVisible();
  // 按码率就能断定放不下：开始前说明
  const run = (o: object) => page.evaluate((x) => window.opencut.services().media.exporter.run(window.opencut.draft(), x as never).then(() => 'done', (e: Error) => `${e.name}:${e.message}`), { ...OPTIONS, ...o });
  expect(await run({ videoBitrate: 20_000_000 })).toMatch(/^MediaError:磁盘空间不足：导出至少需要/);
  expect(await run({ format: 'wav' })).toMatch(/^MediaError:磁盘空间不足：导出至少需要/);
  // 估算放得下、写到一半才发现
  expect(await run({ videoBitrate: 800_000, audioBitrate: 256_000, range: { startMs: 0, endMs: 1500 } })).toMatch(/^MediaError:磁盘空间不足，无法保存导出文件/);
  expect(await exportsLeft(page)).toBeLessThanOrEqual(before);

  await cdp.send('Storage.overrideQuotaForOrigin', { origin });
  expect(await run({ range: { startMs: 0, endMs: 500 } })).toBe('done');
  expect(await importPaths(page, fixture('counter.mp4'))).toHaveLength(1);
});

test('素材文件丢失：各处提示，在界面里重新链接后画面、声音、缩略图恢复', async ({ app, page }, info) => {
  await app.newProject();
  const [asset] = await app.importFixtures('counter.mov');
  await app.run(call('add_clip', { assetId: asset! }));
  await page.evaluate(async () => {
    await window.opencut.saveNow();
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('assets');
    for await (const name of dir.keys()) await dir.removeEntry(name);
  });
  await page.reload();
  const panel = page.getByTestId('media-panel'), card = panel.locator(`[data-asset="${asset}"]`);
  await expect(card.getByText('文件丢失')).toBeVisible();
  // 找不到文件时定位、混音都能正常结束
  await app.seek(1000);
  expect(await page.evaluate(async () => (await window.opencut.services().media.renderAudio(window.opencut.draft(), { toMs: 1200 })).channels[0]!.every((v) => v === 0))).toBe(true);
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('counter.mov');
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();

  const relink = async (file: string) => {
    await card.click({ button: 'right' });
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: '重新链接文件…' }).click();
    await (await chooser).setFiles(file);
  };
  await relink(fixture('photo.jpg'));
  await expect(alerts(page).filter({ hasText: '文件类型与原素材不同' })).toBeVisible();
  await relink(fixture('counter.mov'));
  await expect(card.getByText('文件丢失')).toBeHidden();
  await page.evaluate(() => window.opencut.stores.editor.setState({ monitor: { kind: 'timeline' } }));
  await expect.poll(async () => { await app.seek(1000); return app.frameNumber(); }, { timeout: 30_000 }).toBe(30);
  await expect.poll(() => page.evaluate(async () => Math.max(...(await window.opencut.services().media.renderAudio(window.opencut.draft(), { toMs: 1200 })).channels[0]!.slice(0, 4800))), { timeout: 30_000 }).toBeGreaterThan(0.1);
  await expect(card.locator('canvas')).toBeVisible();
  // 换成另一个版本：尺寸随之更新
  await relink(fixture('counter.mp4'));
  await expect.poll(async () => { const a = (await app.draft()).assets[asset!]!; return [a.width, a.height]; }).toEqual([1280, 720]);
  await expect.poll(async () => { await app.seek(2000); return app.frameNumber(); }, { timeout: 30_000 }).toBe(60);
  await app.screenshot(info.outputPath('relinked.png'));

  // 使用期间文件被清掉：定位照常结束，重新导入同一个文件后画面和声音都回来
  await page.evaluate(async () => { const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('assets'); for await (const name of dir.keys()) await dir.removeEntry(name); });
  for (const ms of [300, 5900, 2500]) await app.seek(ms);
  const heard = () => page.evaluate(async () => Math.max(...(await window.opencut.services().media.renderAudio(window.opencut.draft(), { fromMs: 3000, toMs: 3100 })).channels[0]!));
  await heard();
  expect(await importPaths(page, fixture('counter.mp4'))).toHaveLength(1);
  await expect.poll(async () => { await app.seek(3500); return app.frameNumber(); }, { timeout: 30_000 }).toBe(105);
  expect(await heard()).toBeGreaterThan(0.1);
});

test('声音无法解码的视频：导入时说明原因，画面照常使用；另有可用音轨时自动改用', async ({ app, page }, info) => {
  await app.newProject();
  const make = (name: string, ...args: string[]) => { const out = info.outputPath(name); execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', fixture('counter.mov'), '-t', '1', ...args, out]); return out; };
  const [silent, two] = await importPaths(page, make('杜比.mp4', '-c:v', 'copy', '-c:a', 'ac3'), make('双音轨.mov', '-map', '0:v', '-map', '0:a', '-map', '0:a', '-c:v', 'copy', '-c:a:0', 'ac3', '-c:a:1', 'aac'));
  await expect(page.getByText('杜比.mp4：浏览器无法解码它的 AC-3 声音')).toBeVisible();
  await app.screenshot(info.outputPath('notice.png'));
  const { assets } = await app.draft();
  expect(assets[silent!]).toMatchObject({ type: 'video', hasAudio: false }); expect(assets[two!]).toMatchObject({ type: 'video', hasAudio: true });
  await app.run(call('add_clip', { assetId: silent! }));
  await app.seek(500);
  expect(await app.frameNumber()).toBe(15);
  // 只有声音且解不出来：不导入，说明编码
  expect(await importPaths(page, make('杜比.m4a', '-vn', '-c:a', 'ac3', '-f', 'mp4'))).toEqual([]);
  await expect(alerts(page).filter({ hasText: '不支持 AC-3 编码' })).toBeVisible();
});

test('浏览器收回闲置解码器后，定位与播放照常', async ({ app, page }) => {
  await page.addInitScript(() => {
    const live = new Set<{ decoder: VideoDecoder; error: (e: DOMException) => void }>(), Native = VideoDecoder;
    (window as unknown as { reclaim(): number }).reclaim = () => { const n = live.size; for (const d of live) { if (d.decoder.state !== 'closed') d.decoder.close(); d.error(new DOMException('Codec reclaimed due to inactivity.', 'QuotaExceededError')); } live.clear(); return n; };
    window.VideoDecoder = class extends Native { constructor(init: VideoDecoderInit) { super(init); live.add({ decoder: this, error: init.error }); } };
  });
  await app.newProject();
  const [asset] = await app.importFixtures('long-gop.mp4');
  await app.run(call('add_clip', { assetId: asset! }));
  await app.seek(5000);
  expect(await app.frameNumber()).toBe(150);
  const reclaim = () => page.evaluate(() => (window as unknown as { reclaim(): number }).reclaim());
  for (const ms of [5100, 4000, 21_000]) { expect(await reclaim()).toBeGreaterThan(0); await app.seek(ms); expect(await app.frameNumber()).toBe(ms * 0.03); }
  // 取帧进行到一半时被收回
  const seeking = page.evaluate(() => window.opencut.services().media.player.seek(39_000));
  await page.waitForTimeout(60); await reclaim(); await seeking;
  expect(await app.frameNumber()).toBe(1170);
});

test('从界面取消导出：立即返回设置，后台停止并清理，随后可再次导出', async ({ app, page }, info) => {
  await app.newProject();
  const [asset] = await app.importFixtures('long-gop.mp4');
  await app.run(call('add_clip', { assetId: asset! }));
  const before = await exportsLeft(page);
  await page.getByRole('button', { name: '导出', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('不能编码 AAC');
  await app.screenshot(info.outputPath('dialog.png'));
  await dialog.getByRole('button', { name: '导出', exact: true }).click();
  await expect(page.getByTestId('export-progress')).not.toHaveText('0%', { timeout: 90_000 });
  await dialog.getByRole('button', { name: '取消导出' }).click();
  await expect(dialog.getByRole('textbox', { name: '导出文件名' })).toBeVisible();
  await expect.poll(() => exportsLeft(page)).toBeLessThanOrEqual(before);
  await dialog.getByRole('button', { name: '取消' }).click();
  const { result } = await exportFile(app, info, { range: { startMs: 0, endMs: 300 } });
  expect(result).toMatchObject({ durationMs: 300 });
});
