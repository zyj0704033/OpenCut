import type { Page } from '@playwright/test';
import { call } from '@opencut/core';
import { expect, test, type AppDriver } from '../../support/app.ts';
import { MockModel, type MockReply } from './mock-model.ts';

// 多人共用的机器上每一步都可能很慢
test.describe.configure({ timeout: 240_000 });
let mock: MockModel;
test.afterEach(() => mock?.stop());

/** 走界面填写 AI 设置 */
async function connect(page: Page, url: string, kind: 'openai' | 'anthropic' = 'openai'): Promise<void> {
  await page.keyboard.press('Control+KeyK');
  await page.getByRole('button', { name: '连接大模型' }).click();
  const dialog = page.getByRole('dialog', { name: 'AI 设置' });
  await dialog.getByRole('button', { name: '服务商' }).click();
  await page.getByRole('menuitemcheckbox', { name: '自定义' }).click();
  if (kind === 'anthropic') { await dialog.getByRole('button', { name: '接口类型' }).click(); await page.getByRole('menuitemcheckbox', { name: '兼容 Anthropic' }).click(); }
  await dialog.getByRole('textbox', { name: '接口地址' }).fill(url);
  await dialog.getByLabel('密钥').fill('sk-secret-123');
  await dialog.getByRole('button', { name: '测试连接并读取模型' }).click();
  await expect(dialog.getByText('连接成功，有 2 个可用模型')).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: '模型', exact: true })).toHaveValue('mock-large');
  await dialog.getByRole('button', { name: '保存' }).click();
}
const say = async (page: Page, text: string) => { const box = page.getByLabel('对助手说'); await box.fill(text); await box.press('Enter'); };
const card = (page: Page) => page.getByRole('region', { name: '修改方案' }).last();
const idle = (page: Page) => expect(page.getByRole('button', { name: '发送' })).toBeVisible({ timeout: 40_000 });
const clipCount = async (app: AppDriver) => (await app.draft()).tracks.flatMap((t) => t.clips).length;
const history = (page: Page) => page.evaluate(() => { const { entries, position } = window.opencut.editor.history; return entries.slice(0, position).map((e) => ({ label: e.label, origin: e.origin })); });
const setup = async (app: AppDriver) => { await app.newProject(); const [asset] = await app.importFixtures('counter.mp4'); const [added] = await app.run(call('add_clip', { assetId: asset! })); return added!.clipId as string; };

