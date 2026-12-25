import type { Page } from '@playwright/test';
import { expect, test } from '../../support/app.ts';

const ready = (page: Page, view: string) => page.waitForFunction((v) => window.opencut?.stores.app.getState().view === v, view);

test('评测用的草稿不进草稿列表，素材仍算在用；评测页的地址能前进后退', async ({ app, page }) => {
  await app.newProject({ name: '普通草稿' });
  await app.importFixtures('photo.jpg');
  const id = await page.evaluate(async () => {
    const o = window.opencut, d = o.draft();
    await o.services().projects.save({ ...d, id: 'trial_test', name: '成绩' });
    // 当作有一轮正在准备：没有成绩记录的草稿此时不会被清理
    void navigator.locks.request('opencut-arena:test', () => new Promise(() => undefined));
    return d.id;
  });
  expect(await page.evaluate(async () => (await window.opencut.services().projects.list()).map((p) => p.name))).toEqual(['普通草稿']);
  // 改动后立刻去评测页：先保存再离开
  await page.evaluate(async () => { window.opencut.run([{ name: 'add_text', params: { content: '刚改的' } }]); await window.opencut.openArena('board'); });
  expect(page.url()).toMatch(/#\/arena\/board$/);
  await page.evaluate(() => window.opencut.openArena());
  await page.goBack();
  await page.waitForFunction(() => window.opencut.stores.app.getState().arenaPath === 'board');
  await page.goBack();
  await ready(page, 'editor');
  expect(await page.evaluate(() => [window.opencut.draft().id, window.opencut.draft().tracks.flatMap((t) => t.clips).length])).toEqual([id, 1]);
  await page.goForward();
  await ready(page, 'arena');
  // 普通草稿删掉后，素材只剩评测草稿在用
  const kept = await page.evaluate(async (gone) => {
    const { projects, files } = window.opencut.services(), real = Date.now;
    await projects.remove(gone);
    Date.now = () => real() + 3600_000;
    try { await projects.collectGarbage(); } finally { Date.now = real; }
    const draft = await projects.load('trial_test');
    return Boolean(await files.get(Object.values(draft!.assets)[0]!));
  }, id);
  expect(kept).toBe(true);
});

test('精简布局只有画面和时间线，不能手动编辑；回看不占用编辑权，也不改用户的偏好', async ({ app, page, context }) => {
  await app.newProject({ name: '草稿' });
  await page.evaluate(() => { window.opencut.run([{ name: 'add_text', params: { content: '你好', durationMs: 60_000 } }]); return window.opencut.saveNow(); });
  const zoom = () => page.evaluate(() => (JSON.parse(localStorage.getItem('opencut-ui')!) as { state: { pxPerSecond: number } }).state.pxPerSecond);
  // 放入长片段后，主窗口先自己缩放到能看全
  await expect.poll(zoom).toBeLessThan(60);
  const before = await zoom(), id = await page.evaluate(() => window.opencut.draft().id), other = await context.newPage();
  await other.setViewportSize({ width: 680, height: 560 });
  await other.goto(`/?embed=view#/p/${id}`);
  await ready(other, 'editor');
  await expect(other.getByTestId('preview-canvas')).toBeVisible();
  await expect(other.getByTestId('timeline')).toBeVisible();
  await expect(other.locator('header, [role=toolbar]')).toHaveCount(0);
  expect(await other.locator('.shell-panel').count()).toBe(2);
  // 整条片子都看得到
  const clip = (await other.locator('[data-clip]').first().boundingBox())!;
  expect(clip.x + clip.width).toBeLessThanOrEqual(680);
  await other.mouse.click(clip.x + 40, clip.y + 10);
  await other.keyboard.press('Delete');
  expect(await other.evaluate(() => [window.opencut.stores.editor.getState().selectedClipIds.length, window.opencut.draft().tracks.flatMap((t) => t.clips).length])).toEqual([0, 1]);
  await other.evaluate(() => { window.opencut.stores.app.setState({ pictureOnly: true }); });
  await expect(other.getByTestId('timeline')).toHaveCount(0);
  await other.close();
  expect(await page.evaluate(() => window.opencut.stores.app.getState().view)).toBe('editor');
  expect(await zoom()).toBe(before);
});
