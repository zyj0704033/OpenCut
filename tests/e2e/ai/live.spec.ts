import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Page } from '@playwright/test';
import { call } from '@opencut/core';
import { expect, fixture, test } from '../../support/app.ts';
import { probeFile } from '../../support/video.ts';

// 智能体会找最近在看的窗口，两个用例不能同时开着页面
test.describe.configure({ timeout: 240_000, mode: 'default' });
const bin = join(import.meta.dirname, '../../../packages/cli/src/main.ts');
let client: Client | null = null;
test.afterEach(async () => { await client?.close(); client = null; });

/** 用真实的 MCP 进程连接，与 Claude Code、Codex 的接入方式相同 */
async function connect(baseURL: string, name = 'claude-code', ...extra: string[]) {
  const mcp = client = new Client({ name, version: '1' });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [bin, 'mcp', '--port', new URL(baseURL).port, ...extra], stderr: 'inherit' }));
  return async (tool: string, args: Record<string, unknown> = {}) => {
    const r = await mcp.callTool({ name: tool, arguments: args }, undefined, { timeout: 120_000 }), content = r.content as { type: string; text?: string; data?: string }[];
    return { error: Boolean(r.isError), text: content[0]!.text!, images: content.filter((c) => c.type === 'image').length, get json() { return JSON.parse(content[0]!.text!); } };
  };
}
const add = (content: string, atMs = 0) => ({ label: `加「${content}」`, commands: [{ name: 'add_text', params: { content, atMs, durationMs: 1000 } }] });
const history = (page: Page) => page.evaluate(() => { const { entries, position } = window.opencut.editor.history; return entries.slice(0, position).map((e) => `${e.origin}:${e.label}`); });
const texts = (page: Page) => page.evaluate(() => window.opencut.draft().tracks.flatMap((t) => t.clips).flatMap((c) => (c.type === 'text' ? [c.text.content] : [])));

test('本地智能体与网页实时同步：看现场、编辑、互相知道对方的改动、各自撤销', async ({ app, page, baseURL }, info) => {
  const mcp = await connect(baseURL!);
  await app.newProject({ name: '同步' });
  const imported = await mcp('import_media', { paths: [fixture('counter.mp4')] });
  expect(imported.error, imported.text).toBe(false);
  const assetId = imported.json.assets[0].assetId as string;
  expect(imported.json.assets[0]).toMatchObject({ type: 'video', width: 1280 });
  const added = await mcp('apply_edits', { label: '放上素材', commands: [{ name: 'add_clip', params: { assetId } }, ...add('标题').commands] });
  expect(added.error, added.text).toBe(false);
  // 网页立刻变化，不需要刷新
  await expect(page.locator('[data-clip]')).toHaveCount(2);
  await expect(page.getByRole('button', { name: '本地 Agent：Claude Code' })).toBeVisible();
  expect(await history(page)).toEqual(['ai:导入素材', 'ai:放上素材']);

  // 用户选中片段、移动播放头，智能体能看到
  const clipId = added.json.results[1].clipId as string;
  await page.locator(`[data-clip="${clipId}"]`).click();
  await app.seek(700);
  const state = await mcp('get_editor_state');
  expect(state.text).toMatch(new RegExp(`选中：${clipId}`));
  expect(state.text).toContain('播放头：700ms');
  expect((await mcp('view_frames', { timesMs: [500], height: 180 })).images).toBe(1);

  // 用户手动改过：拦下一次并说明变化，确认后可以继续
  await page.keyboard.press('Delete');
  expect(await texts(page)).toEqual([]);
  const blocked = await mcp('apply_edits', add('第二条'));
  expect(blocked.error).toBe(true);
  expect(blocked.text).toContain(clipId);
  expect(await texts(page)).toEqual([]);
  expect((await mcp('apply_edits', add('第二条'))).error).toBe(false);
  expect(await texts(page)).toEqual(['第二条']);

  // 智能体只能撤销自己的
  expect((await mcp('undo')).text).toContain('第二条');
  expect((await mcp('undo')).text).toContain('不是你做的');
  expect((await history(page)).at(-1)).toMatch(/^user:/);

  // 出错时给出可改正的信息，草稿不变
  const bad = await mcp('apply_edits', { commands: [{ name: 'add_txt', params: {} }] });
  expect(bad.json.error).toMatchObject({ code: 'UNKNOWN_COMMAND' });

  // 命令行看到的是同一份草稿；用户能从面板撤销、暂停
  const cli = (...args: string[]) => promisify(execFile)(process.execPath, [bin, 'live', ...args, '--port', new URL(baseURL!).port], { env: { ...process.env, CLAUDECODE: '', CODEX_HOME: '/x' } });
  const id = (await app.draft()).id;
  await expect(cli('undo')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(id) });
  await cli('no_such_tool', '--draft', id).then(() => { throw new Error('应当失败'); }, (e: { code: number }) => expect(e.code).toBe(1));
  await mcp('apply_edits', add('第三条'));
  expect((await cli('state')).stdout).toContain(`--draft ${id}`);
  expect((await cli('state', '--draft', id)).stdout).toContain('第三条');
  await page.getByRole('button', { name: /^本地 Agent：/ }).click();
  const log = page.getByRole('region', { name: '本地 Agent 的操作' });
  await expect(log).toContainText('加「第三条」');
  await expect(page.getByText(`剪辑草稿「同步」（编号 ${id}）`)).toBeVisible();
  await app.screenshot(info.outputPath('live.png'));
  await log.getByRole('button', { name: '撤销' }).click();
  expect(await texts(page)).toEqual([]);
  await page.getByRole('switch', { name: '允许本地 Agent 编辑' }).click();
  expect((await mcp('get_editor_state')).text).toContain('暂停');
  await page.getByRole('switch', { name: '允许本地 Agent 编辑' }).click();

  // 刷新页面后自动接上
  await page.evaluate(() => window.opencut.saveNow());
  await page.reload();
  await page.getByTestId('preview-canvas').waitFor();
  await expect.poll(async () => (await mcp('get_timeline')).error).toBe(false);
  // 命令行故意写错的工具名、暂停期间都不算页面错误
});

