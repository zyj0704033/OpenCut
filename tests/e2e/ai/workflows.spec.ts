import type { Page } from '@playwright/test';
import { call } from '@opencut/core';
import { expect, test, type AppDriver } from '../../support/app.ts';

/** 一键成片：没有连接大模型、没有下载任何模型时也能用 */
test.describe.configure({ timeout: 240_000 });

const card = (page: Page) => page.getByRole('region', { name: '修改方案' });
const start = async (page: Page, title: string, fill?: (form: ReturnType<Page['locator']>) => Promise<void>) => {
  if (!await page.getByRole('tab', { name: '智能工具' }).isVisible()) await page.keyboard.press('Control+KeyK');
  await page.getByRole('button', { name: new RegExp(`^${title}`) }).click();
  if (fill) await fill(page.locator('body'));
  await page.getByRole('button', { name: '开始', exact: true }).click();
  await expect(card(page)).toBeVisible({ timeout: 120_000 });
};
const clipsOf = async (app: AppDriver) => (await app.draft()).tracks.flatMap((t) => t.clips);
const history = (page: Page) => page.evaluate(() => window.opencut.editor.history.position);

test('卡点混剪：从素材库直接成片，切点在拍上，一步撤销', async ({ app, page }) => {
  await app.newProject();
  await app.importFixtures('counter.mp4', 'photo.jpg', 'portrait.mp4');
  const before = await app.draft(), at = await history(page);
  await start(page, '卡点混剪', async (form) => { await form.getByLabel('片名').fill('周末去哪儿'); await form.getByRole('radio', { name: '旅行胶片' }).click(); });
  // 预览中：真正的草稿还没变
  expect(await page.evaluate(() => window.opencut.editor.draft.tracks.flatMap((t) => t.clips).length)).toBe(0);
  await card(page).getByRole('button', { name: '应用' }).click();
  await expect(card(page)).toContainText('已应用');
  const draft = await app.draft(), main = draft.tracks.find((t) => t.main)!.clips, clips = draft.tracks.flatMap((t) => t.clips);
  expect(main.length).toBeGreaterThanOrEqual(4);
  const music = clips.find((c) => c.type === 'audio' && draft.assets[c.assetId]!.analysis?.bpm)!;
  const beat = 60_000 / draft.assets[(music as { assetId: string }).assetId]!.analysis!.bpm!;
  for (const c of main) { const n = c.startMs / beat; expect(Math.abs(n - Math.round(n)) * beat, `切点 ${c.startMs}`).toBeLessThan(42); }
  expect(clips.some((c) => c.type === 'text' && c.text.template?.slots[0] === '周末去哪儿')).toBe(true);
  expect(clips.some((c) => c.type === 'filter')).toBe(true);
  expect(await history(page)).toBe(at + 1);
  await card(page).getByRole('button', { name: '撤销此次修改' }).click();
  expect((await app.draft()).tracks).toEqual(before.tracks);
});

test('自动包装：在已有剪辑上加标题、滤镜和配乐，剪辑不变', async ({ app, page }) => {
  await app.newProject();
  const [video] = await app.importFixtures('counter.mp4');
  await app.run(call('add_clip', { assetId: video! }));
  const main = (await app.draft()).tracks.find((t) => t.main)!.clips.map((c) => [c.id, c.startMs, c.durationMs]);
  await start(page, '自动包装', async (form) => { await form.getByLabel('片名').fill('产品介绍'); });
  await card(page).getByRole('button', { name: '应用' }).click();
  const packed = await app.draft();
  expect(packed.tracks.find((t) => t.main)!.clips.map((c) => [c.id, c.startMs, c.durationMs])).toEqual(main);
  expect(packed.tracks.flatMap((t) => t.clips).some((c) => c.type === 'text' && c.text.template?.slots[0] === '产品介绍')).toBe(true);
  expect(packed.tracks.flatMap((t) => t.clips).some((c) => c.type === 'audio')).toBe(true);
});

test('没有素材时说清楚要先做什么', async ({ app, page }) => {
  await app.newProject();
  await page.keyboard.press('Control+KeyK');
  await page.getByRole('button', { name: /^口播精剪/ }).click();
  await expect(page.getByText('先导入一段有人说话的视频')).toBeVisible();
  await expect(page.getByRole('button', { name: '开始', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await page.getByRole('button', { name: /^自动包装/ }).click();
  await expect(page.getByRole('button', { name: '开始', exact: true })).toBeDisabled();
  expect(await clipsOf(app)).toEqual([]);
});
