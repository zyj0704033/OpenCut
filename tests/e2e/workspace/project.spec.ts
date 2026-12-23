import { call } from '@opencut/core';
import { expect, fixture, test } from '../../support/app.ts';
import { probeFile } from '../../support/video.ts';
import { clip, inspector, select } from './helpers.ts';

// 软件渲染且多任务并行时单条用例可能要几分钟
test.describe.configure({ timeout: 480_000 });

test('首页：新建、改名、副本、工程文件导出再导入、搜索、批量删除', async ({ app, page }, info) => {
  await page.goto('/');
  await expect(page.getByText('还没有草稿')).toBeVisible();
  await page.getByRole('button', { name: /9:16/ }).click();
  await page.getByTestId('preview-canvas').waitFor();
  expect((await app.draft()).canvas).toMatchObject({ width: 1080, height: 1920 });
  const [asset] = await app.importFixtures('portrait.mp4');
  await app.run(call('add_clip', { assetId: asset! }), call('rename_project', { name: '城市 vlog' }));
  await page.getByRole('button', { name: '返回首页' }).click();
  const cards = page.locator('[data-project]');
  await expect(cards).toHaveCount(1);
  await expect(cards.locator('img').first()).toBeVisible();

  await cards.first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('夏日旅行'); await page.keyboard.press('Enter');
  await expect(cards.first().getByText('夏日旅行')).toBeVisible();
  await cards.first().hover(); await cards.first().getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: '创建副本' }).click();
  await expect(cards).toHaveCount(2);

  const download = page.waitForEvent('download');
  await cards.first().click({ button: 'right' }); await page.getByRole('menuitem', { name: '导出工程文件' }).click();
  const file = await download, path = info.outputPath('旅行.opencut');
  expect(file.suggestedFilename()).toMatch(/夏日旅行.*\.opencut$/);
  await file.saveAs(path);
  await app.screenshot(info.outputPath('home.png'));

  // 清空后再导入，素材随工程文件一起回来
  await cards.first().hover(); await cards.first().getByRole('button', { name: '选择' }).click();
  await page.getByRole('button', { name: '全选' }).click();
  await page.locator('main').getByRole('button', { name: '删除' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '删除' }).click();
  await expect(cards).toHaveCount(0);
  await page.evaluate(async () => { const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('assets'); for await (const name of dir.keys()) await dir.removeEntry(name); });
  await page.reload();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /导入工程文件/ }).click();
  await (await chooser).setFiles(path);
  await page.getByTestId('preview-canvas').waitFor();
  const draft = await app.draft();
  expect(draft.name).toMatch(/^夏日旅行/); expect(draft.tracks[0]!.clips).toHaveLength(1);
  await app.seek(1500);
  // 素材为 25 帧/秒
  expect(await app.frameNumber()).toBe(37);
});

