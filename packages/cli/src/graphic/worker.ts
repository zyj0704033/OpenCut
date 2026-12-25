// 渲染进程：由 renderer.ts 启动，用工作区里用户安装的 Remotion 打包并渲染。单独成进程，取消、卡死或崩溃都不影响本机服务
import type { ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { SourceMap, createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Graphic } from '@opencut/core';
import type { GraphicStats } from './protocol.ts';
import { CONTENT_DIR, copyKit, findChrome, fingerprint, kitVersion } from './workspace.ts';

export interface RenderJob { workspace: string; graphic: Graphic; /** 输出的视频；静图时不给 */ output?: string; /** 只渲染这些时刻的静图，相对动效开头的毫秒 */ stillsMs?: number[] }
export interface RenderFailure { message: string; hint?: string; at?: string }
export type FromWorker =
  | { type: 'progress'; stage: 'prepare' | 'bundle' | 'render' | 'encode'; ratio: number }
  | { type: 'done'; stills?: string[]; logs: string[]; stats: GraphicStats }
  | ({ type: 'failed' } & RenderFailure);

/** 只用到的几个接口。Remotion 由用户安装，这里不依赖它的类型 */
type Compiler = { hooks: Record<'contextModuleFactory' | 'normalModuleFactory', { tap(name: string, fn: (factory: { hooks: { afterResolve: { tap(name: string, fn: (data: Resolved) => void): void } } }) => void): void }> };
type Resolved = { resource?: unknown; request?: unknown; createData?: { resource?: string } } | false | undefined;
interface Bundler { bundle(options: Record<string, unknown>): Promise<string> }
type Cancel = (stop: () => void) => void;
interface Renderer {
  openBrowser(name: 'chrome', options: object): Promise<{ close(options?: object): Promise<void> }>;
  ensureBrowser(options: object): Promise<unknown>;
  renderMedia(options: Record<string, unknown>): Promise<unknown>;
  renderStill(options: Record<string, unknown>): Promise<{ buffer: Buffer | null }>;
  renderFrames(options: Record<string, unknown>): Promise<unknown>;
  RenderInternals?: { callFf?(options: Record<string, unknown>): ChildProcess & Promise<unknown> };
  makeCancelSignal(): { cancelSignal: Cancel; cancel(): void };
}

/** 画面出现前先等用到的字体载入，否则开头几帧会是别的字体 */
const ENTRY = `import { createElement, useLayoutEffect } from 'react';
import { Composition, registerRoot, useCurrentFrame, useDelayRender } from 'remotion';
import * as source from './graphic/index.tsx';
const Graphic = (source as { default?: any }).default;
if (typeof Graphic !== 'function' && !(Graphic && typeof Graphic === 'object' && '$$typeof' in Graphic)) throw new Error('OPENCUT_NO_DEFAULT');
const Stage = (props: any) => {
  const frame = useCurrentFrame(), { delayRender, continueRender } = useDelayRender();
  useLayoutEffect(() => {
    void document.body.offsetHeight;
    if (document.fonts.status !== 'loading') return;
    const handle = delayRender('等待字体载入');
    void document.fonts.ready.then(() => requestAnimationFrame(() => continueRender(handle)));
  }, [frame, delayRender, continueRender]);
  return createElement(Graphic, props);
};
registerRoot(() => createElement(Composition as any, { id: 'graphic', component: Stage, width: 1920, height: 1080, fps: 30, durationInFrames: 1 }));
`;
const KEEP_BUNDLES = 4, STALE_MS = 3_600_000;

let browser: Awaited<ReturnType<Renderer['openBrowser']>> | null = null;
let stop: (() => void) | null = null;
const send = (m: FromWorker): void => { process.send?.(m); };
let shown = '';
const progress = (stage: Extract<FromWorker, { type: 'progress' }>['stage'], value: number): void => {
  const ratio = Math.min(1, Math.max(0, Math.round(value * 200) / 200)), now = `${stage}${ratio}`;
  // 没有变化的不发，下载时一秒能来几百次
  if (now !== shown) send({ type: 'progress', stage, ratio });
  shown = now;
};
const mtime = (path: string): number => { try { return statSync(path).mtimeMs; } catch { return 0; } };

/** 源码只能引用自己的文件、kit 与工作区里装好的包，不能把电脑上别的文件打包进画面 */
class Fence {
  private readonly roots: string[];
  constructor(roots: string[]) { this.roots = roots; }
  apply(compiler: Compiler): void {
    const check = (path: unknown) => {
      if (typeof path !== 'string' || !isAbsolute(path)) { if (typeof path === 'string' && path.startsWith('data:')) return; throw new Error(`OPENCUT_FENCE ${String(path)}`); }
      const file = path.split('?')[0]!;
      if (!this.roots.some((r) => { const p = relative(r, file); return p !== '..' && !p.startsWith(`..${sep}`) && !isAbsolute(p); })) throw new Error(`OPENCUT_FENCE ${file}`);
    };
    compiler.hooks.normalModuleFactory.tap('opencut', (f) => f.hooks.afterResolve.tap('opencut', (d) => { if (d) check(d.createData?.resource ?? d.resource); }));
    compiler.hooks.contextModuleFactory.tap('opencut', (f) => f.hooks.afterResolve.tap('opencut', (d) => { if (d) for (const r of Array.isArray(d.resource) ? d.resource : [d.resource]) check(r); }));
  }
}

async function bundleOf(job: RenderJob, bundler: Bundler, version: string): Promise<{ dir: string; reused: boolean }> {
  const { workspace, graphic: { files } } = job, cache = join(workspace, '.cache'), bundles = join(cache, 'bundles');
  const key = createHash('sha256').update(JSON.stringify([fingerprint(files), await kitVersion(), version, ENTRY, CONTENT_DIR, mtime(join(workspace, 'node_modules/.package-lock.json'))])).digest('hex').slice(0, 24), dir = join(bundles, key);
  if (existsSync(join(dir, 'index.html'))) { const now = new Date(); await utimes(dir, now, now).catch(() => undefined); return { dir, reused: true }; }
  await mkdir(bundles, { recursive: true });
  await sweep(bundles, KEEP_BUNDLES - 1);
  // 在工作区里展开源码，引用 react、remotion 时自然找到用户装的那一份
  // 位置固定时 webpack 能沿用缓存，快好几倍；另一个服务正占着时换个位置
  const id = `${process.pid}-${randomBytes(4).toString('hex')}`, out = join(bundles, `.${id}`);
  let build = join(cache, 'build');
  const fixed = await mkdir(build).then(() => true, () => false);
  if (!fixed) build = join(cache, `build-${id}`);
  try {
    for (const [name, content] of Object.entries(files)) { const path = join(build, 'graphic', name); await mkdir(dirname(path), { recursive: true }); await writeFile(path, content); }
    await copyKit(join(build, 'kit'));
    await writeFile(join(build, 'entry.tsx'), ENTRY);
    const roots = [await realpath(build), await realpath(join(workspace, 'node_modules'))];
    await bundler.bundle({
      entryPoint: join(build, 'entry.tsx'), outDir: out, rootDir: workspace, publicDir: join(build, 'none'), enableCaching: fixed, askAIEnabled: false, keyboardShortcutsEnabled: false,
      onProgress: (p: number) => progress('bundle', p / 100),
      rspack: true, bundlerOverride: (c: { resolve?: { alias?: object }; plugins?: unknown[] }) => ({ ...c, resolve: { ...c.resolve, alias: { ...c.resolve?.alias, '@opencut/kit': join(build, 'kit') } }, plugins: [...(c.plugins ?? []), new Fence(roots)] }),
    });
    // 其余的 source map 用不上，占掉大半空间
    await Promise.all((await readdir(out)).filter((n) => n.endsWith('.map') && n !== 'bundle.js.map').map((n) => rm(join(out, n))));
    // 自带字体有几十 MB，用链接代替复制
    if (existsSync(CONTENT_DIR)) await symlink(CONTENT_DIR, join(out, 'public'), 'junction').catch(() => cp(join(CONTENT_DIR, 'fonts'), join(out, 'public/fonts'), { recursive: true }));
    await rename(out, dir).catch((e) => { if (!existsSync(join(dir, 'index.html'))) throw e; });
    return { dir, reused: false };
  } finally { await Promise.all([build, out].map((d) => rm(d, { recursive: true, force: true }))); }
}
/** 只留最近用过的几份打包结果；上次异常退出留下的半成品一并清掉 */
async function sweep(bundles: string, keep: number): Promise<void> {
  const cache = dirname(bundles), list = async (dir: string) => Promise.all((await readdir(dir)).map(async (n) => ({ path: join(dir, n), name: n, at: (await stat(join(dir, n)).catch(() => null))?.mtimeMs ?? 0 })));
  const [done, rest] = await Promise.all([list(bundles), list(cache)]), old = Date.now() - STALE_MS;
  const extra = [...done.filter((d) => !d.name.startsWith('.')).sort((a, b) => b.at - a.at).slice(keep), ...done.filter((d) => d.name.startsWith('.') && d.at < old), ...rest.filter((d) => /^(build$|build-|out-)/.test(d.name) && d.at < old)];
  await Promise.all(extra.map((d) => rm(d.path, { recursive: true, force: true })));
}

// 编码只占一小部分时间，默认设置却会让 VP9 成为瓶颈
// 透明片段没有低清代理，关键帧密一些，定位和倒放才跟得上
const SPEED = ['-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', '-g', '30'], CRF = 20;
const BT709 = ['-colorspace:v', 'bt709', '-color_primaries:v', 'bt709', '-color_trc:v', 'bt709', '-color_range', 'tv', '-vf', 'zscale=matrix=709:range=limited:primariesin=709:primaries=709:transferin=709:transfer=709'];
/** 逐帧截图 → 把边缘颜色铺进透明处 → 编码。帧按顺序写入，写完一帧才截下一帧，内存不会堆积 */
async function renderVideo(renderer: Renderer, options: Record<string, unknown> & { concurrency: number; cancelSignal: Cancel }, { width, height, fps, frames, output }: { width: number; height: number; fps: number; frames: number; output: string }): Promise<void> {
  const licenseKey = process.env.REMOTION_LICENSE_KEY, callFf = renderer.RenderInternals?.callFf;
  const report = (n: number) => progress(n < frames ? 'render' : 'encode', n < frames ? n / frames : 0);
  // 用户设了许可证密钥时，由 Remotion 自己的完整流程计数；取不到它的编码程序时也走这里
  if (licenseKey || !callFf) {
    await renderer.renderMedia({
      ...options, ...(licenseKey ? { licenseKey } : {}), codec: 'vp9', pixelFormat: 'yuva420p', colorSpace: 'bt709', crf: CRF, overwrite: true, outputLocation: output,
      ffmpegOverride: ({ args }: { args: string[] }) => (args.includes('libvpx-vp9') ? [...args.slice(0, -1), ...SPEED, args.at(-1)!] : args),
      onProgress: (p: { renderedFrames: number }) => report(p.renderedFrames),
    });
    return;
  }
  const threads = Array.from({ length: Math.min(3, options.concurrency) }, () => ({ worker: new Worker(join(import.meta.dirname, 'bleed-thread.ts')), last: Promise.resolve() as Promise<unknown> }));
  const ffmpeg = callFf({
    bin: 'ffmpeg', indent: false, logLevel: 'error', binariesDirectory: null, cancelSignal: options.cancelSignal, options: { reject: false },
    args: ['-hide_banner', '-loglevel', 'error', '-r', String(fps), '-f', 'image2pipe', '-frame_size', String(width * height * 4), '-vcodec', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${width}x${height}`, '-i', '-', '-an',
      '-c:v', 'libvpx-vp9', ...BT709, '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', ...SPEED, '-crf', String(CRF), '-b:v', '0', '-metadata:s:v:0', 'alpha_mode=1', '-y', output],
  });
  let problem = '';
  const input = ffmpeg.stdin!, ended = new Promise<number | null>((done) => { ffmpeg.once('close', done); ffmpeg.once('error', (e) => { problem = e.message; done(-1); }); });
  ffmpeg.stderr?.on('data', (s: Buffer) => { problem = (problem + s.toString()).slice(-1000); });
  input.on('error', () => undefined);
  const check = () => { if (ffmpeg.exitCode !== null || input.destroyed) throw new Error(`视频编码中断了：${problem.trim() || '编码程序退出'}`); };
  let written = Promise.resolve(), next = 0;
  const waiting = new Map<number, () => void>();
  try {
    await renderer.renderFrames({
      ...options, outputDir: null, onStart: () => undefined, onFrameUpdate: () => undefined,
      onFrameBuffer: async (png: Buffer, frame: number) => {
        const t = threads[frame % threads.length]!, made = t.last.then(async () => {
          const reply = once(t.worker, 'message');
          t.worker.postMessage(png);
          return (await reply)[0] as { data: Uint8Array; width: number; height: number; error?: string };
        });
        t.last = made.catch(() => undefined);
        const r = await made;
        if (r.error || r.width !== width || r.height !== height) throw new Error(r.error ?? `截图尺寸不对：${r.width}x${r.height}`);
        while (next !== frame) await new Promise<void>((ok) => { waiting.set(frame, ok); });
        check();
        written = written.then(async () => { if (!input.write(r.data)) await Promise.race([once(input, 'drain'), ended]); });
        await written;
        check();
        report(++next);
        waiting.get(next)?.();
        waiting.delete(next);
      },
    });
    input.end();
    if (await ended !== 0) throw new Error(`视频编码失败：${problem.trim()}`);
  } finally { ffmpeg.kill('SIGKILL'); await Promise.all(threads.map((t) => t.worker.terminate())); }
}

async function run(job: RenderJob): Promise<void> {
  const began = Date.now(), require = createRequire(join(job.workspace, 'package.json')), logs: string[] = [];
  let bundleDir = '';
  shown = '';
  try {
    progress('prepare', 0);
    const bundler = require('@remotion/bundler') as Bundler, renderer = require('@remotion/renderer') as Renderer, { version } = require('@remotion/renderer/package.json') as { version: string };
    const { cancelSignal, cancel } = renderer.makeCancelSignal();
    stop = cancel;
    const chrome = findChrome(), using = chrome ? { browserExecutable: chrome, chromeMode: 'chrome-for-testing' } : { chromeMode: 'headless-shell' };
    // 打包时就把浏览器打开，两件事不用排队
    const opening = browser ? Promise.resolve(browser) : (async () => {
      if (!chrome) await renderer.ensureBrowser({ ...using, logLevel: 'error', onBrowserDownload: () => ({ version: null, onProgress: ({ percent }: { percent: number }) => progress('prepare', percent) }) });
      return renderer.openBrowser('chrome', { ...using, logLevel: 'error' });
    })();
    opening.catch(() => undefined);
    const { dir, reused } = await bundleOf(job, bundler, version), bundled = Date.now();
    bundleDir = dir;
    try { browser = await opening; } catch (e) { send({ type: 'failed', message: `打不开用来渲染的浏览器：${firstLine(e)}`, hint: chrome ? `用的是 ${chrome}。可以用环境变量 CHROME_PATH 指定别的 Chrome` : '安装 Google Chrome 后重试' }); return; }
    const { width, height, fps, durationMs, props } = job.graphic, frames = Math.max(1, Math.round(durationMs * fps / 1000));
    const composition = { id: 'graphic', width, height, fps, durationInFrames: frames, defaultProps: {}, props, defaultCodec: null, defaultOutName: null, defaultVideoImageFormat: null, defaultPixelFormat: null, defaultProResProfile: null, defaultSampleRate: null };
    const onBrowserLog = ({ type, text }: { type: string; text: string }) => { if (logs.length < 20 && !/Download the React DevTools/.test(text)) logs.push(`${type === 'log' ? '' : `${type}: `}${text}`.slice(0, 300)); };
    const shared = { composition, serveUrl: dir, inputProps: props, puppeteerInstance: browser, ...using, onBrowserLog, cancelSignal, logLevel: 'error', timeoutInMilliseconds: 30_000 };
    let stills: string[] | undefined;
    if (job.stillsMs) {
      stills = [];
      for (const ms of job.stillsMs) {
        const { buffer } = await renderer.renderStill({ ...shared, frame: Math.min(frames - 1, Math.max(0, Math.round(ms * fps / 1000))), output: null, imageFormat: 'png' });
        stills.push(buffer!.toString('base64'));
        progress('render', stills.length / job.stillsMs.length);
      }
    } else {
      const limit = Number(process.env.OPENCUT_GRAPHIC_CONCURRENCY), concurrency = Math.max(1, limit || Math.min(6, Math.floor(availableParallelism() / 2)));
      await renderVideo(renderer, { ...shared, imageFormat: 'png', muted: true, concurrency }, { width, height, fps, frames, output: job.output! });
    }
    send({ type: 'done', ...(stills ? { stills } : {}), logs, stats: { totalMs: Date.now() - began, bundleMs: bundled - began, renderMs: Date.now() - bundled, frames: job.stillsMs?.length ?? frames, reused } });
  } catch (e) { send({ type: 'failed', ...explain(e, job.graphic.files, bundleDir) }); } finally { stop = null; }
}

// ---------- 把错误说成人话，并指到源码的行 ----------

const plain = (e: unknown): string => String(e instanceof Error ? e.message : e).replace(/\u001b\[[0-9;]*m/g, '');
const firstLine = (e: unknown): string => plain(e).trim().split('\n')[0]!.slice(0, 300);
/** 在源码里找某段文字所在的行 */
function locate(files: Record<string, string>, text: string): string | undefined {
  for (const [name, code] of Object.entries(files)) { const i = code.split('\n').findIndex((l) => l.includes(text)); if (i >= 0) return `${name}:${i + 1}`; }
  return undefined;
}
/** 打包程序只附上出错处的几行代码而不说是哪个文件，按内容对回去 */
function framed(files: Record<string, string>, text: string): string | undefined {
  const line = Number(/╭─\[(\d+):\d+\]/.exec(text)?.[1] ?? 0), shown = [...text.matchAll(/^\D*?(\d+) │ ?(.*)$/gm)].map((m) => [Number(m[1]), m[2]!.replace(/^[╭╰│]─?▶?/, '').trim()] as const);
  for (const [name, code] of Object.entries(files)) { const lines = code.split('\n'); if (shown.length && shown.every(([n, t]) => (lines[n - 1] ?? '').trim() === t)) return `${name}:${line}`; }
  return undefined;
}
/** 报错堆栈里的打包后位置 → 源码位置，取最靠内的一处动效自己的代码 */
function sourceLine(stack: string, dir: string): string | undefined {
  let map: SourceMap;
  try { map = new SourceMap(JSON.parse(readFileSync(join(dir, 'bundle.js.map'), 'utf8')) as ConstructorParameters<typeof SourceMap>[0]); } catch { return undefined; }
  for (const [, line, column] of stack.matchAll(/bundle\.js(?:\?[^:]*)?:(\d+):(\d+)/g)) {
    const found = map.findEntry(Number(line) - 1, Number(column) - 1), m = 'originalSource' in found ? /[\\/]build[\w-]*[\\/]graphic[\\/](.+)$/.exec(found.originalSource) : null;
    if (m && 'originalLine' in found) return `${m[1]!.replaceAll('\\', '/')}:${found.originalLine + 1}`;
  }
  return undefined;
}
export function explain(error: unknown, files: Record<string, string>, bundleDir: string): RenderFailure {
  const text = plain(error), stack = error instanceof Error ? `${error.stack ?? ''}\n${JSON.stringify((error as { stackFrame?: unknown }).stackFrame ?? '')}` : '';
  if (text.includes('OPENCUT_NO_DEFAULT')) return { message: 'index.tsx 没有默认导出组件', hint: '写成 export default function 名称(props) { … }', at: 'index.tsx:1' };
  const fence = /OPENCUT_FENCE (.+)/.exec(text);
  if (fence) return { message: '源码引用了动效文件夹以外的文件', hint: `只能引用自己文件夹里的文件、@opencut/kit 和工作区里装好的包：${fence[1]!.split(/[\\/]/).at(-1)!.slice(0, 80)}` };
  const missing = /Can't resolve '([^']+)'/.exec(text);
  if (missing) { const name = missing[1]!, at = locate(files, name); return { message: `找不到 ${name}`, hint: name.startsWith('.') ? '检查文件名和相对路径' : '工作区里没有装这个包。优先用 @opencut/kit 和 Remotion 自带的能力；确实需要时先征得用户同意再安装', ...(at ? { at } : {}) }; }
  const unknown = /export '([^']+)'.*? was not found in '([^']+)'/.exec(text);
  if (unknown) { const at = locate(files, unknown[1]!); return { message: `${unknown[2]!.replace(/^.*[\\/]build[\w-]*[\\/]kit.*$/, '@opencut/kit')} 里没有 ${unknown[1]!}`, hint: '检查名称是否写对', ...(at ? { at } : {}) }; }
  const syntax = [...text.matchAll(/Syntax Error: (.+)/g)].map((m) => m[1]!.trim());
  if (syntax.length) { const at = framed(files, text); return { message: `代码写法有误：${syntax.slice(0, 3).join('；').slice(0, 300)}`, ...(at ? { at } : {}) }; }
  const css = /\((\d+):\d+\) \S*?[\\/]graphic[\\/](\S+\.css) (.+)/.exec(text);
  if (css) return { message: `样式写法有误：${css[3]!.slice(0, 200)}`, at: `${css[2]!.replaceAll('\\', '/')}:${css[1]!}` };
  const json = /graphic[\\/]([\w\-./\\]+\.\w+)/.exec(text), at = bundleDir ? sourceLine(stack, bundleDir) : json ? json[1]!.replaceAll('\\', '/') : undefined, where = at ? { at } : {};
  const label = /"([^"]{1,80})"/.exec(text)?.[1];
  if (/delayRender\(\)/.test(text)) return { message: '画面一直没有准备好：有 delayRender() 等了 30 秒还没结束', hint: `检查图片、字体地址和异步代码，成功或失败都要调用 continueRender()${label ? `（在等：${label}）` : ''}`, ...where };
  const invalid = /Minified React error #(\d+)/.exec(text);
  if (invalid) return { message: invalid[1] === '130' ? '用到的某个组件是 undefined，多半是导入的名称写错了' : `React 报错 #${invalid[1]}`, hint: `https://react.dev/errors/${invalid[1]}`, ...where };
  return { message: `${bundleDir ? '渲染出错' : '打包失败'}：${text.trim().slice(0, 500)}`, ...where };
}

async function quit(): Promise<void> {
  await browser?.close({ silent: true }).catch(() => undefined);
  const temp = process.env.TMPDIR ?? '';
  if (basename(temp).startsWith('opencut-render-')) await rm(temp, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  process.exit(0);
}
if (process.send) {
  process.on('message', (m: { type: 'render'; job: RenderJob } | { type: 'cancel' } | { type: 'quit' }) => { if (m.type === 'render') void run(m.job); else if (m.type === 'cancel') stop?.(); else void quit(); });
  // 本机服务没了，跟着退出，不留下浏览器
  process.on('disconnect', () => { stop?.(); void quit(); });
  process.on('unhandledRejection', () => undefined);
}