/** 查资源 → 编辑出错 → 按提示改正 → 看图检查 → 总结 */
const script = (clipId: string): (MockReply | ((r: { last: string }) => MockReply))[] => [
  { thinking: '先看看有哪些滤镜', text: '我先找一个合适的滤镜，再加上**片头标题**。', calls: [{ name: 'search_resources', args: { kind: 'filter', limit: 3 } }, { name: 'get_clip', args: { clipId } }] },
  { calls: [{ name: 'apply_edits', args: { label: '加片头', commands: [{ name: 'add_text', params: { content: '片头', atMs: 0, style: { fontSise: 12, color: 'red' } } }] } }] },
  ({ last }) => { expect(JSON.parse(last)).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS', path: 'commands[0].params.style.color' } }); return { text: '颜色要用十六进制，我改一下。', calls: [{ name: 'apply_edits', args: { label: '加片头', commands: [{ name: 'add_text', params: { content: '片头', atMs: 0, durationMs: 2000, style: { fontSize: 14, color: '#ff0000' } } }, { name: 'set_animation', params: { clipIds: ['$0.clipId'], slot: 'in', resourceId: null } }] } }] }; },
  { calls: [{ name: 'apply_edits', args: { label: '剪短', commands: [{ name: 'delete_ranges', params: { ranges: [{ startMs: 3000, endMs: 6000 }] } }] } }] },
  { calls: [{ name: 'view_frames', args: { timesMs: [500], height: 180 } }] },
  { text: `完成了：\n- 加了标题 clip_4\n- 剪短了 \`${clipId}\`` },
];

for (const kind of ['openai', 'anthropic'] as const) test(`完整工具循环：出错改正、方案预览、应用、撤销（${kind}）`, async ({ app, page }, info) => {
  const clipId = await setup(app);
  mock = new MockModel(script(clipId));
  await connect(page, await mock.start(), kind);
  const before = await app.draft(), steps = (await history(page)).length;
  await say(page, '加个片头，再剪短一点');
  await idle(page);

  // 请求内容：系统提示、工具、草稿状态、密钥、工具结果、画面
  const [first] = mock.requests;
  expect(mock.requests).toHaveLength(6);
  expect(first!.auth).toContain('sk-secret-123');
  expect(first!.system).toContain('apply_edits 可用的命令');
  expect(first!.system).toContain('delete_ranges(');
  expect(first!.tools).toEqual(expect.arrayContaining(['get_timeline', 'apply_edits', 'view_frames', 'auto_captions']));
  expect(first!.last).toContain(clipId);
  expect(first!.last).toContain('加个片头，再剪短一点');
  // 提问时附上播放头处的画面，之后再加上它要看的一帧
  expect(first!.images).toBe(1);
  expect(mock.requests[5]!.images).toBe(2);
  await expect(page.getByAltText('附上的当前画面')).toBeVisible();
  if (kind === 'openai') expect(mock.requests[1]!.body.messages.find((m: any) => m.tool_calls)).toMatchObject({ reasoning_content: '先看看有哪些滤镜', tool_calls: [{ function: { name: 'search_resources' } }, { function: { name: 'get_clip' } }] });
  else {
    expect(mock.requests[1]!.body.messages[1].content[0]).toMatchObject({ type: 'thinking', signature: 'sig-1' });
    expect(mock.requests[2]!.body.messages.at(-1).content[0]).toMatchObject({ type: 'tool_result', is_error: true });
  }

  // 方案只在预览中生效，草稿和历史没有变
  await expect(card(page)).toContainText('加片头、剪短');
  await expect(card(page).getByRole('button', { name: '预览中' })).toBeVisible();
  expect(await page.evaluate(() => window.opencut.editor.draft.tracks.length)).toBe(before.tracks.length);
  expect(await page.evaluate(() => window.opencut.stores.editor.getState().draft.tracks.length)).toBe(before.tracks.length + 1);
  expect((await history(page)).length).toBe(steps);
  await expect(card(page).getByRole('button', { name: /^查看 .* 处$/ }).first()).toBeVisible();
  await app.screenshot(info.outputPath('proposal.png'));
  await card(page).getByRole('button', { name: '预览中' }).click();
  expect(await page.evaluate(() => window.opencut.stores.editor.getState().previewing)).toBe(false);

  // 应用：一步历史，标记为 AI
  await card(page).getByRole('button', { name: '应用' }).click();
  await expect(card(page)).toContainText('已应用');
  const after = await app.draft();
  expect(after.tracks.flatMap((t) => t.clips).find((c) => c.type === 'text')).toMatchObject({ text: { content: '片头', style: { color: '#ff0000', fontSize: 14 } } });
  expect((await history(page)).slice(steps)).toEqual([{ label: '加片头、剪短', origin: 'ai' }]);
  expect(JSON.stringify(after)).not.toContain('sk-secret');

  // 消息里的片段 ID 可以点击定位
  await page.getByRole('log').getByRole('button', { name: clipId }).click();
  expect(await page.evaluate(() => window.opencut.stores.editor.getState().selectedClipIds)).toEqual([clipId]);

  // 撤销此次修改，内容完全还原
  await card(page).getByRole('button', { name: '撤销此次修改' }).click();
  await expect(card(page)).toContainText('已撤销');
  expect((await app.draft()).tracks).toEqual(before.tracks);
});

test('方案待处理时继续修改；用户改动后方案自动适配；放弃', async ({ app, page }) => {
  const clipId = await setup(app);
  const text = (content: string, atMs: number): MockReply => ({ calls: [{ name: 'apply_edits', args: { label: content, commands: [{ name: 'add_text', params: { content, atMs, durationMs: 800 } }] } }] });
  mock = new MockModel([text('甲', 0), { text: '好了' }, ({ last }) => { expect(last).toContain('"甲"'); return text('乙', 2000); }, ({ last }) => ({ calls: [{ name: 'apply_edits', args: { label: '放大', commands: [{ name: 'set_text_style', params: { clipIds: [(JSON.parse(last) as { results: { clipId: string }[] }).results[0]!.clipId], scale: 2 } }] } }] }), { text: '又加了一个' }]);
  await connect(page, await mock.start());
  await say(page, '加甲');
  await idle(page);
  await say(page, '再加乙，放大');
  await idle(page);
  await expect(page.getByRole('region', { name: '修改方案' })).toHaveCount(1);
  await expect(card(page)).toContainText('「甲」');
  await expect(card(page)).toContainText('「乙」');

  // 应用之前用户自己加了片段：编号被占用，方案中的引用随之改写
  await app.run(call('add_text', { content: '用户', atMs: 4000, durationMs: 500 }), call('set_properties', { clipIds: [clipId], properties: { opacity: 0.5 } }));
  expect(await page.evaluate(() => window.opencut.stores.editor.getState().previewing)).toBe(false);
  await card(page).getByRole('button', { name: '应用' }).click();
  await expect(card(page)).toContainText('已应用');
  const texts = (await app.draft()).tracks.flatMap((t) => t.clips).flatMap((c) => (c.type === 'text' ? [[c.text.content, c.transform.scale]] : []));
  expect(texts.sort()).toEqual([['乙', 2], ['用户', 1], ['甲', 1]].sort());

  mock.add(text('丙', 1000), { text: '好' });
  const count = await clipCount(app);
  await say(page, '加丙');
  await idle(page);
  await card(page).getByRole('button', { name: '放弃' }).click();
  await expect(card(page)).toContainText('已放弃');
  expect(await page.evaluate(() => window.opencut.stores.editor.getState().previewing)).toBe(false);
  expect(await clipCount(app)).toBe(count);
});

test('异常情况：坏 JSON、不能看图的模型、鉴权失败、中途停止', async ({ app, page }) => {
  await setup(app);
  app.errors.length = 0;
  mock = new MockModel([
    { calls: [{ name: 'apply_edits', args: {} }], rawArgs: '{"commands":[{"name":"add_te' },
    ({ last }) => { expect(last).toContain('不是有效的 JSON'); return { calls: [{ name: 'add_text', args: { content: 'x' } }] }; },
    ({ last }) => { expect(last).toContain('apply_edits'); return { calls: [{ name: 'view_frames', args: { timesMs: [0], height: 180 } }] }; },
    { status: 400, text: 'image input not supported' },
    ({ last }) => { expect(last).toContain('不能看图'); return { text: '看不了图，但已了解。' }; },
    { status: 401, text: 'bad key' },
    { text: '这是一段很长的回复'.repeat(80), delayMs: 40 },
    { text: '继续正常工作' },
  ]);
  await connect(page, await mock.start());
  await say(page, '试试');
  await idle(page);
  await expect(page.getByRole('log')).toContainText('看不了图，但已了解。');
  await say(page, '再试');
  await expect(page.getByRole('alert').filter({ hasText: '密钥无效' })).toBeVisible();
  await say(page, '长回复');
  await expect(page.getByRole('log')).toContainText('这是一段很长的回复');
  await page.getByRole('button', { name: '停止' }).click();
  await expect(page.getByRole('log')).toContainText('已停止');
  await say(page, '还在吗');
  await idle(page);
  await expect(page.getByRole('log')).toContainText('继续正常工作');
  // 浏览器会把 400、401 记为控制台错误，这两条是预期的
  expect(app.errors.filter((e) => !/status of 40[01]/.test(e))).toEqual([]);
  app.errors.length = 0;
});

test('字幕校对与翻译：格式不对会重来，样式和时间保持不变', async ({ app, page }) => {
  await app.newProject();
  await app.run(call('add_captions', { captions: [{ startMs: 0, endMs: 1000, text: '大家号' }, { startMs: 1200, endMs: 2000, text: '开始剪级' }] }));
  mock = new MockModel([{ text: '改好了：大家好' }, ({ last }) => { expect(last).toContain('JSON'); return { text: '```json\n{"1":"大家好","2":"开始剪辑"}\n```' }; }, { text: '{"1":"Hello everyone","2":"Start editing"}' }]);
  await connect(page, await mock.start());
  await page.getByRole('tab', { name: '字幕' }).first().click();
  await page.getByRole('button', { name: /2 条/ }).click();
  const texts = async () => (await app.draft()).tracks.flatMap((t) => t.clips).flatMap((c) => (c.type === 'text' ? [[c.startMs, c.durationMs, c.text.content]] : [])).sort((a, b) => (a[0] as number) - (b[0] as number) || String(a[2]).localeCompare(String(b[2])));
  await page.getByRole('button', { name: 'AI 校对错字' }).click();
  await expect.poll(texts).toEqual([[0, 1000, '大家好'], [1200, 800, '开始剪辑']]);
  await page.getByRole('button', { name: 'AI 翻译' }).click();
  await page.getByRole('menuitem', { name: '英文' }).click();
  await expect.poll(async () => (await texts()).flatMap((t) => String(t[2]).split('\n')).sort()).toEqual(['Hello everyone', 'Start editing', '大家好', '开始剪辑'].sort());
  expect(mock.requests).toHaveLength(3);
});

test('连接中断自动重来；失败可一键重试；聊天在刷新后还在', async ({ app, page }) => {
  await setup(app);
  app.errors.length = 0;
  const add = (content: string): MockReply => ({ calls: [{ name: 'apply_edits', args: { label: content, commands: [{ name: 'add_text', params: { content, atMs: 0, durationMs: 800 } }] } }] });
  mock = new MockModel([{ text: '说到一半就断了断了断了', cutAfter: 3 }, add('甲'), { text: '加好了' }, { status: 401, text: 'bad key' }, ({ last }) => { expect(last).toContain('再加乙'); return add('乙'); }, { text: '乙也好了' }]);
  await connect(page, await mock.start());
  await say(page, '加甲');
  await idle(page);
  const log = page.getByRole('log');
  await expect(log).toContainText('连接中断，正在重试');
  await expect(log).not.toContainText('说到一半');
  await expect(card(page)).toContainText('「甲」');
  await card(page).getByRole('button', { name: '应用' }).click();
  await say(page, '再加乙');
  await page.getByRole('alert').getByRole('button', { name: '重试' }).click();
  await expect(card(page)).toContainText('「乙」');
  await idle(page);
  // 重试成功后不留下失败的那次
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(log.getByText('再加乙', { exact: true })).toHaveCount(1);
  await card(page).getByRole('button', { name: '应用' }).click();
  await expect(card(page)).toContainText('已应用');

  await page.evaluate(() => window.opencut.saveNow());
  await page.reload();
  await page.waitForFunction(() => window.opencut?.stores.app.getState().view === 'editor');
  await page.getByTestId('preview-canvas').waitFor();
  if (!await log.isVisible()) await page.keyboard.press('Control+KeyK');
  await expect(log).toContainText('乙也好了');
  mock.add(({ last, body }) => { expect(JSON.stringify(body.messages)).toContain('加甲'); return { text: `记得，${last.includes('接着') ? '我们接着来' : ''}` }; });
  await say(page, '接着');
  await idle(page);
  await expect(log).toContainText('我们接着来');
  expect(app.errors.filter((e) => !/status of 401|ERR_|Failed to load/.test(e))).toEqual([]);
  app.errors.length = 0;
});
