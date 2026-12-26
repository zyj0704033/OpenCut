import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { callGraphic, reviewSource } from '../src/graphic/agent.ts';
import { bleed, decodePng } from '../src/graphic/bleed.ts';
import { Fence, type Compiler, type Resolved } from '../src/graphic/fence.ts';
import type { GraphicEvent } from '../src/graphic/protocol.ts';
import { createRenderer, tempRoot } from '../src/graphic/renderer.ts';
import { createGraphicService, type GraphicService } from '../src/graphic/service.ts';
import { checkFiles, contestProjects, fingerprint, graphicStatus, isTrusted, listProjects, parseGraphic, projectDir, readProject, trust, writeProject } from '../src/graphic/workspace.ts';
import type { LiveClient } from '../src/live/client.ts';
import type { LiveReply } from '../src/live/protocol.ts';

let dir: string, workspace: string, server: Server, service: GraphicService, url: string;
const CODE = 'export default function A() { return null; }';
const source = (files: Record<string, string> = { 'index.tsx': CODE }, extra: object = {}) => ({ engine: 'remotion', files, props: { title: '你好' }, params: [{ key: 'title', label: '标题', type: 'text' }], width: 101, height: 60, fps: 10, durationMs: 500, ...extra });

/** 假的 Remotion：接口与真的相同，不打包也不开浏览器。源码里写的字样决定它怎么表现 */
async function installFake(): Promise<void> {
  const put = async (name: string, code: string) => { const at = join(workspace, 'node_modules', name); await mkdir(at, { recursive: true }); await writeFile(join(at, 'package.json'), JSON.stringify({ name, version: name.includes('react') ? '19.0.0' : '4.0.1', main: 'index.js' })); await writeFile(join(at, 'index.js'), code); };
  await put('remotion', ''); await put('react', ''); await put('react-dom', '');
  await put('@remotion/bundler', `const fs = require('fs'), path = require('path');
    exports.bundle = async ({ entryPoint, outDir }) => {
      const code = fs.readFileSync(path.join(path.dirname(entryPoint), 'graphic/index.tsx'), 'utf8');
      if (code.includes('SYNTAX')) throw new Error("× Syntax Error: Expression expected\\n   ╭─[2:9]\\n 1 │ first\\n 2 │ const SYNTAX = ;\\n   ╰────");
      fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, 'index.html'), code); fs.appendFileSync(path.join(process.cwd(), '../bundles.log'), 'x'); return outDir; };`.replace("path.join(process.cwd(), '../bundles.log')", JSON.stringify(join(dir, 'bundles.log'))));
  await put('@remotion/renderer', `const fs = require('fs'), path = require('path');
    const wait = (ms, options) => new Promise((ok, bad) => { const t = setTimeout(ok, ms); options.cancelSignal(() => { clearTimeout(t); bad(new Error('renderMedia() got cancelled')); }); });
    exports.openBrowser = async () => { fs.appendFileSync(${JSON.stringify(join(dir, 'browsers.log'))}, 'x'); return { close: async () => {} }; };
    exports.ensureBrowser = async () => {};
    exports.makeCancelSignal = () => { const f = []; return { cancelSignal: (c) => f.push(c), cancel: () => f.forEach((c) => c()) }; };
    exports.renderStill = async (o) => ({ buffer: Buffer.from('still' + o.frame) });
    exports.renderMedia = async (o) => {
      const code = fs.readFileSync(path.join(o.serveUrl, 'index.html'), 'utf8');
      o.onProgress({ renderedFrames: 1, encodedFrames: 0 });
      if (code.includes('HANG')) await new Promise(() => {});
      if (code.includes('SLOW')) await wait(60000, o);
      if (code.includes('CRASH')) process.exit(7);
      fs.writeFileSync(o.outputLocation, JSON.stringify({ props: o.inputProps, secret: process.env.MY_API_KEY || null, frames: o.composition.durationInFrames, width: o.composition.width }));
    };`);
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'opencut-graphic-test-'));
  workspace = join(dir, 'graphics');
  const chrome = join(dir, 'chrome');
  await writeFile(chrome, '#!/bin/sh\n'); await chmod(chrome, 0o755);
  Object.assign(process.env, { OPENCUT_GRAPHICS: workspace, CHROME_PATH: chrome, MY_API_KEY: 'secret' });
  service = createGraphicService({ renderer: createRenderer({ stallMs: 8000 }) });
  server = createServer((req, res) => { if (!service.handle(req, res)) res.writeHead(404).end(); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/graphic/`;
});
afterEach(async () => {
  service.close(); server.closeAllConnections(); await new Promise((ok) => server.close(ok));
  for (const k of ['OPENCUT_GRAPHICS', 'CHROME_PATH', 'MY_API_KEY']) delete process.env[k];
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});
const post = (body: unknown, init: RequestInit = {}) => fetch(`${url}render`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...init });
const events = async (body: unknown) => (await (await post(body)).text()).trim().split('\n').map((l) => JSON.parse(l) as GraphicEvent);
const last = async (body: unknown) => (await events(body)).at(-1)!;
const leftovers = async () => (await readdir(join(workspace, '.cache')).catch(() => [])).filter((n) => /^(out|build)/.test(n));

describe('渲染服务', () => {
  it('没装 Remotion 时说明怎么装；版本不一致也算没装好', async () => {
    const status = await (await fetch(`${url}status`)).json();
    expect(status).toMatchObject({ ready: false, version: null, workspace });
    expect(status.install).toMatch(/^npm install --prefix ".+graphics" .*remotion@4 @remotion\/bundler@4 @remotion\/renderer@4 react@19 react-dom@19$/);
    expect(await last({ graphic: source(), trust: true })).toMatchObject({ type: 'failed', hint: expect.stringContaining('npm install') });
    await installFake();
    expect(graphicStatus()).toMatchObject({ ready: true, version: '4.0.1' });
    await writeFile(join(workspace, 'node_modules/@remotion/bundler/package.json'), '{"version":"4.0.2"}');
    expect(graphicStatus().ready).toBe(false);
  });

  it('没确认过的代码不运行；确认后按内容记住，改参数不必再问，改代码要', async () => {
    await installFake();
    expect(await events({ graphic: source() })).toEqual([{ type: 'untrusted' }]);
    expect(existsSync(join(dir, 'bundles.log'))).toBe(false);
    const done = await last({ graphic: source(), trust: true });
    expect(done).toMatchObject({ type: 'done', graphic: { engineVersion: '4.0.1', width: 102, height: 60 }, stats: { frames: 5, reused: false } });
    const file = `${url}file/${(done as { file: string }).file}`, video = await fetch(file);
    expect(video.headers.get('content-type')).toBe('video/webm');
    // 动效代码所在的进程拿不到密钥
    expect(await video.json()).toEqual({ props: { title: '你好' }, secret: null, frames: 5, width: 102 });
    expect((await fetch(file)).status).toBe(404);
    // 打包结果和浏览器都沿用
    expect(await last({ graphic: source(undefined, { props: { title: '换字' } }) })).toMatchObject({ type: 'done', stats: { reused: true } });
    expect([await readFile(join(dir, 'bundles.log'), 'utf8'), await readFile(join(dir, 'browsers.log'), 'utf8')]).toEqual(['x', 'x']);
    expect(await last({ graphic: source({ 'index.tsx': `${CODE}//` }) })).toEqual({ type: 'untrusted' });
  });

  it('静图、报错位置、崩溃与卡死都有交代，之后还能继续用', async () => {
    await installFake();
    expect(await last({ graphic: source(), trust: true, stillsMs: [0, 200, 9999] })).toMatchObject({ type: 'stills', images: ['still0', 'still2', 'still4'].map((s) => Buffer.from(s).toString('base64')) });
    expect(await last({ graphic: source({ 'a.ts': 'x\ny', 'index.tsx': 'first\nconst SYNTAX = ;' }), trust: true })).toMatchObject({ type: 'failed', message: '代码写法有误：Expression expected', at: 'index.tsx:2' });
    expect(await last({ graphic: source({ 'index.tsx': 'CRASH' }), trust: true })).toMatchObject({ type: 'failed', message: '渲染程序意外退出' });
    expect(await last({ graphic: source({ 'index.tsx': 'HANG' }), trust: true })).toMatchObject({ type: 'failed', message: '渲染没有进展，已停止' });
    expect(await last({ graphic: source() })).toMatchObject({ type: 'done' });
    expect(await leftovers()).toHaveLength(1); // 还没取走的那份
  }, 45_000);

  it('页面断开即取消，不留文件，下一次照常', async () => {
    await installFake();
    const abort = new AbortController(), r = await post({ graphic: source({ 'index.tsx': 'SLOW' }), trust: true }, { signal: abort.signal }), reader = r.body!.getReader();
    let seen = ''; while (!seen.includes('"render"')) seen += new TextDecoder().decode((await reader.read()).value);
    abort.abort();
    await reader.read().catch(() => undefined);
    expect(await last({ graphic: source(), trust: true })).toMatchObject({ type: 'done' });
    expect(await leftovers()).toHaveLength(1);
    expect(await readFile(join(dir, 'browsers.log'), 'utf8')).toBe('x');
  });

  it('打包途中被强行结束留下的半成品，下一次就清掉重用；还在用的不动', async () => {
    await installFake();
    const cache = join(workspace, '.cache'), build = join(cache, 'build'), gone = 2 ** 22 + 1;
    await mkdir(join(cache, `bundles/.${gone}-ab`), { recursive: true }); await mkdir(join(cache, `build-${gone}-ab`));
    await mkdir(build); await writeFile(join(build, '.owner'), String(gone));
    expect(await last({ graphic: source(), trust: true, stillsMs: [0] })).toMatchObject({ type: 'stills' });
    expect(await leftovers()).toEqual([]);
    expect((await readdir(join(cache, 'bundles'))).filter((n) => n.startsWith('.'))).toEqual([]);
    await mkdir(build); await writeFile(join(build, '.owner'), String(process.pid));
    expect(await last({ graphic: source({ 'index.tsx': `${CODE}//` }), trust: true, stillsMs: [0] })).toMatchObject({ type: 'stills' });
    expect(await leftovers()).toEqual(['build']);
  });

  it.runIf(process.platform === 'linux')('系统给的临时目录太长时改用 /tmp，否则浏览器打不开', () => {
    expect(tempRoot('/tmp')).toBe('/tmp');
    expect(tempRoot('/run/user/1000')).toBe('/run/user/1000');
    expect(tempRoot(`/home/someone/${'x'.repeat(40)}`)).toBe('/tmp');
  });

  it('只接受本机同源页面的 JSON 请求，并校验内容', async () => {
    await installFake();
    const code = (headers: Record<string, string>, body = JSON.stringify({ graphic: source(), trust: true })) => new Promise<number>((ok, bad) => { const r = httpRequest(`${url}render`, { method: 'POST', headers }, (x) => { x.resume(); ok(x.statusCode!); }); r.on('error', bad); r.end(body); });
    const type = { 'content-type': 'application/json' };
    expect(await code({ ...type, origin: 'https://evil.example' })).toBe(403);
    expect(await code({ ...type, 'sec-fetch-site': 'cross-site' })).toBe(403);
    expect(await code({ ...type, host: 'evil.example' })).toBe(403);
    expect(await code({ 'content-type': 'text/plain' })).toBe(415);
    expect(await code(type, '{')).toBe(400);
    expect(await code(type, JSON.stringify({ graphic: source(), trust: true, stillsMs: Array(20).fill(0) }))).toBe(400);
    expect(await code(type, `{"graphic":{"padding":"${'x'.repeat(9_000_000)}"}}`)).toBe(400);
    for (const props of [{ 'a-b': 1 }, { dangerouslySetInnerHTML: 'x' }, { children: 'x' }]) expect(await code(type, JSON.stringify({ graphic: source(undefined, { props }) })), JSON.stringify(props)).toBe(400);
    const sly = parseGraphic(JSON.parse(JSON.stringify(source()).replace('"title":"你好"', '"title":"a","__proto__":[{"x":1}]')));
    expect([Object.getOwnPropertyNames(sly.props), Object.getPrototypeOf(sly.props)]).toEqual([['title'], Object.prototype]);
    expect(existsSync(join(dir, 'bundles.log'))).toBe(false);
  });
});

