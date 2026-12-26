import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpeg from 'ffmpeg-static';
import type { Page } from '@playwright/test';
import type { Clip, Graphic } from '@opencut/core';
import { expect, test, type AppDriver } from '../../support/app.ts';
import { clip, clipOf, inspector, select, steps } from '../workspace/helpers.ts';

/** 界面上的动效：本机渲染接口用可控的假实现，返回事先生成的透明视频 */
const SHOTS = process.env.SHOTS;
let dir = '';
const video = (name: string): Buffer => readFileSync(join(dir, `${name}.webm`));
test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'opencut-graphic-'));
  const make = (name: string, color: string, seconds: number) => {
    const r = spawnSync(ffmpeg as unknown as string, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=black@0:s=640x360:r=30:d=${seconds},format=rgba,drawbox=x=220:y=130:w=200:h=100:color=${color}@1:t=fill:replace=1`, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-deadline', 'realtime', '-b:v', '300k', join(dir, `${name}.webm`)], { encoding: 'utf8' });
    if (r.status) throw new Error(r.stderr);
  };
  make('red', 'red', 3); make('blue', 'blue', 3); make('long', 'lime', 4);
  // 静图：绿块，与整段画面的颜色都不同
  const r = spawnSync(ffmpeg as unknown as string, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black@0:s=640x360,format=rgba,drawbox=x=220:y=130:w=200:h=100:color=0x00c800@1:t=fill:replace=1', '-frames:v', '1', join(dir, 'still.png')], { encoding: 'utf8' });
  if (r.status) throw new Error(r.stderr);
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Fake { status: 'ready' | 'missing' | 'offline'; result: 'done' | 'failed' | 'untrusted'; file: string; hold: boolean; requests: { graphic: Graphic; trust?: boolean }[]; /** 只画一帧的请求 */ stills: { graphic: Graphic; stillsMs: number[]; trust?: boolean }[]; aborted: number; release(): void }
declare global { interface Window { fake: Fake } }
async function install(page: Page): Promise<void> {
  await page.addInitScript((still) => {
    const real = window.fetch.bind(window), waiting: (() => void)[] = [];
    const fake: Fake = window.fake = { status: 'ready', result: 'done', file: 'blue', hold: false, requests: [], stills: [], aborted: 0, release: () => { fake.hold = false; waiting.splice(0).forEach((f) => f()); } };
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes('/api/graphic/') || url.includes('/file/')) return real(input, init);
      if (fake.status === 'offline') throw new TypeError('Failed to fetch');
      if (url.endsWith('/status')) return Response.json({ ready: fake.status === 'ready', workspace: '/home/me/.opencut/graphics', version: fake.status === 'ready' ? '4.0.0' : null, install: 'npm install --prefix ~/.opencut/graphics remotion@4 @remotion/bundler@4 @remotion/renderer@4 react@19 react-dom@19' });
      const body = JSON.parse(String(init!.body)) as Fake['stills'][number], { result, file } = fake;
      if (body.stillsMs) {
        fake.stills.push(body);
        const event = result === 'untrusted' && !body.trust ? { type: 'untrusted' } : result === 'failed' ? { type: 'failed', message: 'rows 里没有可画的数据', hint: '至少留一行', at: 'index.tsx:12' } : { type: 'stills', images: body.stillsMs.map(() => still) };
        return new Response(`${JSON.stringify(event)}\n`, { headers: { 'content-type': 'application/x-ndjson' } });
      }
      fake.requests.push(body);
      const text = new TextEncoder();
      return new Response(new ReadableStream({
        async start(c) {
          const send = (e: object) => c.enqueue(text.encode(`${JSON.stringify(e)}\n`));
          init!.signal?.addEventListener('abort', () => { fake.aborted++; try { c.error(init!.signal!.reason); } catch { /* 已结束 */ } });
          if (result === 'untrusted' && !body.trust) { send({ type: 'untrusted' }); c.close(); return; }
          send({ type: 'progress', stage: 'bundle', ratio: 1 }); send({ type: 'progress', stage: 'render', ratio: 0.4 });
          if (fake.hold) await new Promise<void>((r) => { waiting.push(r); });
          if (init!.signal?.aborted) return;
          if (result === 'failed') send({ type: 'failed', message: 'rows 里没有可画的数据', hint: '至少留一行', at: 'index.tsx:12' });
          else send({ type: 'done', file, graphic: { ...body.graphic, engineVersion: '4.0.0' } });
          c.close();
        },
      }), { headers: { 'content-type': 'application/x-ndjson' } });
    };
  }, readFileSync(join(dir, 'still.png')).toString('base64'));
  await page.route('**/api/graphic/file/*', (route) => route.fulfill({ body: video(route.request().url().split('/').pop()!), contentType: 'video/webm' }));
}
const shot = async (page: Page, name: string): Promise<void> => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }); };
const fake = (page: Page, change: Partial<Pick<Fake, 'status' | 'result' | 'file' | 'hold'>>) => page.evaluate((c) => { Object.assign(window.fake, c); }, change);
const requests = (page: Page) => page.evaluate(() => window.fake.requests);

/** 一段口播在主轨，动效在 1–4 秒，「重点」在第 2 秒说出 */
async function setup(app: AppDriver, talk = 'counter.mp4'): Promise<{ clipId: string; talkId: string }> {
  await install(app.page);
  await app.newProject({ name: '季度汇报', ratio: '16:9' });
  const [talkId] = await app.importFixtures(talk) as [string];
  const words = [['大家好', 200, 900], ['今天说', 1000, 1900], ['重点', 2000, 2600], ['增长', 2700, 3400]].map(([text, startMs, endMs]) => ({ text, startMs, endMs }));
  await app.run({ name: 'set_asset_analysis', params: { assetId: talkId, analysis: { transcript: [{ startMs: 200, endMs: 3400, text: '大家好今天说重点增长', words }] } } }, { name: 'add_clip', params: { assetId: talkId } });
  const graphic = {
    engine: 'remotion', files: { 'index.tsx': "import { AbsoluteFill } from 'remotion';\n\nexport default function Growth({ title }: { title: string }) {\n  return <AbsoluteFill>{title}</AbsoluteFill>;\n}\n", 'parts/bar.tsx': 'export const Bar = () => null;\n' },
    width: 640, height: 360, fps: 30, durationMs: 3000,
    props: { title: '营收增长', value: 30, showGrid: true, color: '#ff5533', style: 'bar', hitMs: 1000, rows: [{ name: '一季度', value: 12, color: '#2fd6c3' }, { name: '二季度', value: 18, color: '#ffb547' }] },
    params: [
      { key: 'title', label: '标题', type: 'text' }, { key: 'value', label: '增长率', type: 'number', min: 0, max: 100, step: 1, unit: '%' }, { key: 'showGrid', label: '显示网格', type: 'boolean' }, { key: 'color', label: '主色', type: 'color' },
      { key: 'style', label: '图表样式', type: 'select', options: [{ value: 'bar', label: '柱状' }, { value: 'line', label: '折线' }] }, { key: 'hitMs', label: '数字出现', type: 'time', anchor: { assetId: talkId, sourceMs: 2000, text: '重点增长' } },
      { key: 'rows', label: '数据', type: 'table', columns: [{ key: 'name', label: '季度', type: 'text' }, { key: 'value', label: '数值', type: 'number' }, { key: 'color', label: '颜色', type: 'color' }] },
    ],
  };
  const key = await app.page.evaluate(async () => { const b = await (await fetch('/api/graphic/file/red')).blob(); return window.opencut.services().files.put(b); });
  const r = await app.run({ name: 'add_asset', params: { type: 'video', name: '营收增长图', source: { kind: 'file', key }, mimeType: 'video/webm', durationMs: 3000, width: 640, height: 360, fps: 30, codec: 'vp09.00.10.08', hasAlpha: true, graphic } }, { name: 'add_clip', params: { assetId: '$0.assetId', atMs: 1000, trackId: 'overlay' } });
  const clipId = String(r[1]!.clipId);
  await select(app, clipId);
  await app.seek(2000);
  return { clipId, talkId };
}
const panel = (page: Page) => page.getByTestId('graphic-tab');
const graphicNow = async (app: AppDriver, id: string): Promise<Graphic> => { const draft = await app.draft(), c = clipOf(draft, id) as Extract<Clip, { type: 'video' }>; return draft.assets[c.assetId]!.graphic!; };

test('选中动效后先看到参数；改完停手自动更新画面，一步撤销', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app);
  await expect(inspector(page).getByRole('tab').first()).toHaveText('动效');
  await expect(inspector(page).getByRole('tab', { name: '动效' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel(page).getByLabel('标题', { exact: true })).toHaveValue('营收增长');
  expect((await app.pixel(0.5, 0.5))[0]).toBeGreaterThan(180);
  await shot(page, '01-params');
  await app.run({ name: 'set_properties', params: { clipIds: [clipId], properties: { 'transform.x': 0.1 } } });
  const before = await steps(page), old = await clip<'video'>(app, clipId);

  await fake(page, { hold: true });
  await panel(page).getByLabel('标题', { exact: true }).fill('利润增长');
  await expect(page.getByText('停手后更新整段')).toBeVisible();
  await expect(page.getByText(/正在更新画面 · 绘制画面 \d+%/)).toBeVisible();
  await shot(page, '02-rendering');
  // 渲染期间草稿还是旧的；眼前这一帧已经是改动后的预览
  expect((await graphicNow(app, clipId)).props.title).toBe('营收增长');
  await expect.poll(async () => (await app.pixel(0.6, 0.5))[1]).toBeGreaterThan(150);
  // 接着改另一项：放弃刚才的渲染，合在一起重新来
  await panel(page).getByRole('switch', { name: '显示网格' }).click();
  await expect.poll(() => page.evaluate(() => window.fake.aborted)).toBe(1);
  await expect.poll(async () => (await requests(page)).length).toBe(2);
  await page.evaluate(() => window.fake.release());
  await expect.poll(async () => (await graphicNow(app, clipId)).props.title).toBe('利润增长');
  expect((await requests(page))[1]!.graphic.props).toMatchObject({ title: '利润增长', showGrid: false, value: 30 });
  const next = await clip<'video'>(app, clipId);
  expect({ ...next, assetId: '' }).toEqual({ ...old, assetId: '' });
  expect(await steps(page)).toBe(before + 1);
  await expect(page.getByText('画面已更新')).toBeVisible();
  await expect.poll(async () => (await app.pixel(0.6, 0.5))[2]).toBeGreaterThan(180);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.opencut.runAction('edit.undo'));
  expect((await graphicNow(app, clipId)).props).toMatchObject({ title: '营收增长', showGrid: true });
  await expect.poll(async () => (await app.pixel(0.6, 0.5))[0]).toBeGreaterThan(180);
});

test('每种参数都能改；数据表增删改行；改回原值不重做', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app), p = panel(page);
  await fake(page, { hold: true });
  await p.getByRole('textbox', { name: '增长率数值' }).fill('45');
  await p.getByRole('textbox', { name: '增长率数值' }).press('Enter');
  await p.getByRole('button', { name: '图表样式' }).click();
  await page.getByRole('menuitemcheckbox', { name: '折线' }).click();
  await p.getByRole('button', { name: '主色', exact: true }).click();
  await page.getByRole('textbox', { name: '色值' }).fill('#3478f6');
  await page.getByRole('textbox', { name: '色值' }).press('Enter');
  await page.keyboard.press('Escape');
  await p.getByRole('button', { name: '添加一行' }).click();
  await p.getByLabel('第 3 行季度').fill('三季度');
  await p.getByRole('textbox', { name: '第 3 行数值' }).fill('25');
  await p.getByRole('textbox', { name: '第 3 行数值' }).press('Enter');
  await p.getByRole('button', { name: '删除第 1 行' }).click();
  await shot(page, '03-table');
  await expect.poll(async () => (await requests(page)).at(-1)?.graphic.props).toMatchObject({ value: 45, style: 'line', color: '#3478f6', rows: [{ name: '二季度', value: 18 }, { name: '三季度', value: 25 }] });
  await page.getByRole('button', { name: '放弃改动' }).click();
  await expect(p.getByRole('textbox', { name: '增长率数值' })).toHaveValue('30');
  await expect(p.getByLabel('第 1 行季度')).toHaveValue('一季度');
  const count = (await requests(page)).length;
  await p.getByLabel('标题', { exact: true }).fill('营收');
  await p.getByLabel('标题', { exact: true }).fill('营收增长');
  await expect(page.getByText('改动后画面自动更新')).toBeVisible();
  expect((await requests(page)).length).toBe(count);
  expect((await graphicNow(app, clipId)).props.value).toBe(30);
});

test('渲染失败说清原因并保留旧画面，可以重试', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app);
  await fake(page, { result: 'failed' });
  await panel(page).getByLabel('标题', { exact: true }).fill('新标题');
  const alert = inspector(page).getByRole('alert');
  await expect(alert).toContainText('rows 里没有可画的数据（index.tsx:12）。至少留一行。仍在使用原来的画面。');
  await expect(panel(page).getByLabel('标题', { exact: true })).toHaveValue('新标题');
  await shot(page, '04-failed');
  expect((await graphicNow(app, clipId)).props.title).toBe('营收增长');
  await fake(page, { result: 'done' });
  await alert.getByRole('button', { name: '重试' }).click();
  await expect.poll(async () => (await graphicNow(app, clipId)).props.title).toBe('新标题');
});

test('没装 Remotion 或没有本机服务：照常显示参数，说明怎么办', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app);
  await select(app); await fake(page, { status: 'missing' }); await select(app, clipId);
  await expect(panel(page).getByRole('heading', { name: '安装 Remotion 后才能改参数' })).toBeVisible();
  await expect(panel(page).getByText('npm install --prefix')).toBeVisible();
  await expect(panel(page).getByRole('link', { name: '查看条款' })).toHaveAttribute('href', /remotion\.dev/);
  await expect(panel(page).getByLabel('标题', { exact: true })).toHaveValue('营收增长');
  await expect(panel(page).locator('[inert]')).toHaveCount(1);
  await shot(page, '05-missing');
  await fake(page, { status: 'offline' });
  await panel(page).getByRole('button', { name: '重新检查' }).click();
  await expect(panel(page).getByRole('heading', { name: '没有连上本机服务' })).toBeVisible();
  await shot(page, '06-offline');
  expect((await app.pixel(0.5, 0.5))[0]).toBeGreaterThan(180);
  // 回到窗口时自动发现已经装好
  await fake(page, { status: 'ready' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(panel(page).locator('[inert]')).toHaveCount(0);
});

test('来自别处的代码：默认不运行，看过并同意后才渲染', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app);
  await fake(page, { result: 'untrusted' });
  await panel(page).getByLabel('标题', { exact: true }).fill('新标题');
  const dialog = page.getByRole('dialog', { name: '要运行这段代码吗？' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: '不运行' })).toBeFocused();
  await shot(page, '07-trust');
  await dialog.getByRole('button', { name: /查看代码/ }).click();
  await expect(dialog.getByText('export default function Growth')).toBeVisible();
  await shot(page, '08-trust-source');
  await dialog.getByRole('button', { name: '不运行' }).click();
  await expect(inspector(page).getByRole('alert')).toContainText('还没有同意运行这段代码');
  await shot(page, '09-blocked');
  expect((await requests(page)).some((r) => r.trust)).toBe(false);
  expect((await graphicNow(app, clipId)).props.title).toBe('营收增长');
  await inspector(page).getByRole('button', { name: '查看代码并决定' }).click();
  await dialog.getByRole('button', { name: '运行并更新画面' }).click();
  await expect.poll(async () => (await graphicNow(app, clipId)).props.title).toBe('新标题');
  expect((await requests(page)).at(-1)!.trust).toBe(true);
});

test('时刻：显示对应的话，用播放头位置，剪辑变动后一点就对齐', async ({ app }) => {
  const { page } = app, { clipId, talkId } = await setup(app), p = panel(page);
  await expect(p.getByText('重点增长')).toBeVisible();
  await app.seek(2800);
  await p.getByRole('button', { name: '用播放头位置' }).click();
  await expect.poll(async () => (await graphicNow(app, clipId)).props.hitMs).toBe(1800);
  expect((await graphicNow(app, clipId)).params.find((x) => x.key === 'hitMs')!.anchor).toEqual({ assetId: talkId, sourceMs: 2800, text: '增长' });
  // 前面剪掉半秒口播，动效没有跟着动：那句话还在它的范围内，改时刻重做
  await app.run({ name: 'trim_clip', params: { clipId: (await app.draft()).tracks.find((t) => t.main)!.clips[0]!.id, startMs: 500 } });
  const shifted = await clip<'video'>(app, clipId);
  if (shifted.startMs !== 1000) await app.run({ name: 'move_clips', params: { moves: [{ clipId, startMs: 1000 }] } });
  const notice = p.getByText('口播剪过之后，画面里的时刻对不上了');
  await expect(notice).toBeVisible();
  await shot(page, '10-realign');
  await p.getByRole('button', { name: '重新对齐' }).click();
  await expect.poll(async () => (await graphicNow(app, clipId)).props.hitMs).toBe(1300);
  await expect(notice).toBeHidden();
  // 整段移到别处：移回去即可，不重新渲染
  const count = (await requests(page)).length;
  await app.run({ name: 'move_clips', params: { moves: [{ clipId, startMs: 6000 }] } });
  await p.getByRole('button', { name: '重新对齐' }).click();
  await expect.poll(async () => (await clip(app, clipId)).startMs).toBe(1000);
  expect((await requests(page)).length).toBe(count);
});

test('剪短后按现在长度重做；改时长后片段随之伸缩', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app), p = panel(page);
  await app.run({ name: 'trim_clip', params: { clipId, endMs: 3000 } });
  await fake(page, { hold: true });
  await p.getByRole('button', { name: '按现在长度重做' }).click();
  await expect.poll(async () => (await requests(page)).at(-1)?.graphic.durationMs).toBe(2000);
  await page.getByRole('button', { name: '放弃改动' }).click();
  await app.run({ name: 'trim_clip', params: { clipId, endMs: 4000 } });
  await fake(page, { hold: false, file: 'long' });
  await p.getByRole('textbox', { name: '画面时长' }).fill('4');
  await p.getByRole('textbox', { name: '画面时长' }).press('Enter');
  await expect.poll(async () => (await clip(app, clipId)).durationMs).toBe(4000);
});

test('标识、给 Agent 的话、只改选中的片段', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app), p = panel(page), draft = await app.draft();
  await p.getByLabel('想怎么改').fill('柱子换成圆点');
  await p.getByRole('button', { name: '查看完整内容' }).click();
  await expect(p.locator('code').filter({ hasText: '用 OpenCut 修改草稿' })).toContainText(new RegExp(`${draft.id}.*${clipId}.*open_graphic.*render_graphic.*柱子换成圆点`));
  await expect(page.locator(`[data-clip="${clipId}"]`)).toHaveAttribute('title', '动效：营收增长图');
  await expect(page.getByTestId('media-panel').getByText('动效', { exact: true }).first()).toBeVisible();
  await shot(page, '11-agent');
  await p.getByRole('button', { name: '查看代码' }).click();
  await page.getByRole('tab', { name: 'parts/bar.tsx' }).click();
  await expect(page.getByText('export const Bar')).toBeVisible();
  await shot(page, '12-source');
  await page.keyboard.press('Escape');
  const [split] = await app.run({ name: 'split_clips', params: { clipIds: [clipId], atMs: 2500 } }), right = (split!.splits as { rightId: string }[])[0]!.rightId;
  await p.getByLabel('标题', { exact: true }).fill('只改左边');
  await expect.poll(async () => (await graphicNow(app, clipId)).props.title).toBe('只改左边');
  expect((await graphicNow(app, right)).props.title).toBe('营收增长');
  // 选中同一段动效的两截时一起改
  await app.page.evaluate(() => window.opencut.runAction('edit.undo'));
  await select(app, clipId, right);
  await p.getByLabel('标题', { exact: true }).fill('两截都改');
  await expect.poll(async () => (await graphicNow(app, right)).props.title).toBe('两截都改');
  expect((await clip<'video'>(app, clipId)).assetId).toBe((await clip<'video'>(app, right)).assetId);
});

test('渲染途中片段被删掉：不留下多余的素材', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app);
  await fake(page, { hold: true });
  await panel(page).getByLabel('标题', { exact: true }).fill('来不及');
  await expect.poll(async () => (await requests(page)).length).toBe(1);
  await app.run({ name: 'delete_clips', params: { clipIds: [clipId] } });
  await page.evaluate(() => window.fake.release());
  await expect.poll(() => page.evaluate(() => window.fake.aborted)).toBe(1);
  expect(Object.values((await app.draft()).assets).filter((a) => a.graphic)).toHaveLength(1);
});

test('导出工程再打开：源码和参数都在，用渲染好的画面播放', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app), before = await app.draft();
  const download = page.waitForEvent('download');
  await page.evaluate(() => window.opencut.runAction('workspace.exportProject'));
  const path = join(dir, 'project.opencut');
  await (await download).saveAs(path);
  await page.evaluate(() => window.opencut.closeProject());
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /打开工程|导入工程/ }).first().click();
  await (await chooser).setFiles(path);
  await page.getByTestId('preview-canvas').waitFor();
  const after = await app.draft();
  expect(after.id).not.toBe(before.id);
  expect(after.assets).toEqual(before.assets);
  await app.seek(2000);
  expect((await app.pixel(0.5, 0.5))[0]).toBeGreaterThan(180);
  expect(await requests(page)).toEqual([]);
  expect((await clip<'video'>(app, clipId)).startMs).toBe(1000);
});

test('放上时间线：在画面之上、文字之下，小画面按原尺寸，一步撤销', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app), graphic = await graphicNow(app, clipId);
  await app.run({ name: 'add_text', params: { content: '字幕', atMs: 0, durationMs: 5000 } });
  const before = await steps(page);
  const place = (options: { atMs?: number; clipId?: string }) => page.evaluate(async ([g, o]) => window.opencut.addGraphic({ file: new File([await (await fetch('/api/graphic/file/long')).blob()], '动效.webm', { type: 'video/webm' }), graphic: g, name: '标注', ...o }), [graphic, options] as const);
  const placed = await place({ atMs: 2000 }), draft = await app.draft(), order = (id: string) => draft.tracks.findIndex((t) => t.id === id);
  expect(await steps(page)).toBe(before + 1);
  expect(placed).toMatchObject({ startMs: 2000, durationMs: 4000 });
  // 与已有动效时间重叠，另起一轨放在它上面，文字仍在最上
  expect(order(placed.trackId)).toBe(draft.tracks.findIndex((t) => t.clips.some((c) => c.id === clipId)) + 1);
  expect(draft.tracks.at(-1)!.type).toBe('text');
  expect((await clip<'video'>(app, placed.clipId)).transform.scale).toBeCloseTo(1 / 3, 3);
  expect(draft.assets[placed.assetId]).toMatchObject({ name: '标注', hasAlpha: true });
  // 换掉已有片段：变长后放不下，换到上方轨道，起点不变
  await app.run({ name: 'duplicate_clips', params: { clipIds: [clipId] } });
  const swapped = await place({ clipId });
  expect(swapped).toMatchObject({ clipId, startMs: 1000, durationMs: 4000 });
  await expect(place({ clipId: placed.clipId.replace(/\d+/, '999') })).rejects.toThrow('不存在');
});

const blue = (app: AppDriver, x = 0.5) => app.pixel(x, 0.5);
test('改参数先看到眼前这一帧：播放头不在时移过去，移到别处接着画，更新完能从头播放', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app), p = panel(page), badge = page.getByTestId('graphic-still'), head = () => page.evaluate(() => window.opencut.stores.playback.getState().timeMs);
  await app.seek(0);
  await fake(page, { hold: true });
  await p.getByLabel('标题', { exact: true }).fill('新标题');
  // 内容出齐的一刻：1000 + 3000 × 0.65
  await expect.poll(head).toBeCloseTo(2950, -2);
  await expect(badge).toContainText('预览');
  await expect.poll(async () => (await blue(app))[1]).toBeGreaterThan(150);
  expect((await graphicNow(app, clipId)).props.title).toBe('营收增长');
  const stills = () => page.evaluate(() => window.fake.stills.map((s) => [s.stillsMs[0], s.graphic.props.title]));
  expect((await stills()).at(-1)).toEqual([expect.closeTo(1950, -2), '新标题']);
  await shot(page, '13-still');
  await p.getByLabel('标题', { exact: true }).fill('更新的标题');
  await app.seek(1500);
  await expect.poll(async () => (await stills()).at(-1)).toEqual([500, '更新的标题']);
  await expect(badge).toBeVisible();
  // 整段开始更新后，移开看到的是旧画面，移回来仍是预览
  await expect.poll(async () => (await requests(page)).at(-1)?.graphic.props.title).toBe('更新的标题');
  await expect(page.getByText('停在这一帧看到的已是改动后的样子')).toBeVisible();
  await app.seek(2500);
  await expect(badge).toBeHidden();
  expect((await blue(app))[0]).toBeGreaterThan(180);
  await page.evaluate(() => window.fake.release());
  await expect(page.getByText('画面已更新')).toBeVisible();
  await expect.poll(async () => (await blue(app))[2]).toBeGreaterThan(180);
  await app.seek(1500);
  await expect(badge).toBeHidden();
  await expect.poll(async () => (await blue(app))[2]).toBeGreaterThan(180);
  await inspector(page).getByRole('button', { name: '从头播放这段' }).click();
  await expect.poll(() => page.evaluate(() => window.opencut.stores.playback.getState().playing)).toBe(true);
});

test('还没生效的改动，撤销先放弃它，一项一项来，能恢复；不动别的操作', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app), p = panel(page), title = p.getByLabel('标题', { exact: true }), act = (id: string) => page.evaluate((x) => window.opencut.runAction(x), id);
  await app.run({ name: 'set_properties', params: { clipIds: [clipId], properties: { 'transform.x': 0.2 } } });
  const x = async () => (await clip<'video'>(app, clipId)).transform.x, before = await steps(page);
  await fake(page, { hold: true });
  await title.fill('甲'); await title.fill('甲乙'); await title.blur();
  await p.getByRole('switch', { name: '显示网格' }).click();
  await expect(page.getByRole('button', { name: '撤销：修改动效「显示网格」' })).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(p.getByRole('switch', { name: '显示网格' })).toBeChecked();
  await expect(title).toHaveValue('甲乙');
  await page.keyboard.press('Control+z');
  await expect(title).toHaveValue('营收增长');
  expect([await x(), await steps(page)]).toEqual([0.2, before]);
  await page.keyboard.press('Control+Shift+z');
  await expect(title).toHaveValue('甲乙');
  // 正在渲染时撤销也只放弃它
  await expect.poll(async () => (await requests(page)).length).toBe(1);
  await act('edit.undo');
  await expect.poll(() => page.evaluate(() => window.fake.aborted)).toBe(1);
  await expect(title).toHaveValue('营收增长');
  expect(await x()).toBe(0.2);
  // 没有待生效的改动了，照常撤销
  await act('edit.undo');
  expect(await x()).toBe(0);
});

test('渲染途中分割、复制：新出来的几份一起更新，之前就分开的不动', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app), title = async (id: string) => (await graphicNow(app, id)).props.title;
  const [first] = await app.run({ name: 'split_clips', params: { clipIds: [clipId], atMs: 3400 } }), apart = (first!.splits as { rightId: string }[])[0]!.rightId;
  await select(app, clipId);
  await fake(page, { hold: true });
  await panel(page).getByLabel('标题', { exact: true }).fill('新标题');
  await expect.poll(async () => (await requests(page)).length).toBe(1);
  const [second] = await app.run({ name: 'split_clips', params: { clipIds: [clipId], atMs: 2500 } }), right = (second!.splits as { rightId: string }[])[0]!.rightId;
  const [copied] = await app.run({ name: 'duplicate_clips', params: { clipIds: [right] } }), copy = (copied!.clipIds as string[])[0]!;
  await select(app, right);
  await expect(panel(page).getByLabel('标题', { exact: true })).toHaveValue('新标题');
  await page.evaluate(() => window.fake.release());
  await expect.poll(() => title(clipId)).toBe('新标题');
  expect([await title(right), await title(copy), await title(apart)]).toEqual(['新标题', '新标题', '营收增长']);
});

test('动效还在更新时导出：先提醒，可以等更新完自动导出', async ({ app }) => {
  const { page } = app, { clipId } = await setup(app), dialog = page.getByRole('dialog', { name: '导出' });
  await fake(page, { hold: true });
  await panel(page).getByLabel('标题', { exact: true }).fill('新标题');
  await page.getByRole('button', { name: '导出', exact: true }).first().click();
  await expect(dialog.getByRole('alert')).toContainText('1 段动效还在更新');
  await expect(dialog.getByRole('button', { name: '用现在的画面导出' })).toBeVisible();
  await shot(page, '14-export');
  await dialog.getByRole('button', { name: '更新完自动导出' }).click();
  // 不必等停手计时
  await expect.poll(async () => (await requests(page)).length).toBe(1);
  await expect(page.getByRole('dialog', { name: '等动效更新完' })).toContainText('还有 1 段动效在更新');
  const download = page.waitForEvent('download');
  await page.evaluate(() => window.fake.release());
  await download;
  expect((await graphicNow(app, clipId)).props.title).toBe('新标题');
  await expect(page.getByRole('dialog', { name: '导出完成' })).toBeVisible();
});

test('长数据表先收起；让 Agent 做一段：写明哪一段、说的什么', async ({ app, context }) => {
  const { page } = app, { clipId } = await setup(app), p = panel(page), g = await graphicNow(app, clipId);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const rows = Array.from({ length: 30 }, (_, i) => ({ name: `第${i}月`, value: i, color: '#2fd6c3' })), r = await app.run({ name: 'add_asset', params: { ...(await app.draft()).assets[(await clip<'video'>(app, clipId)).assetId]!, id: undefined, name: '长表', graphic: { ...g, props: { ...g.props, rows } } } }, { name: 'add_clip', params: { assetId: '$0.assetId', atMs: 5000, trackId: 'overlay' } });
  await select(app, String(r[1]!.clipId));
  await expect(p.getByLabel('第 1 行季度')).toHaveCount(0);
  await p.getByRole('button', { name: /数据.*30 行/ }).click();
  await expect(p.getByLabel('第 30 行季度')).toHaveValue('第29月');
  await p.getByLabel('第 30 行季度').scrollIntoViewIfNeeded();
  await select(app, clipId);
  await expect.poll(() => page.getByTestId('inspector-body').evaluate((e) => e.scrollTop)).toBe(0);

  await select(app); await app.seek(1500);
  await page.evaluate(() => window.opencut.runAction('graphic.make'));
  const dialog = page.getByRole('dialog', { name: '让 Agent 做动效' });
  await expect(dialog).toContainText('大家好今天说重点增长');
  await dialog.getByRole('button', { name: '把这句话里的数字做成图表' }).click();
  await shot(page, '15-make');
  await dialog.getByRole('button', { name: '复制给 Agent' }).click();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain((await app.draft()).id);
  expect(text).toMatch(/第 200–3400 毫秒.*「大家好今天说重点增长」.*graphic_context.*我想要：把这句话里的数字做成图表$/);
});
