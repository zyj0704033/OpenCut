import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import ffmpeg from 'ffmpeg-static';
import type { Page } from '@playwright/test';
import { expect, expectColor, test } from '../../support/app.ts';
import { select } from '../workspace/helpers.ts';

/** 智能体用代码做动效的全过程。渲染接口用假的：返回事先生成的透明画面，不需要 Remotion */
const bin = join(import.meta.dirname, '../../../packages/cli/src/main.ts');
let dir = '', client: Client | null = null;
test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'opencut-agent-graphic-'));
  for (const name of ['remotion', '@remotion/bundler', '@remotion/renderer', 'react', 'react-dom']) { const at = join(dir, 'node_modules', name); mkdirSync(at, { recursive: true }); writeFileSync(join(at, 'package.json'), '{"version":"4.0.1"}'); }
  const input = ['-f', 'lavfi', '-i', 'color=c=black@0:s=640x360:r=30:d=2,format=rgba,drawbox=x=220:y=80:w=200:h=100:color=red@1:t=fill:replace=1'];
  for (const args of [[...input, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-deadline', 'realtime', join(dir, 'a.webm')], [...input, '-frames:v', '1', join(dir, 'a.png')]]) { const r = spawnSync(ffmpeg as unknown as string, ['-y', '-v', 'error', ...args], { encoding: 'utf8' }); if (r.status) throw new Error(r.stderr); }
});
test.afterEach(async () => { await client?.close(); client = null; });
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Request { graphic: any; stillsMs?: number[] }
/** 假的渲染接口：立即返回；gate.wait 可以让整段渲染停住 */
async function connect(page: Page, baseURL: string): Promise<{ requests: Request[]; gate: { wait: Promise<void> | null }; use(name: string, args?: Record<string, unknown>): Promise<{ error: boolean; text: string; images: number; first: string; json: any }> }> {
  const requests: Request[] = [], gate: { wait: Promise<void> | null } = { wait: null };
  await page.route('**/api/graphic/render', async (route) => {
    const body = route.request().postDataJSON() as Request;
    requests.push(body);
    if (!body.stillsMs) await gate.wait;
    const event = body.stillsMs ? { type: 'stills', images: body.stillsMs.map(() => readFileSync(join(dir, 'a.png')).toString('base64')), stats: { totalMs: 900 } } : { type: 'done', file: 'x', graphic: { ...body.graphic, engineVersion: '4.0.1' } };
    await route.fulfill({ contentType: 'application/x-ndjson', body: `${JSON.stringify({ type: 'progress', stage: 'render', ratio: 0.5 })}\n${JSON.stringify(event)}\n` });
  });
  await page.route('**/api/graphic/file/x', (route) => route.fulfill({ contentType: 'video/webm', body: readFileSync(join(dir, 'a.webm')) }));
  const mcp = client = new Client({ name: 'claude-code', version: '1' });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [bin, 'mcp', '--port', new URL(baseURL).port], stderr: 'inherit', env: { ...process.env as Record<string, string>, OPENCUT_GRAPHICS: dir } }));
  const use = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await mcp.callTool({ name, arguments: args }, undefined, { timeout: 120_000 }), content = r.content as { type: string; text?: string }[], text = content[0]!.text!;
    return { error: Boolean(r.isError), text, images: content.length - 1, first: (content[1] as { data?: string } | undefined)?.data ?? '', json: text.startsWith('{') ? JSON.parse(text.split('\n')[0]!) : null };
  };
  return { requests, gate, use };
}