describe('打包时能引用什么', () => {
  const root = join(tmpdir(), 'ws/build'), modules = join(tmpdir(), 'ws/node_modules'), css = join(modules, 'css-loader/index.js'), style = join(modules, 'style-loader/index.js');
  const taps: Record<string, (d: Resolved) => void> = {}, hook = (name: string) => ({ tap: (_: string, fn: (f: any) => void) => fn({ hooks: { afterResolve: { tap: (_: string, g: (d: Resolved) => void) => { taps[name] = g; } } } }) });
  new Fence([root, modules]).apply({ options: { module: { rules: [{ test: /css/, use: [style, { loader: css, options: {} }] }, { oneOf: [{ loader: 'builtin:swc-loader', options: {} }] }] } }, hooks: { normalModuleFactory: hook('normal'), contextModuleFactory: hook('context') } } as unknown as Compiler);
  const load = (resource: string, loaders = '', request = './a', issuer = join(root, 'graphic/index.tsx')) => () => taps.normal!({ request, contextInfo: { issuer }, createData: { resource, request: `${loaders}${resource}` } });
  const own = join(root, 'graphic/a.ts');
  it('自己的文件、装好的包，以及打包配置自带的 loader', () => {
    expect(load(own, 'builtin:swc-loader??ruleSet[1].rules[0]!')).not.toThrow();
    expect(load(join(modules, 'react/index.js'))).not.toThrow();
    // css-loader 处理 @import 时自己会写出带 ! 的请求
    expect(load(join(root, 'graphic/b.css'), `${css}??ruleSet[1]!`, '-!../../node_modules/css-loader/index.js??ruleSet[1]!./b.css', join(root, 'graphic/a.css'))).not.toThrow();
  });
  it('别处的文件、自带的 loader、写在源码里的 ! 都拒绝', () => {
    for (const bad of [
      load('/etc/passwd.json'), load(own, `${join(root, 'graphic/tool.ts')}!`), load(own, `${join(modules, 'cross-spawn/index.js')}!`), load(own, `${css}?{"url":true}!`),
      load(own, '', '!!./tool.ts!./a.ts'), load(own, `${css}??ruleSet[1]!`, '!!css-loader!./a.ts'), load(own, `${join(root, 'graphic/tool.ts')}!`, '-!../css-loader!!!./tool.ts!./b.css', join(root, 'graphic/a.css')),
    ]) expect(bad).toThrow('OPENCUT_FENCE');
    expect(() => taps.context!({ request: '!!./tool.ts!./', resource: root })).toThrow('OPENCUT_FENCE');
    expect(() => taps.context!({ request: '../..', resource: '/etc' })).toThrow('OPENCUT_FENCE');
  });
});

