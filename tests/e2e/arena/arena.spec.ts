import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Locator, Page } from '@playwright/test';
import { call, type Draft } from '@opencut/core';
import type { AgentInfo, VersionInfo } from '../../../packages/cli/src/arena/protocol.ts';
import { expect, test, type AppDriver } from '../../support/app.ts';

// claude 与 codex 是 tests/support/agents 里的假程序：真的经 MCP 修改草稿，但不调用模型。当前版本会改对，早期版本会改错
test.describe.configure({ timeout: 420_000 });
const OLD = 'before-code-editing', SCRIPTED = 'code-editing-v1', PROMPT = '把标题改成“新品”，颜色改成 #00FF00。';

test.beforeEach(async ({ request, baseURL }) => {
  expect((await request.get(baseURL!)).headers()['content-security-policy'], '不许别的网站嵌入').toBe("frame-ancestors 'self'");
  const agents = await (await request.get(`${baseURL}/api/arena/agents`)).json() as AgentInfo[];
  expect(agents.map((a) => a.version), '只能用假的 Agent 测试，免得花掉模型额度').toEqual(['0.0.0-test', '0.0.0-test']);
});

async function titledDraft(app: AppDriver): Promise<Draft> {
  await app.newProject({ name: '原稿' });
  const [asset] = await app.importFixtures('counter.mp4');
  await app.run(call('add_clip', { assetId: asset! }), call('add_clip', { assetId: asset! }), call('add_text', { content: '旧标题', atMs: 0, durationMs: 3000 }));
  await app.page.evaluate(() => window.opencut.saveNow());
  return app.draft();
}
/** 在 AI 面板的「评测」里把这份草稿存成题目，来到新对比页 */
async function toCase(page: Page): Promise<void> {
  await page.evaluate(() => window.opencut.stores.ui.getState().set({ sidePanel: 'ai' }));
  await page.getByRole('tab', { name: '评测' }).click();
  await page.getByRole('textbox', { name: /^要求/ }).fill(PROMPT);
  await page.getByRole('textbox', { name: /^题目名称/ }).fill('我的标题题');
  await page.getByRole('button', { name: '下一步：选选手' }).click();
  await expect(page.getByRole('checkbox', { name: '我的标题题' })).toBeChecked();
}
async function addContender(page: Page, agent: string, model = ''): Promise<string> {
  await page.getByRole('button', { name: '新增' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: agent }).click();
  await dialog.getByRole('textbox', { name: '模型' }).fill(model);
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(dialog).toHaveCount(0);
  const label = [agent, model, '当前版本'].filter(Boolean).join(' · ');
  await expect(page.getByRole('checkbox', { name: label, exact: true })).toBeChecked();
  return label;
}
const load = (page: Page, id: string) => page.evaluate((i) => window.opencut.services().projects.load(i), id) as Promise<Draft | null>;
const title = (d: Draft | null) => d!.tracks.flatMap((t) => t.clips).flatMap((c) => (c.type === 'text' ? [c.text.content] : [])).join();
const columns = (page: Page) => page.getByRole('article');
/** 每一栏正在显示的草稿。看地址而不是里面的页面：剪完时会换成回看用的画面，那一刻里面是空的 */
const shownIds = (page: Page) => page.locator('article iframe').evaluateAll((list) => list.map((f) => /#\/p\/(\w+)/.exec((f as HTMLIFrameElement).src)![1]!));
const settled = (page: Page) => expect(page.getByRole('region', { name: '投票', exact: true })).toBeVisible({ timeout: 120_000 });
/** 盲评时页面上哪里都不能看出是谁剪的，包括提示文字和属性 */
async function expectSealed(page: Page): Promise<void> {
  await expect(page.getByRole('switch', { name: '盲评' })).toBeChecked();
  // 一次读完：正在剪的画面剪完时会换成回看用的
  const html = await page.evaluate(() => [document, ...[...document.querySelectorAll('iframe')].flatMap((f) => f.contentDocument ?? [])].map((d) => d.body?.innerHTML ?? '').join());
  expect(html).not.toMatch(/Claude|Codex|当前版本|before-code|标题改好了|应该改好了|\$0|用时<|自动核对|处不对/);
}
const button = (scope: Page | Locator, name: string | RegExp) => scope.getByRole('button', { name });

test('新旧两个版本自动对比：存题、运行、盲评、揭晓、成绩单、采用', async ({ app, page, baseURL }, info) => {
  const original = await titledDraft(app);
  await toCase(page);
  // 第一次使用已经备好新旧两位选手；再加一道能自动核对的内置题
  await expect(page.getByRole('checkbox', { name: 'Claude Code · 当前版本' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: `Claude Code · ${OLD}` })).toBeChecked();
  await page.getByRole('checkbox', { name: '改标题', exact: true }).click();
  await expect(page.getByText('2 道题 × 2 位选手 × 1 次')).toBeVisible();
  await expect(page.getByText('只有「版本」不同，差别就来自它。')).toBeVisible();
  await app.screenshot(info.outputPath('1-新对比.png'));
  await button(page, '开始对比').click();
  await expect(page.getByRole('navigation', { name: '这一轮的题目' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('article iframe')).toHaveCount(2, { timeout: 60_000 });
  await expectSealed(page);
  await app.screenshot(info.outputPath('2-进行中.png'));

  const versions = await page.evaluate(async () => (await fetch('/api/arena/versions')).json() as Promise<VersionInfo[]>), now = versions[0]!.commit.slice(0, 7);
  for (const [name, wanted] of [['我的标题题', '新品'], ['改标题', '新品发布']] as const) {
    await page.getByRole('navigation', { name: '这一轮的题目' }).getByRole('button', { name }).click();
    await settled(page);
    await expect(page.locator('article iframe')).toHaveCount(2);
    const ids = await shownIds(page), titles = await Promise.all(ids.map(async (id) => title(await load(page, id))));
    expect([...titles].sort()).toEqual(['写错了', wanted].sort());
    await expectSealed(page);
    if (name === '我的标题题') {
      await app.screenshot(info.outputPath('3-盲评.png'));
      // 刷新后左右不变，仍然看不出是谁
      await page.reload();
      await settled(page);
      await expect(page.locator('article iframe')).toHaveCount(2);
      await expect.poll(() => shownIds(page)).toEqual(ids);
      await expectSealed(page);
    }

    const right = titles.indexOf(wanted), letter = 'AB'[right]!;
    await page.getByRole('textbox', { name: '备注' }).fill('标题对了');
    await button(page, `${letter} 更好`).click();
    await expect(page.getByRole('region', { name: '投票结果' })).toContainText(`你选了 ${letter}（Claude Code · ${now}`);
    await expect(columns(page).nth(right)).toContainText(now);
    await expect(columns(page).nth(1 - right)).toContainText(OLD);
    const data = page.getByRole('region', { name: '数据对照' }), cells = (row: string) => data.locator('tr', { has: page.getByRole('rowheader', { name: row, exact: true }) }).getByRole('cell');
    // 旧版本用的是它自己的工具，想换草稿被拦下
    await expect(cells('操作次数')).toHaveText(right ? [/^3/, /^2/] : [/^2/, /^3/]);
    await expect(cells('出错次数').nth(1 - right)).toHaveText('1');
    await expect(cells('token').nth(right)).toContainText('1000');
    await expect(cells('费用').nth(right)).toContainText('$0.02');
    await cells('过程').nth(1 - right).locator('summary').click();
    await expect(cells('过程').nth(1 - right)).toContainText('不能换草稿');
    if (name === '改标题') { await expect(cells('核对结果').nth(right)).toHaveText('通过'); await expect(cells('核对结果').nth(1 - right)).toContainText('标题文字不对'); }
    await app.screenshot(info.outputPath(`4-揭晓-${name}.png`));
  }

  await button(page.getByRole('navigation', { name: '评测' }), '成绩单').click();
  const check = async () => {
    const row = (name: string | RegExp) => page.getByRole('row', { name });
    const [good, bad] = [row(new RegExp(`^Claude Code · ${now}`)), row(new RegExp(`^Claude Code · ${OLD}`))];
    await expect(page.getByRole('row')).toHaveCount(3);
    await expect(good).toContainText('通过1/1'); await expect(good).toContainText('胜率100%（2 票）'); await expect(good).toContainText('平均 token1000'); await expect(good).toContainText('平均费用$0.02');
    await expect(bad).toContainText('通过0/1'); await expect(bad).toContainText('胜率0%（2 票）'); await expect(bad).toContainText('平均 token2000'); await expect(bad).toContainText('平均费用$0.05');
    await expect(good.getByRole('button', { name: /改标题：核对 1 次，通过 1 次，胜 1 平 0 负 0/ })).toBeVisible();
    await expect(bad.getByRole('button', { name: /改标题：核对 1 次，通过 0 次，胜 0 平 0 负 1/ })).toBeVisible();
    await expect(good.getByRole('button', { name: /我的标题题：跑了 1 次，胜 1 平 0 负 0/ })).toBeVisible();
  };
  await check();
  await page.reload();
  await check();
  await app.screenshot(info.outputPath('5-成绩单.png'));

  // 从格子回看，与上一版并排；采用后成为普通草稿
  await button(page, /我的标题题：.*回看成片/).first().click();
  await expect(page.locator('article iframe')).toHaveCount(2);
  const at = (await Promise.all((await shownIds(page)).map(async (id) => title(await load(page, id))))).indexOf('新品');
  await button(page, `采用 ${'AB'[at]}`).click();
  await page.getByRole('button', { name: '打开', exact: true }).click();
  await page.getByTestId('preview-canvas').waitFor();
  const adopted = await app.draft();
  expect(adopted.id).toMatch(/^draft_/);
  expect(title(adopted)).toBe('新品');
  expect(await load(page, original.id)).toEqual(original);

  // 首页和给 Agent 的草稿列表里都只有普通草稿
  await page.evaluate(() => window.opencut.closeProject());
  await expect(page.getByText(adopted.name).first()).toBeVisible();
  await expect(page.getByText('写错了')).toHaveCount(0);
  const mcp = new Client({ name: 'claude-code', version: '1' });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, '../../../packages/cli/src/main.ts'), 'mcp', '--port', new URL(baseURL!).port], stderr: 'inherit' }));
  try {
    const { content } = await mcp.callTool({ name: 'list_browser_drafts', arguments: {} }) as { content: { text: string }[] };
    expect((JSON.parse(content[0]!.text) as { draftId: string }[]).map((d) => d.draftId).sort()).toEqual([original.id, adopted.id].sort());
  } finally { await mcp.close(); }
  await page.evaluate((id) => window.opencut.openProject(id), original.id);
  await page.evaluate(() => window.opencut.stores.ui.getState().set({ sidePanel: 'ai' }));
  await page.getByRole('tab', { name: '评测' }).click();
  await expect(page.getByText(/^Claude Code · \w{7}.* 胜 2$/)).toBeVisible();
  await app.screenshot(info.outputPath('6-窄栏.png'));
});

