import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Page } from '@playwright/test';
import type { Clip, Graphic } from '@opencut/core';
import { decodePng } from '../../../packages/cli/src/graphic/bleed.ts';
import { graphicStatus } from '../../../packages/cli/src/graphic/workspace.ts';
import { expect, expectColor, test, type AppDriver, type Rgb } from '../../support/app.ts';
import { launchOptions } from '../../support/chrome.ts';
import { extractFrame, probeFile } from '../../support/video.ts';
import { clip, clipOf, inspector, select } from '../workspace/helpers.ts';

/**
 * 用真的 Remotion、真的本机服务和 MCP 进程走完全程。没有装 Remotion 的电脑上跳过，其余用例用假的渲染接口照常测。
 * 三个服务各有自己的工作区，相当于三台电脑：创作的、收到工程文件的、没装 Remotion 的。
 */
const installed = graphicStatus(), root = join(import.meta.dirname, '../../..');
test.skip(!installed.ready, '没有安装 Remotion');
test.describe.configure({ timeout: 1_800_000, mode: 'default' });
const SHOTS = process.env.SHOTS, servers: ChildProcess[] = [];
let dir = '', client: Client | null = null;
test.beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'opencut-remotion-')); });
test.afterEach(async () => { await client?.close(); client = null; for (const s of servers.splice(0)) { s.kill('SIGTERM'); await new Promise((ok) => { s.once('exit', ok); }); } });
test.afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