describe('源码与工作区', () => {
  it('文件名不能离开自己的文件夹，也不能冒充别的内容', () => {
    for (const bad of ['../a.ts', 'a/../../b.ts', '/etc/a.ts', 'a//b.ts', '.env.ts', 'node_modules/react/index.ts', 'graphic.json', 'a.js', 'a.sh', 'C:\\a.ts']) expect(() => checkFiles({ 'index.tsx': '', [bad]: '' }), bad).toThrow('文件名');
    expect(() => checkFiles({ 'a.ts': '' })).toThrow('index.tsx');
    expect(() => checkFiles({ 'index.tsx': 'x'.repeat(200_001) })).toThrow('过大');
    expect(() => checkFiles({ 'index.tsx': '', 'parts/bar.tsx': '', 'data.json': '' })).not.toThrow();
    for (const bad of ['..', '../x', '/etc', 'a/b', '.hidden', '']) expect(() => projectDir(bad), bad).toThrow('项目');
  });

  it('不跟随符号链接读写', async () => {
    const outside = join(dir, 'outside');
    await mkdir(outside); await writeFile(join(outside, 'secret.json'), '{}');
    const at = await writeProject('a', { 'index.tsx': CODE }, {});
    await symlink(join(outside, 'secret.json'), join(at, 'data.json'));
    await expect(readProject('a')).rejects.toThrow('符号链接');
    await expect(writeProject('a', { 'data.json': 'hacked' }, {})).rejects.toThrow('项目以外');
    await rm(join(at, 'data.json')); await symlink(outside, join(at, 'parts'));
    await expect(writeProject('a', { 'parts/x.ts': 'hacked' }, {})).rejects.toThrow('项目以外');
    await symlink(outside, join(workspace, 'projects/link'));
    await expect(writeProject('link', { 'index.tsx': '' }, {})).rejects.toThrow('符号链接');
    expect(await readdir(outside)).toEqual(['secret.json']);
  });

  it('评测的选手各用一个文件夹：同名项目不会互相覆盖，也看不到对方的', async () => {
    await writeProject('chart', { 'index.tsx': CODE }, {});
    try {
      process.env.OPENCUT_GRAPHIC_PROJECTS = contestProjects('trial_1'); await writeProject('chart', { 'index.tsx': 'A' }, {});
      process.env.OPENCUT_GRAPHIC_PROJECTS = contestProjects('trial_2'); expect(await listProjects()).toEqual([]);
      await writeProject('chart', { 'index.tsx': 'B' }, {});
      process.env.OPENCUT_GRAPHIC_PROJECTS = contestProjects('trial_1'); expect((await readProject('chart')).files).toEqual({ 'index.tsx': 'A' });
    } finally { delete process.env.OPENCUT_GRAPHIC_PROJECTS; }
    expect((await readProject('chart')).files).toEqual({ 'index.tsx': CODE });
  });

  it('随应用发布的范例不必再问，改过一个字就要问', async () => {
    const files = { 'index.tsx': await readFile(join(import.meta.dirname, '../graphic-kit/examples/data-bars/index.tsx'), 'utf8') };
    expect(await isTrusted(files)).toBe(true);
    expect(await isTrusted({ 'index.tsx': `${files['index.tsx']} ` })).toBe(false);
  });

  it('指纹与文件顺序无关，与内容和文件名有关', () => {
    expect(fingerprint({ 'a.ts': '1', 'index.tsx': '2' })).toBe(fingerprint({ 'index.tsx': '2', 'a.ts': '1' }));
    expect(fingerprint({ 'a.ts': '1', 'index.tsx': '2' })).not.toBe(fingerprint({ 'b.ts': '1', 'index.tsx': '2' }));
  });
});