test('会写脚本的旧版本也能改对；只跑新版本时自动和以前的成绩并排；投完去下一组', async ({ app, page }, info) => {
  // 旧版 Chrome 没有 moveBefore：正在剪的画面留在后台，不会因为挪动而重新加载
  await page.addInitScript(() => { Reflect.deleteProperty(Element.prototype, 'moveBefore'); });
  await app.newProject({ name: '原稿' });
  await page.evaluate(() => window.opencut.openArena());
  // 「常见的比法」点几次都不会多出一样的选手
  await expect(page.getByRole('checkbox', { name: `Claude Code · ${OLD}` })).toBeChecked({ timeout: 60_000 });
  await page.getByText('常见的比法').click();
  for (let i = 0; i < 2; i++) await button(page, /换个模型/).click();
  await expect(page.getByRole('checkbox', { name: /^Claude Code/ })).toHaveCount(4);
  await button(page, /新版本 对 旧版本/).click();
  await expect(page.getByRole('checkbox', { name: /^Claude Code/, checked: true })).toHaveCount(2);
  // 旧版本是历史里最近的标签，会随发布变化
  await page.getByRole('checkbox', { name: /^Claude Code(?!.*当前版本)/, checked: true }).click();
  await expect(page.getByRole('checkbox', { name: /^Claude Code/, checked: true })).toHaveCount(1);

  await button(page, '新增').click();
  const dialog = page.getByRole('dialog');
  await button(dialog, 'OpenCut 版本').click();
  await app.screenshot(info.outputPath('7-选版本.png'));
  await page.getByRole('menuitemcheckbox', { name: new RegExp(SCRIPTED) }).click();
  await button(dialog, '保存').click();
  await expect(page.getByRole('checkbox', { name: `Claude Code · ${SCRIPTED}` })).toBeChecked();
  await page.getByRole('checkbox', { name: '改标题', exact: true }).click();
  await page.getByRole('radiogroup', { name: '每题跑几次' }).getByRole('radio', { name: '2' }).click();
  await button(page, '开始对比').click();
  await expect(page.getByText('正在后台剪，剪完就能看')).toHaveCount(2, { timeout: 60_000 });
  await settled(page);
  await expect(page.locator('article iframe')).toHaveCount(2);
  for (const id of await shownIds(page)) expect(title(await load(page, id))).toBe('新品发布');
  await expect(page.getByRole('radio', { name: '第 2 次 •' })).toBeVisible({ timeout: 120_000 });

  // 很宽的窗口里，各区块左右对齐
  await page.setViewportSize({ width: 1920, height: 1080 });
  const [bar, sealed] = [await page.getByRole('group', { name: '同步播放' }).boundingBox(), await page.getByText('会在投票后显示').boundingBox()];
  expect([sealed!.x, sealed!.width]).toEqual([bar!.x, bar!.width]);
  await app.screenshot(info.outputPath('7-很宽的窗口.png'));
  await page.setViewportSize({ width: 1440, height: 900 });

  // 没揭晓时采用，草稿名里看不出是谁
  await button(page, '采用 A').click();
  await expect(page.getByText('已存成草稿')).toBeVisible();
  expect((await page.evaluate(async () => (await window.opencut.services().projects.list()).map((p) => p.name))).sort()).toEqual(['原稿', '改标题 作品 A'].sort());
  await button(page, 'A 更好').click();
  const checks = page.getByRole('region', { name: '数据对照' }).locator('tr', { hasText: '核对结果' }).getByRole('cell');
  await expect(checks).toHaveText(['通过', '通过']);
  await expect(page.getByRole('radio', { name: '第 1 次 ✓' })).toBeVisible();
  await expect(columns(page).filter({ hasText: '当前版本' })).toHaveCount(1);
  await app.screenshot(info.outputPath('8-投完一组.png'));
  await button(page, '下一组').click();
  await expect(page.getByRole('radio', { name: /^第 2 次/ })).toBeChecked();
  await expectSealed(page);
  await button(page, '差不多').click();
  await expect(checks).toHaveText(['通过', '通过']);
  await expect(button(page, '下一组')).toHaveCount(0);

  // 只选一位：以前的成绩自动拿来对照，照样盲评；删除只删这一次的
  await button(page.getByRole('navigation', { name: '评测' }), '新对比').click();
  await page.getByRole('checkbox', { name: `Claude Code · ${SCRIPTED}` }).click();
  await page.getByRole('radiogroup', { name: '每题跑几次' }).getByRole('radio', { name: '1' }).click();
  await expect(page.getByText('剪完后自动和以前的成绩并排')).toBeVisible();
  await app.screenshot(info.outputPath('9-只选一位.png'));
  await button(page, '开始对比').click();
  await settled(page);
  await expect(columns(page)).toHaveCount(2);
  await expectSealed(page);
  await button(page, 'B 更好').click();
  await expect(columns(page).filter({ hasText: SCRIPTED })).toHaveCount(1);
  await app.screenshot(info.outputPath('10-和旧成绩并排.png'));
  await button(page, '删除').click();
  await expect(page.getByRole('dialog')).toContainText('这 1 份');
  await button(page.getByRole('dialog'), '删除').click();
  await expect(page.getByRole('row')).toHaveCount(3);
});