test('素材面板：导入、文件夹、多选添加、删除使用中的素材、入点出点', async ({ app, page }, info) => {
  await app.newProject();
  const panel = page.getByTestId('media-panel');
  const chooser = page.waitForEvent('filechooser');
  await panel.getByRole('button', { name: '导入素材' }).click();
  await (await chooser).setFiles([fixture('counter.mp4'), fixture('photo.jpg'), fixture('tone.m4a')]);
  const cards = panel.locator('[data-asset]');
  await expect(cards).toHaveCount(3);
  const id = async (name: string) => Object.values((await app.draft()).assets).find((a) => a.name === name)!.id;
  const video = await id('counter.mp4'), photo = await id('photo.jpg');
  const card = (x: string) => panel.locator(`[data-asset="${x}"]`);

  // 新建文件夹并筛选
  await card(photo).click(); await card(photo).click({ button: 'right' }); await page.getByRole('menuitem', { name: '移到新文件夹…' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('照片'); await page.keyboard.press('Enter');
  await expect(cards).toHaveCount(1);
  expect((await app.draft()).assets[photo]!.folder).toBe('照片');
  await panel.getByRole('button', { name: '全部' }).click();
  await panel.getByRole('textbox', { name: '搜索素材' }).fill('counter'); await expect(cards).toHaveCount(1);
  await panel.getByRole('button', { name: '清空' }).click();

  // 单击预览素材，设入点出点后加入时间线
  await card(video).click();
  await expect(page.getByTestId('asset-bar')).toBeVisible();
  await app.seek(1000); await page.getByRole('button', { name: '设为入点' }).click();
  await app.seek(3000); await page.getByRole('button', { name: '设为出点' }).click();
  await app.screenshot(info.outputPath('asset.png'));
  await page.getByRole('button', { name: '添加到时间线', exact: true }).click();
  const c = (await app.draft()).tracks[0]!.clips[0]!;
  expect(c).toMatchObject({ type: 'video', durationMs: 2000, source: { startMs: 1000, durationMs: 2000 } });

  // 多选依次添加
  await card(video).click(); await page.keyboard.down('Control'); await card(photo).click(); await page.keyboard.up('Control');
  await panel.getByRole('button', { name: '依次添加' }).click();
  expect((await app.draft()).tracks[0]!.clips).toHaveLength(3);
  // 删除使用中的素材需确认，并连同片段删除
  await card(photo).click(); await page.keyboard.press('Delete');
  await page.getByRole('dialog').getByRole('button', { name: '一并删除' }).click();
  await expect(cards).toHaveCount(2);
  expect((await app.draft()).tracks[0]!.clips).toHaveLength(2);
  // 损坏文件给出提示
  const h = await page.evaluateHandle(() => { const i = document.createElement('input'); i.type = 'file'; return i; });
  await h.setInputFiles(fixture('broken.mp4'));
  await h.evaluate((i) => window.opencut.importFiles([...i.files!]));
  await expect(page.getByRole('alert').first()).toContainText('broken.mp4');
});

test('封面、快捷键列表、历史记录、草稿参数', async ({ app, page }, info) => {
  await app.newProject({ ratio: '16:9' });
  const [video] = await app.importFixtures('counter.mp4');
  await app.run(call('add_clip', { assetId: video! }));
  await page.getByRole('button', { name: '菜单' }).click(); await page.getByRole('menuitem', { name: '设置封面' }).click();
  await page.getByRole('button', { name: '添加文字' }).click();
  await page.getByLabel('封面文字', { exact: true }).fill('大标题');
  // 预览中能看到白字黑边的标题：画面中央出现大量黑色描边
  await expect.poll(() => page.getByAltText('封面预览').evaluate((img: HTMLImageElement) => {
    const g = new OffscreenCanvas(img.naturalWidth, img.naturalHeight).getContext('2d')!; g.drawImage(img, 0, 0);
    const { data } = g.getImageData(0, Math.round(img.naturalHeight * 0.45), img.naturalWidth, 1);
    let dark = 0; for (let i = 0; i < data.length; i += 4) if (data[i]! < 40 && data[i + 1]! < 40 && data[i + 2]! < 40) dark++;
    return dark;
  }).catch(() => 0), { timeout: 30_000 }).toBeGreaterThan(20);
  await app.screenshot(info.outputPath('cover.png'));
  await page.getByRole('button', { name: '保存封面' }).click();
  expect((await app.draft()).cover).toMatchObject({ source: { kind: 'frame' }, overlays: [{ type: 'text', text: { content: '大标题' } }] });

  await page.keyboard.press('Control+Slash');
  await page.getByRole('textbox', { name: '搜索操作或按键' }).fill('导出');
  await expect(page.getByRole('dialog').getByText('导出视频')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();

  await inspector(page).getByRole('button', { name: '帧率' }).click(); await page.getByRole('menuitemcheckbox', { name: '60 帧/秒' }).click();
  await inspector(page).getByRole('button', { name: '分辨率' }).click(); await page.getByRole('menuitemcheckbox', { name: '4K' }).click();
  expect((await app.draft()).canvas).toMatchObject({ ratio: '16:9', width: 3840, height: 2160, fps: 60 });
  await page.evaluate(() => window.opencut.run([{ name: 'rename_project', params: { name: 'AI 起的名' } }], { label: 'AI 改名' }));
  await page.getByRole('button', { name: '历史记录' }).click();
  await app.screenshot(info.outputPath('history.png'));
  await page.getByRole('option', { name: '打开草稿' }).click();
  expect((await app.draft()).cover).toBeNull();
  await page.getByRole('option', { name: /AI 改名/ }).click();
  expect((await app.draft()).name).toBe('AI 起的名');
});

test('导出对话框：设置、进度、成片', async ({ app, page }, info) => {
  await app.newProject({ name: '成片', ratio: '16:9' });
  const [photo] = await app.importFixtures('photo.jpg');
  const [r] = await app.run(call('add_clip', { assetId: photo!, durationMs: 1500 }));
  await page.keyboard.press('Control+KeyE');
  await expect(page.getByRole('dialog').getByAltText('封面')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: '导出分辨率' }).click(); await page.getByRole('menuitemcheckbox', { name: /480P/ }).click();
  await page.getByRole('button', { name: '导出帧率' }).click(); await page.getByRole('menuitemcheckbox', { name: '24 帧/秒' }).click();
  await page.getByLabel('导出文件名').fill('样片');
  await app.screenshot(info.outputPath('export.png'));
  const download = page.waitForEvent('download', { timeout: 150_000 });
  await page.getByRole('dialog').getByRole('button', { name: '导出', exact: true }).click();
  await expect(page.getByTestId('export-progress')).toBeVisible();
  await app.screenshot(info.outputPath('progress.png'));
  const file = await download, path = info.outputPath('样片.mp4');
  expect(file.suggestedFilename()).toBe('样片.mp4');
  await file.saveAs(path);
  expect((await probeFile(path)).video).toMatchObject({ codec_name: 'h264', height: 480, nb_read_frames: '36' });
  await expect(page.getByRole('dialog', { name: '导出完成' })).toBeVisible();
  await expect.poll(() => page.getByTestId('export-result').evaluate((v: HTMLVideoElement) => v.videoHeight)).toBe(480);
  await app.screenshot(info.outputPath('done.png'));
  await page.getByRole('button', { name: '完成' }).click();
  await select(app, r!.clipId as string);
  expect((await clip<'image'>(app, r!.clipId as string)).durationMs).toBe(1500);
});

test('素材库、粘贴文件、拖到画布', async ({ app, page }, info) => {
  await app.newProject({ ratio: '9:16' });
  await page.getByRole('radio', { name: '素材库' }).click();
  await app.screenshot(info.outputPath('library.png'));
  await page.getByRole('button', { name: '落日', exact: true }).dblclick();
  await expect.poll(async () => (await app.draft()).tracks[0]!.clips.length).toBe(1);
  const [asset] = Object.values((await app.draft()).assets);
  expect(asset).toMatchObject({ type: 'image', name: '落日.png', width: 1080, height: 1920 });

  await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(60, 40); canvas.getContext('2d')!.fillRect(0, 0, 60, 40);
    const data = new DataTransfer(); data.items.add(new File([await canvas.convertToBlob()], '截图.png', { type: 'image/png' }));
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect.poll(async () => Object.values((await app.draft()).assets).map((a) => a.name)).toContain('截图.png');

  // 把贴纸拖到画布上，落在指针处
  await app.seek(500);
  await page.getByRole('tab', { name: '贴纸', exact: true }).click();
  const from = page.locator('[data-resource^="sticker_"]').first(), canvas = page.getByTestId('canvas-overlay');
  await from.waitFor();
  const stage = (await canvas.boundingBox())!, view = (await page.getByTestId('preview-canvas').boundingBox())!;
  await from.dragTo(canvas, { targetPosition: { x: view.x - stage.x + view.width * 0.25, y: view.y - stage.y + view.height * 0.3 } });
  const sticker = (await app.draft()).tracks.flatMap((t) => t.clips).find((c) => c.type === 'sticker')!;
  expect('transform' in sticker && [sticker.transform.x, sticker.transform.y].map((v) => Math.round(v * 20) / 20)).toEqual([-0.25, -0.2]);
});