describe('智能体工具', () => {
  const calls: { tool: string; args: any }[] = [];
  let answer: LiveReply;
  const live: LiveClient = { async call(tool, args = {}) { calls.push({ tool, args }); return answer; } };
  const run = async (name: string, args: Record<string, unknown> = {}, inline = true) => { const r = await callGraphic(live, name, args, { inline }); return { ...r, text: r.content }; };
  beforeEach(() => { calls.length = 0; answer = { content: '{"ok":true,"clipId":"clip_1"}', isError: false }; });

  it('没装 Remotion 时让它先问用户，不想装就用别的办法', async () => {
    const r = await run('render_graphic', { project: 'a', files: { 'index.tsx': CODE }, atMs: 0 });
    expect(r.isError).toBe(true);
    for (const s of ['同意', 'npm install', '关键帧', 'remotion.dev/docs/license']) expect(r.text).toContain(s);
    expect((await run('graphic_status')).text).toContain('"ready":false');
    expect(calls).toHaveLength(0);
  });

  it('直接传源码：写进工作区、自动可信；之后只传改动的文件', async () => {
    await installFake();
    await run('render_graphic', { project: 'chart', files: { 'index.tsx': "import './a'; export default () => null", 'a.ts': 'one' }, atMs: 1000, durationMs: 2000, props: { a: 1, b: 2 } });
    expect(calls[0]).toMatchObject({ tool: 'render_graphic', args: { name: 'chart', atMs: 1000, graphic: { durationMs: 2000, props: { a: 1, b: 2 } } } });
    expect(await isTrusted(calls[0]!.args.graphic.files)).toBe(true);
    const r = await run('render_graphic', { project: 'chart', files: { 'a.ts': 'Math.random()' }, clipId: 'clip_1', props: { b: 3 }, preview: [100] });
    expect(calls[1]!.args).toMatchObject({ clipId: 'clip_1', previewMs: [100], graphic: { durationMs: 2000, props: { a: 1, b: 3 }, files: { 'a.ts': 'Math.random()' } } });
    expect(calls[1]!.args.graphic.files['index.tsx']).toContain('./a');
    expect(r.text).toContain('a.ts:1 每帧结果不同');
    expect(JSON.parse(await readFile(join(workspace, 'projects/chart/graphic.json'), 'utf8'))).toMatchObject({ durationMs: 2000, props: { a: 1, b: 3 } });
    expect((await run('render_graphic', { project: 'nope', atMs: 0 })).isError).toBe(true);
    await expect(run('render_graphic', { project: 'chart', atMs: 0, durationMs: -5 })).rejects.toThrow('durationMs');
    await expect(run('render_graphic', { project: '../x', files: { 'index.tsx': '' }, atMs: 0 })).rejects.toThrow('项目');
  });

  it('取回源码：别处来的要用户同意才运行，不覆盖同名项目', async () => {
    await installFake();
    await writeProject('图表', { 'index.tsx': '别的内容' }, {});
    answer = { content: JSON.stringify({ graphic: { ...source(), engineVersion: '4' }, name: '图表', startMs: 0 }), isError: false };
    const r = JSON.parse((await run('open_graphic', { clipId: 'clip_9' })).text);
    expect(r).toMatchObject({ project: '图表-2', clipId: 'clip_9', source: { 'index.tsx': CODE }, untrusted: expect.stringContaining('同意') });
    expect(JSON.parse((await run('open_graphic', { clipId: 'clip_9' }, false)).text)).toMatchObject({ project: '图表-2' });
    calls.length = 0;
    const refused = await run('render_graphic', { project: '图表-2', files: { 'index.tsx': `${CODE} // 改过` }, clipId: 'clip_9' });
    expect(refused.text).toContain('trust: true');
    expect(calls).toHaveLength(0);
    await run('render_graphic', { project: '图表-2', clipId: 'clip_9', trust: true });
    await run('render_graphic', { project: '图表-2', clipId: 'clip_9' });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.args).toMatchObject({ name: '图表', graphic: { width: 101, params: [{ key: 'title' }] } });
    // 本机写过的直接可以改
    await trust({ 'index.tsx': CODE });
    expect((await run('open_graphic', { clipId: 'clip_9', project: 'mine' })).text).not.toContain('untrusted');
  });

  it('指南列出主题与范例，范例给出源码', async () => {
    const all = (await run('graphic_guide')).text;
    const example = /^- ([\w-]+)：.*（范例源码）$/m.exec(all)![1]!;
    expect((await run('graphic_guide', { topic: example })).text).toContain('// index.tsx');
    expect((await run('graphic_guide', { topic: '../../package' })).text).toContain('没有');
  });

  it('指出不会逐帧推进的写法', () => {
    expect(reviewSource({ 'index.tsx': "const a = Math.random();\n// setTimeout(x)\n<b style={{ transition: 'all 1s' }}/>\n<b style={{ animation: 'none' }}/>\nconst transitionMs = 3;" })).toEqual([expect.stringMatching(/^index\.tsx:1 /), expect.stringMatching(/^index\.tsx:3 /)]);
  });
});