test('手动运行：在终端里执行给出的命令；剪完后同步播放', async ({ app, page }) => {
  await titledDraft(app);
  await toCase(page);
  await page.getByRole('checkbox', { name: `Claude Code · ${OLD}` }).click();
  await addContender(page, 'Codex');
  await page.getByRole('radio', { name: '手动' }).click();
  await button(page, '开始对比').click();
  await expect(button(page, '剪完了')).toHaveCount(2, { timeout: 60_000 });
  for (const name of [/^Claude Code/, /^Codex/]) {
    const column = page.getByRole('article', { name }), command = await column.locator('code').textContent();
    // 与用户一样粘贴到终端里运行，只是命令换成假的
    await new Promise<void>((done, reject) => execFile('sh', ['-c', command!], { env: { ...process.env, PATH: `${join(import.meta.dirname, '../../support/agents')}:${process.env.PATH}` }, timeout: 60_000 }, (e, _out, err) => (e ? reject(new Error(err || e.message)) : done())));
    await expect(column).toContainText('改标题');
    await button(column, '剪完了').click();
  }
  await settled(page);
  await expect(page.locator('article iframe')).toHaveCount(2);
  expect(await Promise.all((await shownIds(page)).map(async (id) => title(await load(page, id))))).toEqual(['新品', '新品']);

  // 两边一起播放：时间一致，画面也是同一帧
  const bar = page.getByRole('group', { name: '同步播放' }), player = () => page.locator('article iframe').evaluateAll((list) => list.map((f) => { const { timeMs, playing } = (f as HTMLIFrameElement & { contentWindow: Window }).contentWindow.opencut.stores.playback.getState(); return { timeMs, playing }; }));
  await expect(button(bar, '一起播放')).toBeEnabled();
  await button(bar, '一起播放').click();
  await expect.poll(async () => (await player()).every((p) => p.playing && p.timeMs > 300)).toBe(true);
  // 在页面里取样，两边读的是同一时刻
  const gaps = await page.evaluate(async () => {
    const stores = [...document.querySelectorAll('article iframe')].map((f) => (f as HTMLIFrameElement & { contentWindow: Window }).contentWindow.opencut.stores.playback), out: number[] = [];
    for (let i = 0; i < 20; i++) { const [a, b] = stores.map((s) => s.getState()); if (a!.playing && b!.playing) out.push(Math.abs(a!.timeMs - b!.timeMs)); await new Promise((r) => setTimeout(r, 100)); }
    return out;
  });
  console.log('同步误差（毫秒）', gaps.map(Math.round).join(' '));
  expect(gaps.length).toBeGreaterThan(4);
  expect(gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)]).toBeLessThan(300);
  if (await button(bar, '暂停').isVisible()) await page.keyboard.press('Space');
  await expect.poll(async () => (await player()).some((p) => p.playing)).toBe(false);
  // 停下就在同一刻，不用再对齐
  await expect.poll(async () => { const [a, b] = await player(); return a!.timeMs === b!.timeMs && a!.timeMs > 0; }).toBe(true);
  const colors = () => page.locator('article iframe').evaluateAll((list) => Promise.all(list.map(async (f) => { const p = (f as HTMLIFrameElement & { contentWindow: Window }).contentWindow.opencut.services().media.player; let bits = ''; for (let k = 0; k < 12; k++) bits += parseInt((await p.pickColor((k + 0.5) / 12, 0.95))!.slice(3, 5), 16) > 128 ? 1 : 0; return bits; })));
  await expect.poll(async () => { const [a, b] = await colors(); return a === b && a!.includes('1'); }).toBe(true);

  // 按收到的操作统计；手动运行没有费用
  await button(page, '差不多').click();
  const data = page.getByRole('region', { name: '数据对照' });
  await expect(data.locator('tr', { hasText: '操作次数' }).getByRole('cell')).toHaveText(['2', '2']);
  await expect(data.locator('tr', { hasText: '费用' }).getByRole('cell')).toHaveText(['—', '—']);
});