test('智能工具、换草稿保护与导出到本机', async ({ app, page, baseURL }, info) => {
  await app.newProject({ name: '甲' });
  const [asset] = await app.importFixtures('counter.mp4');
  await app.run(call('add_clip', { assetId: asset! }));
  const mcp = await connect(baseURL!, 'codex-mcp-client');
  const smart = (await mcp('list_smart_tools')).json as { name: string }[];
  expect(smart.map((t) => t.name)).toEqual(expect.arrayContaining(['auto_captions', 'analyze_assets', 'talking_head']));
  const color = await mcp('run_smart_tool', { name: 'enhance_voice', params: {} });
  expect(color.error, color.text).toBe(false);
  expect((await history(page)).at(-1)).toMatch(/^ai:/);
  // 只要建议：说明打算怎么做，时间线不变
  const steps = await history(page), advice = await mcp('run_smart_tool', { name: 'enhance_voice', params: {}, suggest: true });
  expect(advice.json, advice.text).toMatchObject({ ok: true, suggestion: true });
  expect(advice.json.commands.length).toBeGreaterThan(0);
  expect(await history(page)).toEqual(steps);
  expect((await mcp('run_smart_tool', { name: 'nope' })).text).toContain('auto_captions');

  // 页面切到后台时照常工作
  const other = await page.context().newPage();
  await other.bringToFront();
  expect((await mcp('view_frames', { timesMs: [0, 1000] })).images).toBe(2);
  await other.close();

  const path = info.outputPath('成片.webm');
  let out = await mcp('export_video', { path, shortSide: 360, toMs: 1000 });
  while (!out.error && out.json.status === 'running') out = await mcp('wait_task', { taskId: out.json.taskId });
  expect(out.error, out.text).toBe(false);
  expect(existsSync(path)).toBe(true);
  expect(Math.abs((await probeFile(path)).durationMs - 1000)).toBeLessThan(80);
  expect((await mcp('export_video', { path })).text).toContain('文件已存在');

  // 用户在同一个网页里换到另一份：查看和修改都停下，不会落到那一份上
  const first = (await app.draft()).id;
  await page.evaluate(() => window.opencut.createProject({ name: '乙' }));
  const second = (await app.draft()).id;
  for (const [tool, args] of [['view_frames', { timesMs: [0] }], ['apply_edits', add('放错地方')], ['apply_edits', add('放错地方')]] as const) {
    const r = await mcp(tool, args);
    expect(r.error).toBe(true);
    expect(r.text).toContain(`「乙」（${second}）`);
  }
  expect(await texts(page)).toEqual([]);

  // 用户另开窗口看甲：智能体接着改甲，不受正在看的乙影响
  const another = await page.context().newPage();
  await another.goto(`/#/p/${first}`);
  await another.getByTestId('preview-canvas').waitFor();
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(async () => (await mcp('get_editor_state')).text).toContain('此刻在看另一份草稿「乙」');
  expect((await mcp('apply_edits', add('放对了'))).error).toBe(false);
  expect(await texts(another)).toEqual(['放对了']);
  expect(await texts(page)).toEqual([]);

  // 明确指定编号才换过去
  expect((await mcp('get_editor_state', { draftId: second })).text).toContain('草稿「乙」');
  expect((await mcp('apply_edits', add('现在是乙'))).error).toBe(false);
  expect(await texts(page)).toEqual(['现在是乙']);
  await another.close();
  const drafts = (await mcp('list_browser_drafts')).json as { draftId: string; name: string }[];
  expect((await mcp('open_draft', { draftId: drafts.find((d) => d.name === '甲')!.draftId })).text).toContain(asset!);
  expect(await texts(page)).toEqual(['放对了']);
  await mcp('create_draft', { name: '丙', ratio: '9:16', fps: 25 });
  expect((await app.draft()).canvas).toMatchObject({ width: 1080, height: 1920, fps: 25 });
});

