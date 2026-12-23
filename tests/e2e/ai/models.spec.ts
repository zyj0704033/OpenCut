import { call } from '@opencut/core';
import { expect, test } from '../../support/app.ts';

/**
 * 真实模型的端到端检查。模型共约 400 MB，不随仓库分发，因此只在给出模型地址时运行：
 *   AI_MODEL_HOST=https://huggingface.co npx playwright test -c tests/playwright.config.ts tests/e2e/ai/models.spec.ts
 */
const host = process.env.AI_MODEL_HOST;
test.skip(!host, '未提供 AI_MODEL_HOST');
test.describe.configure({ timeout: 1_200_000 });

test('朗读 → 识别字幕：声音能听懂，字幕时间落在声音内，刷新后离线可用', async ({ app, page }) => {
  await page.addInitScript((h) => { if (!localStorage.getItem('opencut-ai')) localStorage.setItem('opencut-ai', JSON.stringify({ state: { modelHost: h }, version: 1 })); }, host);
  await app.newProject();
  await page.keyboard.press('Control+KeyK');
  await page.getByRole('tab', { name: '智能工具' }).click();
  await page.getByRole('button', { name: /^文本朗读/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('textarea').fill('大家好，今天天气很好，我们一起学习视频剪辑。');
  await dialog.getByRole('button', { name: '生成朗读' }).click();
  await expect(page.locator('.ui-toast').filter({ hasText: '已生成 1 段朗读' })).toBeVisible({ timeout: 600_000 });
  const voice = (await app.draft()).tracks.flatMap((t) => t.clips).find((c) => c.type === 'audio')!;
  expect(voice.durationMs).toBeGreaterThan(2500);
  expect(voice.durationMs).toBeLessThan(9000);

  await page.getByRole('tab', { name: '字幕' }).first().click();
  await page.getByRole('button', { name: '开始识别' }).click();
  await expect(page.locator('.ui-toast').filter({ hasText: /已生成 \d+ 条字幕/ })).toBeVisible({ timeout: 600_000 });
  const captions = (await app.draft()).tracks.flatMap((t) => t.clips).flatMap((c) => (c.type === 'text' && c.caption ? [c] : [])).sort((a, b) => a.startMs - b.startMs);
  const heard = captions.map((c) => c.text.content).join('');
  for (const word of ['大家好', '今天', '天气', '视频']) expect(heard).toContain(word);
  for (const c of captions) { expect(c.caption!.words.length).toBeGreaterThan(0); expect(c.startMs + c.durationMs).toBeLessThanOrEqual(voice.startMs + voice.durationMs); }

  // 模型已存在本机：断开模型服务仍能识别
  await page.route(`${host}/**`, (r) => r.abort());
  await app.run(call('delete_clips', { clipIds: captions.map((c) => c.id) }));
  await page.getByRole('button', { name: '识别精度' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: '均衡' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '开始识别' }).click();
  await expect.poll(async () => (await app.draft()).tracks.flatMap((t) => t.clips).filter((c) => c.type === 'text').length, { timeout: 600_000 }).toBe(captions.length);
});
