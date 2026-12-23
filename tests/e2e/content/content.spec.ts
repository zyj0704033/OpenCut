import { call, type TextClip } from '@opencut/core';
import { expect, test } from '../../support/app.ts';
import type { Page } from '@playwright/test';

const open = (page: Page, title: string) => page.getByRole('tab', { name: title, exact: true }).first().click();
const inspector = (page: Page) => page.getByTestId('text-inspector');
const clips = () => window.opencut.draft().tracks.flatMap((t) => t.clips);
const firstText = async (page: Page) => (await page.evaluate(clips)).find((c): c is TextClip => c.type === 'text')!;
/** 画面中与背景明显不同的像素比例 */
const inked = (page: Page, timeMs: number) => page.evaluate(async (at) => {
  const image = await createImageBitmap(await window.opencut.capture(at, 180)), c = new OffscreenCanvas(image.width, image.height), g = c.getContext('2d')!;
  g.drawImage(image, 0, 0);
  const { data } = g.getImageData(0, 0, c.width, c.height);
  let n = 0; for (let i = 0; i < data.length; i += 4) if (data[i]! + data[i + 1]! + data[i + 2]! > 90) n++;
  return n / (data.length / 4);
}, timeMs);

test('音频：搜索、试听、添加，解码后有声音且带节拍', async ({ app, page }) => {
  await app.newProject();
  await open(page, '音频');
  await page.getByPlaceholder(/搜索音乐/).fill('国风');
  const row = page.locator('[data-resource="music_guofeng_moon"]');
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '试听月下江南' }).click();
  await expect(row).toHaveAttribute('data-playing', 'true');
  await row.getByRole('button', { name: '停止试听月下江南' }).click();
  await row.hover();
  await row.getByRole('button', { name: '添加月下江南' }).click();
  await expect.poll(async () => (await page.evaluate(clips)).length).toBe(1);
  const heard = await page.evaluate(async () => {
    const asset = Object.values(window.opencut.draft().assets)[0]!, a = await window.opencut.services().media.renderAudio(window.opencut.draft(), { fromMs: 4000, toMs: 6000 });
    return { beats: asset.analysis?.beatsMs?.length, bpm: asset.analysis?.bpm, peak: Math.max(...a.channels[0]!.map(Math.abs)), seconds: a.channels[0]!.length / a.sampleRate };
  });
  expect(heard.bpm).toBe(72); expect(heard.beats).toBeGreaterThan(60); expect(heard.peak).toBeGreaterThan(0.05); expect(heard.seconds).toBeCloseTo(2, 1);
  await page.getByRole('tab', { name: '音效素材' }).click();
  await page.locator('[data-resource="sfx_whoosh_fast"]').dblclick();
  await expect.poll(async () => (await page.evaluate(clips)).length).toBe(2);
});

test('文字：默认文本、花字、字体与局部样式', async ({ app, page }) => {
  await app.newProject();
  await open(page, '文本');
  await page.getByRole('button', { name: '默认文本' }).click();
  await inspector(page).getByLabel('文字内容').fill('夏日限定');
  expect((await firstText(page)).text.content).toBe('夏日限定');
  await inspector(page).getByRole('button', { name: '花字 综艺金黄' }).click();
  await expect.poll(async () => (await firstText(page)).text.style.presetId).toBe('style_gold_pop');
  await inspector(page).getByRole('button', { name: '字体', exact: true }).click();
  await page.locator('[data-font="font_kuaile"]').click();
  expect((await firstText(page)).text.style.fontId).toBe('font_kuaile');
  await page.keyboard.press('Escape');
  // 选中后两个字只改它们
  await inspector(page).getByLabel('文字内容').press('End');
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowLeft');
  await expect(inspector(page).getByText('正在单独设置「限定」')).toBeVisible();
  await inspector(page).getByRole('button', { name: '倾斜' }).click();
  const { text } = await firstText(page);
  expect(text.style.italic).toBe(false);
  expect(text.runs).toMatchObject([{ start: 2, end: 4, style: { italic: true } }]);
  expect(await inked(page, 1000)).toBeGreaterThan(0.01);
});

test('文字：描边、阴影、发光、背景开关与竖排', async ({ app, page }) => {
  await app.newProject();
  await app.run(call('add_text', { content: '样式', atMs: 0 }));
  await page.evaluate(() => window.opencut.stores.editor.setState({ selectedClipIds: [window.opencut.draft().tracks.flatMap((t) => t.clips)[0]!.id] }));
  const panel = inspector(page);
  for (const name of ['描边', '阴影', '发光', '背景']) await panel.getByRole('button', { name, exact: true }).click();
  await panel.getByRole('button', { name: '再加一层描边' }).click();
  await panel.getByRole('radio', { name: '竖排' }).click();
  const { style } = (await firstText(page)).text;
  expect(style.strokes.length).toBe(2); expect(style.shadow).not.toBeNull(); expect(style.glow).not.toBeNull(); expect(style.background).not.toBeNull(); expect(style.direction).toBe('vertical');
  await expect(panel.getByLabel('弯曲', { exact: true })).toHaveCount(0);
  await panel.getByRole('button', { name: '无花字' }).click();
  expect((await firstText(page)).text.style).toMatchObject({ strokes: [], shadow: null, glow: null, background: null });
});

test('文字模板与贴纸能加入并画出来，模板各处文字可改', async ({ app, page }) => {
  await app.newProject();
  await open(page, '文本');
  const card = page.locator('[data-resource="template_clean"]').first();
  await card.hover(); await card.getByRole('button', { name: /^添加/ }).click();
  await expect.poll(async () => (await firstText(page))?.text.template?.resourceId).toBe('template_clean');
  await inspector(page).getByRole('textbox').first().fill('我的旅行');
  expect((await firstText(page)).text.template!.slots[0]).toBe('我的旅行');
  expect(await inked(page, 1500)).toBeGreaterThan(0.005);
  await inspector(page).getByRole('button', { name: '转为普通文字' }).click();
  expect((await firstText(page)).text.template).toBeNull();
  await open(page, '贴纸');
  const sticker = page.locator('[data-resource="sticker_star"]').first();
  await page.getByPlaceholder('搜索贴纸').fill('闪亮星星');
  await sticker.dblclick();
  await expect.poll(async () => (await page.evaluate(clips)).some((c) => c.type === 'sticker')).toBe(true);
});

test('成片模板：放入素材后生成可编辑时间线，一步撤销', async ({ app, page }) => {
  test.setTimeout(240_000);
  await app.newProject();
  const [image] = await app.importFixtures('photo.jpg');
  await open(page, '模板');
  await page.locator('[data-template="project_food"]').click();
  const dialog = page.getByRole('dialog', { name: /套用模板/ });
  await dialog.getByLabel('草稿素材').getByRole('button').first().click();
  await expect(dialog.getByText('素材 1/7')).toBeVisible();
  await dialog.getByRole('button', { name: '套用模板', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  const draft = await app.draft(), main = draft.tracks.find((t) => t.type === 'video')!;
  expect(main.clips.length).toBe(7);
  expect((main.clips[0] as { assetId: string }).assetId).toBe(image);
  expect(draft.canvas.ratio).toBe('9:16');
  expect(draft.tracks.some((t) => t.type === 'audio' && t.clips.length > 0)).toBe(true);
  expect(await inked(page, 2500)).toBeGreaterThan(0.3);
  await page.evaluate(() => window.opencut.editor.undo());
  expect((await page.evaluate(clips)).length).toBe(0);
});