test('用代码剪辑：脚本一次提交、一步撤销，出错不改动，用户改过后先核对', async ({ app, page, baseURL }) => {
  await app.newProject({ name: '脚本' });
  const [asset] = await app.importFixtures('counter.mp4');
  await app.run(call('add_clip', { assetId: asset! }));
  const mcp = await connect(baseURL!, 'claude-code', '--edit', 'code');
  const steps = (await history(page)).length;
  const r = await mcp('run_script', { label: '每秒一个数', code: `for (let i = 0; i < 5; i++) d.addText({ content: String(i), atMs: i * 1000, durationMs: 800 });\nreturn d.clips('text').length;` });
  expect(r.error, r.text).toBe(false);
  expect(r.json.returned).toBe('5');
  expect(await texts(page)).toEqual(['0', '1', '2', '3', '4']);
  expect((await history(page)).slice(steps)).toEqual(['ai:每秒一个数']);

  const bad = await mcp('run_script', { code: `d.addText({ content: 'x' });\nd.nope();` });
  expect(bad.json.error.line).toBe(2);
  expect(await texts(page)).toHaveLength(5);

  await app.run(call('add_text', { content: '用户加的', atMs: 5000, durationMs: 500 }));
  expect((await mcp('run_script', { code: `d.setTextStyle({ clipIds: d.clips('text').map((c) => c.id), style: { color: '#ff0000' } });` })).text).toContain('用户加的');
  expect((await mcp('run_script', { code: `d.setTextStyle({ clipIds: d.clips('text').map((c) => c.id), style: { color: '#ff0000' } });` })).error).toBe(false);
  await mcp('undo');
  expect(await page.evaluate(() => window.opencut.draft().tracks.flatMap((t) => t.clips).filter((c) => c.type === 'text' && c.text.style.color === '#ff0000').length)).toBe(0);
  await page.evaluate(() => window.opencut.stores.ui.getState().set({ sidePanel: 'ai' }));
  await page.getByRole('tab', { name: '本地 Agent' }).click();
  await expect(page.getByRole('region', { name: '本地 Agent 的操作' })).toContainText('每秒一个数');
});