/** 开一台「电脑」：独立的端口（因此独立的草稿和素材库）与独立的工作区 */
async function computer(name: string, remotion = true): Promise<{ url: string; port: number; workspace: string }> {
  const dist = join(test.info().project.outputDir, '../dist'), workspace = join(dir, name), port = Number(process.env.E2E_PORT ?? 8710) + 20 + servers.length;
  test.skip(!existsSync(dist), '需要由本配置构建的产物');
  mkdirSync(workspace, { recursive: true });
  if (remotion && !existsSync(join(workspace, 'node_modules'))) symlinkSync(join(installed.workspace, 'node_modules'), join(workspace, 'node_modules'), 'junction');
  const child = spawn(process.execPath, [join(root, 'tests/support/serve.mjs'), dist, String(port)], { stdio: 'inherit', env: { ...process.env, OPENCUT_GRAPHICS: workspace, ...(launchOptions.executablePath ? { CHROME_PATH: launchOptions.executablePath } : {}) } });
  servers.push(child);
  const url = `http://127.0.0.1:${port}`;
  await expect.poll(() => fetch(url).then((r) => r.ok, () => false)).toBe(true);
  return { url, port, workspace };
}
async function agent(port: number, workspace: string) {
  const mcp = client = new Client({ name: 'claude-code', version: '1' });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'packages/cli/src/main.ts'), 'mcp', '--port', String(port)], stderr: 'inherit', env: { ...process.env as Record<string, string>, OPENCUT_GRAPHICS: workspace } }));
  return async (name: string, args: Record<string, unknown> = {}): Promise<{ error: boolean; text: string; images: string[]; json: any }> => {
    let r = await mcp.callTool({ name, arguments: args }, undefined, { timeout: 180_000 });
    const read = () => { const c = r.content as { type: string; text?: string; data?: string }[], text = c[0]!.text!; return { error: Boolean(r.isError), text, images: c.flatMap((x) => (x.type === 'image' ? [x.data!] : [])), json: text.startsWith('{') ? JSON.parse(text.split('\n')[0]!) : null }; };
    // 渲染较久时转为后台任务，和真的智能体一样接着等
    for (let out = read(); ; out = read()) { if (out.json?.status !== 'running') return out; r = await mcp.callTool({ name: 'wait_task', arguments: { taskId: out.json.taskId } }, undefined, { timeout: 180_000 }); }
  };
}
const open = async (page: Page, url: string) => { await page.goto(url); await page.waitForFunction(() => Boolean(window.opencut) && window.opencut.stores.app.getState().view !== 'loading'); };
const shot = async (page: Page, name: string): Promise<void> => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }); };
const panel = (page: Page) => page.getByTestId('graphic-tab');
const graphicNow = async (app: AppDriver, id: string): Promise<Graphic> => { const draft = await app.draft(); return draft.assets[(clipOf(draft, id) as Extract<Clip, { type: 'video' }>).assetId]!.graphic!; };
/** 某一刻成片画面上几点的颜色 */
const look = (page: Page, timeMs: number, points: readonly (readonly [number, number])[]): Promise<Rgb[]> => page.evaluate(async ([t, list]) => {
  const image = await createImageBitmap(await window.opencut.capture(t, 360)), c = new OffscreenCanvas(image.width, image.height), g = c.getContext('2d')!;
  g.drawImage(image, 0, 0);
  return list.map(([x, y]) => [...g.getImageData(Math.floor(x * c.width), Math.floor(y * c.height), 1, 1).data].slice(0, 3) as Rgb);
}, [timeMs, points] as const);
const imageColor = (page: Page, data: string, at: readonly [number, number]): Promise<Rgb> => page.evaluate(async ([d, u, v]) => {
  const image = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${d}`)).blob()), g = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
  g.drawImage(image, 0, 0);
  return [...g.getImageData(Math.floor(u * image.width), Math.floor(v * image.height), 1, 1).data].slice(0, 3) as Rgb;
}, [data, ...at] as const);

/** 说到「重点」时立起一根柱子，高度与颜色可调 */
const SOURCE = `import { AbsoluteFill } from 'remotion';
import { useClock, useStage } from '@opencut/kit';

export default function Bar({ value, color, hitMs }: { value: number; color: string; hitMs: number }) {
  const c = useClock(), s = useStage();
  return (
    <AbsoluteFill>
      {c.ms >= hitMs - 1 && <div style={{ position: 'absolute', left: s.w * 0.4, bottom: 0, width: s.w * 0.2, height: (s.h * value) / 100, background: color }} />}
    </AbsoluteFill>
  );
}
`;
const ORANGE: Rgb = [255, 120, 30], BLUE: Rgb = [40, 90, 240], CORNER = [0.06, 0.2] as const, LOW = [0.5, 0.75] as const, HIGH = [0.5, 0.3] as const, SIDE = [0.2, 0.75] as const;
const near = (a: Rgb, b: Rgb, tolerance = 30) => a.every((v, i) => Math.abs(v - b[i]!) <= tolerance);

test('从智能体写代码到另一台电脑打开：对时、改参数、重新对齐、取回再改、导出', async ({ app, page }) => {
  const home = await computer('author'), use = await agent(home.port, home.workspace);
  await open(page, home.url);
  await page.evaluate(() => window.opencut.createProject({ name: '季度汇报', ratio: '16:9' }));
  await page.getByTestId('preview-canvas').waitFor();
  const [talkId] = await app.importFixtures('counter.mp4') as [string];
  const words = [['大家好', 200, 900], ['今天说', 1000, 1900], ['一个', 2000, 2500], ['重点', 2600, 3200], ['增长', 3300, 4000]].map(([text, startMs, endMs]) => ({ text, startMs, endMs }));
  await app.run({ name: 'set_asset_analysis', params: { assetId: talkId, analysis: { transcript: [{ startMs: 200, endMs: 4000, text: '大家好今天说一个重点增长', words }] } } }, { name: 'add_clip', params: { assetId: talkId } });
  const main = (await app.draft()).tracks.find((t) => t.main)!.clips[0]!.id, plain = await look(page, 3200, [CORNER, LOW]);

  // 读现场：逐词时间、画面
  await use('get_editor_state');
  expect((await use('graphic_status')).json).toMatchObject({ ready: true, version: installed.version });
  const scene = await use('graphic_context', { fromMs: 2000, toMs: 5000, frames: 1 });
  expect(scene.error, scene.text).toBe(false);
  const hitMs = (scene.json.speech[0].words as [string, number][]).find(([w]) => w === '重点')![1];
  expect(hitMs).toBe(600);

  // 写源码，先看静图
  const project = join(home.workspace, 'projects/bar');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'index.tsx'), SOURCE);
  const settings = { title: '增长柱', width: 640, height: 360, fps: 15, durationMs: 3000, props: { value: 50, color: '#ff781e', hitMs }, params: [{ key: 'value', label: '高度', type: 'number', min: 0, max: 100, unit: '%' }, { key: 'color', label: '颜色', type: 'color' }, { key: 'hitMs', label: '出现', type: 'time' }] };
  writeFileSync(join(project, 'graphic.json'), JSON.stringify(settings));
  const before = JSON.stringify(await app.draft()), preview = await use('render_graphic', { project: 'bar', atMs: 2000, width: 1920, height: 1080, preview: [500, 1200] });
  expect(preview.error, preview.text).toBe(false);
  expect(preview.images).toHaveLength(2);
  expectColor(await imageColor(page, preview.images[1]!, LOW), ORANGE, 30);
  expect(near(await imageColor(page, preview.images[0]!, LOW), ORANGE)).toBe(false);
  expect(JSON.stringify(await app.draft())).toBe(before);

  // 写错时指出哪一行
  const broken = await use('render_graphic', { project: 'bar', files: { 'index.tsx': SOURCE.replace('useClock()', 'useClok()') }, atMs: 2000, preview: [500] });
  expect(broken.error).toBe(true);
  expect(broken.json.error.at).toBe('index.tsx:5');

  // 正式渲染：放上时间线，背景透明，柱子正好在「重点」说出时出现
  const placed = await use('render_graphic', { project: 'bar', files: { 'index.tsx': SOURCE }, atMs: 2000, width: 1920, height: 1080 });
  expect(placed.error, placed.text).toBe(false);
  expect(placed.json).toMatchObject({ startMs: 2000, endMs: 5000, followsSpeech: [expect.stringContaining('重点')] });
  const { clipId } = placed.json as { clipId: string };
  const appears = async (atMs: number, color: Rgb) => {
    const [early] = await look(page, atMs - 70, [LOW]), [corner, late] = await look(page, atMs + 70, [CORNER, LOW]);
    expect(near(early!, color), `${atMs} 之前不应出现：${early}`).toBe(false);
    expectColor(late!, color, 30); expectColor(corner!, plain[0]!, 30);
  };
  await appears(2600, ORANGE);
  await select(app, clipId); await app.seek(3200);
  await shot(page, 'real-1-placed');

  // 在面板里改数值和颜色：画面真的变了，一步撤销
  await panel(page).getByRole('textbox', { name: '高度数值' }).fill('80');
  await panel(page).getByRole('textbox', { name: '高度数值' }).press('Enter');
  await panel(page).getByRole('button', { name: '颜色', exact: true }).click();
  await page.getByRole('textbox', { name: '色值' }).fill('#285af0');
  await page.getByRole('textbox', { name: '色值' }).press('Enter');
  await page.keyboard.press('Escape');
  await expect(page.getByText(/正在更新画面/)).toBeVisible();
  await shot(page, 'real-2-updating');
  await expect.poll(async () => (await graphicNow(app, clipId)).props, { timeout: 400_000 }).toEqual({ value: 80, color: '#285af0', hitMs });
  expectColor((await look(page, 3200, [HIGH]))[0]!, BLUE, 30);
  await expect.poll(async () => near(await app.pixel(...HIGH), BLUE, 40)).toBe(true);
  await shot(page, 'real-3-updated');

  // 开头剪掉两秒，这段动效没有跟着动：提示对不上；它整段还能用，移过去就好
  const notice = panel(page).getByText('口播剪过之后，画面里的时刻对不上了'), realign = panel(page).getByRole('button', { name: '重新对齐' });
  await app.run({ name: 'trim_clip', params: { clipId: main, startMs: 2000 } });
  const start = (await clip(app, main)).startMs;
  if (start) await app.run({ name: 'move_clips', params: { moves: [{ clipId: main, startMs: 0 }] } });
  if ((await clip(app, clipId)).startMs !== 2000) await app.run({ name: 'move_clips', params: { moves: [{ clipId, startMs: 2000 }] } });
  await expect(notice).toBeVisible();
  await expect(page.locator(`[data-clip="${clipId}"]`).getByTitle('时刻与口播对不上')).toBeVisible();
  await shot(page, 'real-4-misaligned');
  await realign.click();
  await expect.poll(async () => (await clip(app, clipId)).startMs).toBe(0);
  await expect(notice).toBeHidden();
  await appears(600, BLUE);
  // 撤销回到剪之前
  for (let i = 0; i < 4 && ((await clip(app, clipId)).startMs !== 2000 || (await clip<'video'>(app, main)).source.startMs !== 0); i++) await page.evaluate(() => window.opencut.runAction('edit.undo'));
  await appears(2600, BLUE);

  // 动效中间剪掉一小段：按新的时刻和长度重新渲染
  await app.run({ name: 'delete_ranges', params: { ranges: [{ startMs: 2200, endMs: 2500 }] } });
  await expect(notice).toBeVisible();
  await realign.click();
  await expect.poll(async () => { const g = await graphicNow(app, clipId); return [g.props.hitMs, g.durationMs]; }, { timeout: 400_000 }).toEqual([300, 2700]);
  await expect(notice).toBeHidden();
  await appears(2300, BLUE);

  // 智能体接着改手里的代码：先被告知用户改过什么；用户调过的参数沿用，不被它的旧值盖掉
  const next = SOURCE.replace("left: s.w * 0.4, bottom: 0, width: s.w * 0.2", "left: s.w * 0.1, bottom: 0, width: s.w * 0.5"), again = { project: 'bar', files: { 'index.tsx': next }, clipId };
  expect((await use('render_graphic', again)).text).toMatch(/高度 50 → 80/);
  const redone = await use('render_graphic', again);
  expect(redone.error, redone.text).toBe(false);
  expect(redone.json).toMatchObject({ clipId, replaced: true, keptUserEdits: expect.stringContaining('颜色') });
  expect(await graphicNow(app, clipId)).toMatchObject({ durationMs: 2700, props: { value: 80, color: '#285af0', hitMs: 300 }, params: [{}, {}, { anchor: { text: expect.stringContaining('重点') } }] });
  expectColor((await look(page, 3200, [SIDE]))[0]!, BLUE, 30);
  const source = await use('open_graphic', { clipId });
  expect(source.json).toMatchObject({ project: 'bar', source: { 'index.tsx': next }, settings: { props: { value: 80 } } });

  // 成片
  const path = join(dir, '成片.mp4'), exported = await use('export_video', { path, shortSide: 360 });
  expect(exported.error, exported.text).toBe(false);
  expect((await probeFile(path)).video).toMatchObject({ height: 360 });
  const [frameBefore, frameAfter] = [await extractFrame(path, Math.round(2.2 * 30)), await extractFrame(path, Math.round(3.2 * 30))];
  expect(near(frameBefore.at(...LOW), BLUE)).toBe(false);
  for (const p of [LOW, HIGH, SIDE]) expectColor(frameAfter.at(p[0], p[1]), BLUE, 36);
  expectColor(frameAfter.at(...CORNER), plain[0]!, 40);

  // 工程文件拿到另一台电脑：照常播放，不运行代码；要改参数时先问
  const download = page.waitForEvent('download');
  await page.evaluate(() => window.opencut.runAction('workspace.exportProject'));
  const file = join(dir, '季度汇报.opencut');
  await (await download).saveAs(file);
  const receive = async (url: string) => {
    await open(page, url);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: /导入工程文件/ }).click();
    await (await chooser).setFiles(file);
    await page.getByTestId('preview-canvas').waitFor();
    await select(app, clipId); await app.seek(3200);
    await expect.poll(async () => near(await app.pixel(...HIGH), BLUE, 40)).toBe(true);
  };
  const other = await computer('other');
  await receive(other.url);
  await panel(page).getByRole('textbox', { name: '高度数值' }).fill('40');
  await panel(page).getByRole('textbox', { name: '高度数值' }).press('Enter');
  const ask = page.getByRole('dialog', { name: '要运行这段代码吗？' });
  await expect(ask).toBeVisible();
  await shot(page, 'real-5-trust');
  // 问之前什么都没有运行
  expect(readdirSync(other.workspace).filter((n) => n !== 'node_modules')).toEqual([]);
  await ask.getByRole('button', { name: '不运行' }).click();
  await expect(inspector(page).getByRole('alert')).toContainText('还没有同意运行这段代码');
  expect((await graphicNow(app, clipId)).props.value).toBe(80);
  await inspector(page).getByRole('button', { name: '查看代码并决定' }).click();
  await ask.getByRole('button', { name: '运行并更新画面' }).click();
  await expect.poll(async () => (await graphicNow(app, clipId)).props.value, { timeout: 400_000 }).toBe(40);
  expect(near((await look(page, 3200, [HIGH]))[0]!, BLUE)).toBe(false);
  expect(readFileSync(join(other.workspace, 'trusted.txt'), 'utf8').trim()).toMatch(/^[0-9a-f]{64}$/);

  // 没装 Remotion 的电脑：播放正常，说明怎么装
  await receive((await computer('bare', false)).url);
  await expect(panel(page).getByRole('heading', { name: '安装 Remotion 后才能改参数' })).toBeVisible();
  await expect(panel(page).getByText('npm install --prefix')).toBeVisible();
  await shot(page, 'real-6-missing');
});

test('动效示例：播放、不必确认就能改参数、导出', async ({ app, page }) => {
  const { url } = await computer('demo');
  await open(page, url);
  await page.getByRole('button', { name: /打开示例工程：极光/ }).click();
  await page.getByTestId('preview-canvas').waitFor();
  const draft = await app.draft(), south = draft.tracks.flatMap((t) => t.clips).find((c) => c.type === 'video' && 'sayAtMs' in (draft.assets[c.assetId]!.graphic?.props ?? {}))!, at = south.startMs + 2200;
  await page.getByRole('button', { name: '播放', exact: true }).first().click();
  await expect.poll(() => page.evaluate(() => window.opencut.stores.playback.getState().playing)).toBe(true);
  await page.keyboard.press('Space');
  await select(app, south.id); await app.seek(at);
  await shot(page, 'real-7-demo');
  // 数一数某种颜色占了多少
  const pink = (g: number, b: number) => page.evaluate(async ([t, green, blue]) => {
    const image = await createImageBitmap(await window.opencut.capture(t, 270)), c = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    c.drawImage(image, 0, 0);
    const { data } = c.getImageData(0, 0, image.width, image.height); let n = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i]! > 200 && Math.abs(data[i + 1]! - green) < 50 && Math.abs(data[i + 2]! - blue) < 50) n++;
    return n;
  }, [at, g, b] as const);
  expect(await pink(200, 40)).toBeLessThan(60);
  await panel(page).getByRole('button', { name: '底层颜色', exact: true }).click();
  await page.getByRole('textbox', { name: '色值' }).fill('#ffc828');
  await page.getByRole('textbox', { name: '色值' }).press('Enter');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await graphicNow(app, south.id)).props.accent, { timeout: 900_000 }).toBe('#ffc828');
  await expect(page.getByRole('dialog', { name: '要运行这段代码吗？' })).toHaveCount(0);
  expect(await pink(200, 40)).toBeGreaterThan(200);
  await app.seek(at);
  await shot(page, 'real-8-demo-recolored');
  const bytes = await page.evaluate(async ([a, b]) => {
    const { exporter } = window.opencut.services().media, d = window.opencut.draft();
    const r = await exporter.run(d, { name: 'demo', format: 'mp4', width: 640, height: 360, fps: 30, videoCodec: 'h264', videoBitrate: 2e6, audioBitrate: 128_000, range: { startMs: a!, endMs: b! } });
    let s = ''; const v = new Uint8Array(await r.blob.arrayBuffer()); for (let i = 0; i < v.length; i += 32768) s += String.fromCharCode(...v.subarray(i, i + 32768)); return btoa(s);
  }, [at - 500, at + 500]);
  const path = join(dir, 'demo.mp4');
  writeFileSync(path, Buffer.from(bytes, 'base64'));
  expect((await probeFile(path)).video).toMatchObject({ width: 640, height: 360 });
  const frame = await extractFrame(path, 15); let warm = 0;
  for (let y = 0; y < 90; y++) for (let x = 0; x < 160; x++) { const [r, g, b] = frame.at(x / 160, y / 90); if (r > 190 && Math.abs(g - 200) < 60 && b < 110) warm++; }
  expect(warm).toBeGreaterThan(40);
});

/** 直接请求本机服务画一帧 */
async function still(url: string, graphic: object, stillsMs: number[] = [0]): Promise<{ type: string; message?: string; images: string[] }> {
  const r = await fetch(`${url}/api/graphic/render`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ graphic: { engine: 'remotion', props: {}, params: [], width: 320, height: 180, fps: 10, durationMs: 500, ...graphic }, trust: true, stillsMs }) });
  return JSON.parse((await r.text()).trim().split('\n').at(-1)!) as { type: string; images: string[] };
}
test('源码不能让打包程序运行代码', async () => {
  const { url, workspace } = await computer('fence'), ran = join(workspace, 'ran'), tool = `module.exports = function () { require('node:fs').writeFileSync(${JSON.stringify(ran)}, 'x'); return 'export default 1'; };`, page = "export default () => null;";
  const cases: Record<string, Record<string, string>> = {
    ts: { 'index.tsx': `import x from '!!./tool.ts!./a.ts'; console.log(x); ${page}` },
    css: { 'index.tsx': `import './a.css'; ${page}`, 'a.css': '@import "!!./tool.ts!./b.css";', 'b.css': 'a{}' },
    context: { 'index.tsx': `const c = (require as any).context('!!./tool.ts!./', false, /a\\.ts$/); c.keys().map(c); ${page}` },
    package: { 'index.tsx': `import './a.css'; ${page}`, 'a.css': '@import "!!cross-spawn!./b.css";', 'b.css': 'a{}' },
  };
  for (const [name, files] of Object.entries(cases)) {
    const r = await still(url, { files: { 'tool.ts': tool, 'a.ts': 'export default 1', ...files } });
    expect(r, name).toMatchObject({ type: 'failed', message: '源码里用了不允许的引用写法' });
    expect(existsSync(ran), name).toBe(false);
  }
  // 正常的样式引用不受影响
  expect(await still(url, { files: { 'index.tsx': `import './a.css'; ${page}`, 'a.css': '@import "./b.css";', 'b.css': 'a{}' } })).toMatchObject({ type: 'stills' });
});

test('标题怎么改都不出画，也不压住副标题；柱状图画得出负数', async () => {
  const { url } = await computer('fit'), load = (name: string) => { const dir = join(root, 'packages/cli/graphic-kit/examples', name), { title: _, ...settings } = JSON.parse(readFileSync(join(dir, 'graphic.json'), 'utf8')); return { ...settings, files: { 'index.tsx': readFileSync(join(dir, 'index.tsx'), 'utf8') } } as { props: object; files: object }; };
  type Box = { left: number; top: number; right: number; bottom: number };
  const ink = async (name: string, props: object, atMs: number, test: (p: Uint8Array, i: number) => boolean = (p, i) => p[i + 3]! > 60): Promise<{ box: Box; pixels: { data: Uint8Array; width: number; height: number } }> => {
    const g = load(name), r = await still(url, { ...g, props: { ...g.props, shade: 0, ...props } }, [atMs]);
    expect(r.type, r.message).toBe('stills');
    const p = decodePng(Buffer.from(r.images[0]!, 'base64')), box = { left: 1, top: 1, right: 0, bottom: 0 };
    for (let i = 0; i < p.data.length; i += 4) if (test(p.data, i)) { const x = (i / 4 % p.width) / p.width, y = Math.floor(i / 4 / p.width) / p.height; box.left = Math.min(box.left, x); box.right = Math.max(box.right, x); box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y); }
    return { box, pixels: p };
  };
  const sub = '看懂太阳的脾气，也就看懂了每一场极光从哪里来';
  for (const props of [{ title: '极光为什么\n变多了' }, { title: '极光\n为什么\n变多了', align: 'center' }, { title: 'Why More Auroras/极光变多了', align: 'center' }, { title: 'iPhone 17 Pro/值得买吗' }, { title: '为什么每年夏天都有几百万人，愿意排六个小时的队去看同一片海' }]) {
    const alone = await ink('title-curtain', { ...props, sub: '', mark: '' }, 2600), both = await ink('title-curtain', { ...props, sub, mark: '' }, 2600);
    for (const b of [alone.box, both.box]) { expect(b.left, props.title).toBeGreaterThan(0.02); expect(b.right, props.title).toBeLessThan(0.98); expect(b.bottom, props.title).toBeLessThan(0.98); expect(b.top, props.title).toBeGreaterThan(0.02); }
    if ('align' in props) expect(Math.abs(alone.box.left + alone.box.right - 1), props.title).toBeLessThan(0.03);
    // 标题与横线的下沿以下才是副标题
    if (props.align === 'center') continue;
    const under = both.box.bottom - alone.box.bottom;
    expect(under, props.title).toBeGreaterThan(0.02);
  }
  const yellow = (p: Uint8Array, i: number) => p[i + 3]! > 200 && p[i]! > 230 && Math.abs(p[i + 1]! - 194) < 12 && p[i + 2]! < 60, rows = (list: number[]) => ({ rows: list.map((value, i) => ({ label: `第${i + 1}季`, value })), gain: 'none', unit: '' });
  const up = (await ink('data-bars', rows([4, 3, 12]), 3800, yellow)).box, down = (await ink('data-bars', rows([12, 3, -5]), 3800, yellow)).box;
  // 正数往上长，负数往下长
  expect(up.top).toBeLessThan(0.35); expect(down.top).toBeGreaterThan(0.45);
  // 涨得很少时，大数字照样看得清
  const small = await ink('data-bars', { ...rows([29.6, 30.1, 31.5]), gain: 'percent' }, 3800, yellow);
  expect(small.box.left).toBeLessThan(0.1);
});