test('停止与刷新：没跑完的标为中断，不计成绩，重跑后照常完成；不受用户自己的 Agent 影响', async ({ app, page, baseURL }, info) => {
  await titledDraft(app);
  await toCase(page);
  await page.getByRole('checkbox', { name: 'Claude Code · 当前版本' }).click();
  await page.getByRole('checkbox', { name: `Claude Code · ${OLD}` }).click();
  await addContender(page, 'Claude Code', 'slow');
  await addContender(page, 'Codex', 'slow');
  await button(page, '开始对比').click();
  const column = (name: RegExp) => page.getByRole('article', { name });
  // 关掉盲评才看得到谁在剪、才能单独停下
  await page.getByRole('switch', { name: '盲评' }).click({ timeout: 60_000 });
  await expect(column(/^Codex/)).toContainText('查看草稿', { timeout: 60_000 });
  // 用户自己的 Agent 这时来操作：不会落到选手的草稿上
  const mine = new Client({ name: 'claude-code', version: '1' });
  await mine.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, '../../../packages/cli/src/main.ts'), 'mcp', '--port', new URL(baseURL!).port], stderr: 'inherit' }));
  try {
    for (const [name, args] of [['get_editor_state', {}], ['run_script', { code: "d.addText({ content: '乱入', atMs: 0, durationMs: 1000 })" }], ['get_editor_state', { draftId: (await shownIds(page))[0]! }]] as const) {
      const r = await mine.callTool({ name, arguments: args }) as { isError?: boolean; content: { text: string }[] };
      expect([r.isError, r.content[0]!.text]).toEqual([true, expect.stringContaining('评测')]);
    }
  } finally { await mine.close(); }
  await app.screenshot(info.outputPath('2-进行中（公开）.png'));
  await button(column(/^Codex/), '停止').click();
  await expect(column(/^Codex/)).toContainText('中断了');
  await expect(column(/^Codex/)).toContainText('已停止');
  await expect(column(/^Claude Code/)).toContainText('正在剪');

  await page.reload();
  await expect(column(/^Claude Code/)).toContainText('页面在中途关闭或刷新了', { timeout: 60_000 });
  await expect(page.locator('article iframe')).toHaveCount(2);
  // 等过了原本该改完的时间：Agent 已随页面一起停下，没有改到草稿
  await page.waitForTimeout(12_000);
  const read = async () => Promise.all((await shownIds(page)).map(async (id) => title(await load(page, id))));
  expect(await read()).toEqual(['旧标题', '旧标题']);
  await button(page.getByRole('navigation', { name: '评测' }), '成绩单').click();
  await expect(page.getByText('还没有成绩')).toBeVisible();
  await page.goBack();

  for (const name of [/^Claude Code/, /^Codex/]) await button(column(name), '重跑').click();
  await settled(page);
  await expect(page.locator('article iframe')).toHaveCount(2);
  expect(await read()).toEqual(['新品', '新品']);
});