test('看现场、静图检查、放上时间线、取回源码、原位替换', async ({ app, page, baseURL }) => {
  const { requests, use } = await connect(page, baseURL!);
  await app.newProject({ ratio: '16:9' });
  const [photo] = await app.importFixtures('photo.jpg');
  await app.run({ name: 'add_clip', params: { assetId: photo, durationMs: 6000 } }, { name: 'set_asset_analysis', params: { assetId: photo, analysis: {} } }, { name: 'add_captions', params: { captions: [{ startMs: 1000, endMs: 3000, text: '翻了四倍' }] } });
  await use('get_editor_state');
  const scene = await use('graphic_context', { fromMs: 1000, toMs: 3000, frames: 2 });
  expect(scene.error, scene.text).toBe(false);
  expect(scene.images).toBe(2);
  expect(scene.json).toMatchObject({ canvas: { width: 1920, height: 1080 }, durationMs: 2000, occupied: [{ type: 'caption', text: '翻了四倍', fromMs: 0, toMs: 2000 }], palette: { main: expect.any(Array) } });
  // 字幕在画面下方
  expect(scene.json.occupied[0].y).toBeGreaterThan(700);

  const base = { project: 'badge', files: { 'index.tsx': 'export default () => null' }, durationMs: 2000, width: 640, height: 360, props: { word: '四倍', hitMs: 300 }, params: [{ key: 'word', label: '文字', type: 'text' }, { key: 'hitMs', label: '出现', type: 'time' }] };
  const before = JSON.stringify(await app.draft()), preview = await use('render_graphic', { ...base, atMs: 1000, preview: [300, 1500] });
  expect(preview.error, preview.text).toBe(false);
  expect(preview.images).toBe(2);
  expect(requests[0]).toMatchObject({ stillsMs: [300, 1500], graphic: { fps: 30, width: 640, props: { hitMs: 300 } } });
  expect(JSON.stringify(await app.draft())).toBe(before);
  // 静图按正式放上后的位置和层次合成：红块在中央，压住它的文字仍在上面
  await app.run({ name: 'add_text', params: { content: '■', atMs: 0, durationMs: 6000, style: { fontSize: 6, color: '#0000ff' }, y: -0.05 } });
  const layered = await use('render_graphic', { ...base, atMs: 1000, preview: [300] });
  const [red, blue] = await page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${data}`)).blob()), g = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    g.drawImage(image, 0, 0);
    return ([[0.46, 0.45], [0.5, 0.45]] as const).map(([x, y]) => [...g.getImageData(Math.round(x * image.width), Math.round(y * image.height), 1, 1).data].slice(0, 3) as [number, number, number]);
  }, layered.first);
  expectColor(red!, [255, 0, 0], 40); expectColor(blue!, [0, 0, 255], 60);
  await app.page.evaluate(() => window.opencut.runAction('edit.undo'));
  await use('get_editor_state');

  expect((await use('render_graphic', { project: 'badge' })).text).toContain('atMs');
  const placed = await use('render_graphic', { project: 'badge', atMs: 1000, name: '四倍' });
  expect(placed.error, placed.text).toBe(false);
  expect(placed.json).toMatchObject({ startMs: 1000, endMs: 3000, replaced: false });
  expect(placed.images).toBe(3);
  await app.seek(2000);
  // 按原尺寸居中：红块在画面中央偏上
  await expect.poll(async () => (await app.pixel(0.5, 0.45))[0], { timeout: 15_000 }).toBeGreaterThan(200);
  expectColor(await app.pixel(0.5, 0.45), [255, 0, 0], 40);

  const { clipId } = placed.json, source = await use('open_graphic', { clipId });
  expect(source.json).toMatchObject({ project: 'badge', source: base.files });
  const again = await use('render_graphic', { project: 'badge', clipId, props: { word: '4 倍' } });
  expect(again.json).toMatchObject({ clipId, startMs: 1000, replaced: true });
  expect(requests.at(-1)!.graphic.props).toEqual({ word: '4 倍', hitMs: 300 });
  expect((await use('render_graphic', { project: 'badge', clipId: 'clip_999' })).text).toContain('不存在');
  await use('undo');

  // 用户在面板里改过之后，智能体用手里的旧参数再渲染：先告诉它变了什么，再渲染时沿用用户的值；这次写明的除外
  await select(app, clipId);
  await page.getByTestId('graphic-tab').getByLabel('文字', { exact: true }).fill('五倍');
  await expect.poll(async () => { const d = await app.draft(); return d.assets[(d.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId) as { assetId: string }).assetId]!.graphic!.props.word; }).toBe('五倍');
  await use('render_graphic', { project: 'badge', props: { word: '四倍' }, files: base.files, atMs: 0, preview: [0] });
  expect((await use('render_graphic', { project: 'badge', clipId })).text).toContain('五倍');
  const kept = await use('render_graphic', { project: 'badge', clipId, props: { hitMs: 500 } });
  expect(kept.json.keptUserEdits, kept.text).toContain('五倍');
  expect(requests.at(-1)!.graphic.props).toEqual({ word: '五倍', hitMs: 500 });
  await use('render_graphic', { project: 'badge', clipId, props: { word: '六倍' } });
  expect(requests.at(-1)!.graphic.props).toEqual({ word: '六倍', hitMs: 500 });
  await page.evaluate(() => { for (let i = 0; i < 3; i++) window.opencut.runAction('edit.undo'); });
  await use('get_editor_state'); await use('undo');
  expect((await app.draft()).tracks.flatMap((t) => t.clips).some((c) => c.id === clipId)).toBe(false);
});

test('用户正在改参数时智能体也来渲染：两边的改动都留下', async ({ app, page, baseURL }) => {
  const { requests, gate, use } = await connect(page, baseURL!), word = page.getByTestId('graphic-tab').getByLabel('文字', { exact: true });
  const full = () => requests.filter((r) => !r.stillsMs).map((r) => r.graphic.props);
  await app.newProject({ ratio: '16:9' });
  await use('get_editor_state');
  const placed = await use('render_graphic', { project: 'race', files: { 'index.tsx': 'export default () => null' }, atMs: 0, durationMs: 2000, width: 640, height: 360, props: { word: '四倍', color: '#ff0000' }, params: [{ key: 'word', label: '文字', type: 'text' }, { key: 'color', label: '颜色', type: 'color' }] });
  expect(placed.error, placed.text).toBe(false);
  const { clipId } = placed.json, now = async () => { const d = await app.draft(); return d.assets[(d.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId) as { assetId: string }).assetId]!.graphic!.props; };
  await select(app, clipId);
  // 面板里的改动还在等停手，智能体只想换颜色
  await word.fill('五倍');
  const first = await use('render_graphic', { project: 'race', clipId, props: { color: '#00ff00' } });
  expect(first.json.keptUserEdits, first.text).toContain('五倍');
  expect(await now()).toEqual({ word: '五倍', color: '#00ff00' });
  expect(full()).toHaveLength(2);
  // 智能体渲染到一半，用户又改了：按最新的再画一遍，不写入过时的那一版
  await use('get_editor_state');
  let release!: () => void; gate.wait = new Promise((ok) => { release = ok; });
  const second = use('render_graphic', { project: 'race', clipId, props: { color: '#0000ff' } });
  await expect.poll(() => full().length).toBe(3);
  await word.fill('六倍');
  gate.wait = null; release();
  expect((await second).json.keptUserEdits, (await second).text).toContain('六倍');
  expect(full().slice(2)).toEqual([{ word: '五倍', color: '#0000ff' }, { word: '六倍', color: '#0000ff' }]);
  expect(await now()).toEqual({ word: '六倍', color: '#0000ff' });
});
