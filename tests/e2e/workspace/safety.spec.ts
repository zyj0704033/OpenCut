import { call, catalog, createDraft, executeCommands } from '@opencut/core';
import { packProject } from '../../../apps/web/src/workspace/lib/project-file.ts';
import { expect, test } from '../../support/app.ts';

test('同一草稿只在一个窗口里编辑：另一个窗口可以接手，这边先存好再退出', async ({ app, page, context }) => {
  await app.newProject({ name: '接手' });
  const { id } = await app.draft();
  await app.run(call('add_text', { atMs: 0, durationMs: 2000, content: '第一个窗口写的' }));
  const other = await context.newPage();
  await other.goto(`/#/p/${id}`);
  const ask = other.getByRole('dialog');
  await expect(ask).toContainText('正在另一个窗口中编辑');
  await ask.getByRole('button', { name: '在此窗口继续编辑' }).click();
  await other.getByTestId('preview-canvas').waitFor();
  // 还没到自动保存的时间，那边的改动也一起过来了
  expect(JSON.stringify(await other.evaluate(() => window.opencut.draft()))).toContain('第一个窗口写的');
  await expect(page.locator('[data-project]')).toHaveCount(1);
  await expect(page.getByText(/已在另一个窗口继续编辑/)).toBeVisible();
  // 首页不能删掉别处正在编辑的草稿
  await page.locator('[data-project]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '删除' }).click();
  await expect(page.getByText(/没有删除/)).toBeVisible();
  await expect(page.locator('[data-project]')).toHaveCount(1);
  // 关闭那个窗口后锁随之释放，直接就能打开
  await other.close();
  await page.locator('[data-project]').first().click();
  await page.getByTestId('preview-canvas').waitFor();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('保存失败：提示并自动重试，离开前先问；浏览器后退走同一套步骤', async ({ app, page }) => {
  await app.newProject({ name: '存不下' });
  await page.evaluate(() => {
    const { projects } = window.opencut.services(), save = projects.save.bind(projects);
    projects.save = (d) => ((window as { full?: boolean }).full ? Promise.reject(new DOMException('full', 'QuotaExceededError')) : save(d));
    (window as { full?: boolean }).full = true;
  });
  await app.run(call('add_text', { atMs: 0, durationMs: 1000, content: '还没保存' }));
  await expect(page.getByText(/磁盘空间不足，草稿未能保存/)).toBeVisible();
  await page.goBack();
  const ask = page.getByRole('dialog');
  await expect(ask).toContainText('还没有保存成功');
  await ask.getByRole('button', { name: '取消' }).click();
  await expect(page.getByTestId('preview-canvas')).toBeVisible();
  expect(page.url()).toContain('#/p/');
  // 空间腾出来以后自动存好，正常离开
  await page.evaluate(() => { (window as { full?: boolean }).full = false; });
  await expect.poll(() => page.evaluate(() => window.opencut.stores.editor.getState().saveState), { timeout: 30_000 }).toBe('saved');
  await page.goBack();
  await expect(page.locator('[data-project]')).toHaveCount(1);
  await page.locator('[data-project]').first().click();
  await page.getByTestId('preview-canvas').waitFor();
  expect(JSON.stringify(await app.draft())).toContain('还没保存');
});

test('导入的工程引用网络素材时先询问；不允许则一次也不访问', async ({ app, page }) => {
  const asked: string[] = [];
  await page.route('**/*', (route) => { const { hostname } = new URL(route.request().url()); if (hostname === '127.0.0.1') return route.continue(); asked.push(hostname); return route.abort(); });
  const r = executeCommands(createDraft({ id: 'draft_remote', name: '别人的工程' }), [
    call('add_asset', { type: 'image', name: '远程.png', source: { kind: 'url', url: 'https://tracker.example/a.png' }, width: 100, height: 100 }),
    { name: 'add_clip', params: { assetId: '$0.assetId', durationMs: 2000 } },
  ], catalog);
  if (!r.ok) throw new Error(r.error.message);
  const { blob } = await packProject(r.draft, null, async () => null);
  await page.goto('/');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /导入工程文件/ }).click();
  await (await chooser).setFiles({ name: '别人.opencut', mimeType: 'application/octet-stream', buffer: Buffer.from(await blob.arrayBuffer()) });
  const ask = page.getByRole('dialog');
  await expect(ask).toContainText('tracker.example');
  await ask.getByRole('button', { name: '取消' }).click();
  await page.getByTestId('preview-canvas').waitFor();
  await app.seek(500);
  const { assets, tracks } = await app.draft();
  expect(Object.values(assets)[0]!.source.kind).toBe('file'); expect(tracks[0]!.clips).toHaveLength(1);
  expect(asked).toEqual([]);
});