describe('透明边缘', () => {
  const png = (width: number, height: number, rgba: number[]) => {
    const chunk = (type: string, data: Buffer) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); return b; };
    const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 6;
    // 每行用不同的过滤方式编码，解码都要对
    const rows = Array.from({ length: height }, (_, y) => {
      const f = y % 5, at = (x: number, r: number) => (x < 0 || r < 0 ? 0 : rgba[r * width * 4 + x]!);
      return Buffer.from([f, ...Array.from({ length: width * 4 }, (_, x) => {
        const [v, a, b, c] = [at(x, y), at(x - 4, y), at(x, y - 1), x < 4 ? 0 : at(x - 4, y - 1)], p = a + b - c, [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        return (v - [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]!) & 255;
      })]);
    });
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
  };
  it('透明处铺上邻近的颜色，不透明的像素与透明度不变', () => {
    const width = 40, height = 24, rgba = Array.from({ length: width * height }, (_, i) => { const x = i % width; return x < 9 ? [250, (i * 7) % 256, 30, 255] : x === 9 ? [240, 120, 20, 128] : [0, 0, 0, 0]; }).flat(), r = decodePng(png(width, height, rgba));
    expect([...r.data]).toEqual(rgba);
    bleed(r);
    for (let i = 0; i < width * height; i++) {
      const p = r.data.subarray(i * 4, i * 4 + 4), before = rgba.slice(i * 4, i * 4 + 4);
      expect(p[3]).toBe(before[3]);
      if (before[3]) expect([...p]).toEqual(before); else { expect(p[0]).toBeGreaterThan(200); expect(p[2]).toBeLessThan(60); }
    }
  });
});
