import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { appendFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { GRAPHIC_LIMITS, GraphicPathSchema, GraphicSchema, type Graphic } from '@opencut/core';
import { FileError } from '../container.ts';
import { endpointDir } from '../live/endpoint.ts';
import type { GraphicStatus } from './protocol.ts';

type Files = Record<string, string>;
/** 正本随仓库发布；工作区里的 kit 只是给人和智能体查阅的副本，渲染从不读它 */
export const KIT_DIR = resolve(import.meta.dirname, '../../graphic-kit');
/** 界面自带的字体等，动效里用 staticFile('fonts/…') 引用 */
export const CONTENT_DIR = resolve(import.meta.dirname, '../../../../apps/web/public/content');
export const workspaceDir = (): string => (process.env.OPENCUT_GRAPHICS ? resolve(process.env.OPENCUT_GRAPHICS) : join(endpointDir(), 'graphics'));

const PACKAGES = ['remotion', '@remotion/bundler', '@remotion/renderer', 'react', 'react-dom'];
const versionOf = (workspace: string, name: string): string | null => { try { return (JSON.parse(readFileSync(join(workspace, 'node_modules', name, 'package.json'), 'utf8')) as { version: string }).version; } catch { return null; } };
export function installCommand(workspace = workspaceDir()): string {
  const standard = join(homedir(), '.opencut', 'graphics'), at = workspace === standard && process.platform !== 'win32' ? '~/.opencut/graphics' : `"${workspace}"`;
  return `npm install --prefix ${at} --ignore-scripts --no-audit --no-fund remotion@4 @remotion/bundler@4 @remotion/renderer@4 react@19 react-dom@19`;
}
export function graphicStatus(workspace = workspaceDir()): GraphicStatus {
  const [remotion, bundler, renderer, ...react] = PACKAGES.map((p) => versionOf(workspace, p));
  // 三个包的版本必须一致，否则渲染时会出莫名其妙的错
  const ready = !!remotion && remotion === bundler && remotion === renderer && react.every(Boolean);
  return { ready, workspace, version: remotion ?? null, install: installCommand(workspace) };
}

/** 用户已有的 Chrome。都没有时返回 null，由 Remotion 下载一个 */
export function findChrome(env: NodeJS.ProcessEnv = process.env): string | null {
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  const paths = env.CHROME_PATH ? [env.CHROME_PATH] : process.platform === 'darwin'
    ? ['', homedir()].flatMap((root) => ['Google Chrome', 'Chromium', 'Microsoft Edge'].map((n) => `${root}/Applications/${n}.app/Contents/MacOS/${n}`))
    : process.platform === 'win32' ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].flatMap((root) => (root ? [join(root, 'Google/Chrome/Application/chrome.exe'), join(root, 'Microsoft/Edge/Application/msedge.exe')] : []))
      : (env.PATH ?? '').split(delimiter).filter(Boolean).flatMap((d) => names.map((n) => join(d, n)));
  return paths.find((p) => existsSync(p)) ?? null;
}

// ---------- 源码校验与信任 ----------

/** 素材里的源码可能来自别人的工程，写到磁盘和打包之前都要过这一关 */
export function checkFiles(files: Files): void {
  const names = Object.keys(files);
  for (const name of names) {
    if (!GraphicPathSchema.safeParse(name).success || name.startsWith('/') || name.includes('//') || name.split('/').includes('node_modules') || name === 'graphic.json') throw new FileError(`不能使用这个文件名：${name.slice(0, 120)}。只能是 tsx、ts、css、json、svg 文本，且在动效自己的文件夹里`);
    if (typeof files[name] !== 'string') throw new FileError(`${name} 的内容应为文字`);
    if (files[name].length > GRAPHIC_LIMITS.file) throw new FileError(`${name} 过大，单个文件最多 ${GRAPHIC_LIMITS.file / 1000}K 字符`);
  }
  if (!names.includes('index.tsx')) throw new FileError('缺少 index.tsx，它应默认导出一个 React 组件');
  if (names.length > GRAPHIC_LIMITS.files) throw new FileError(`文件过多，最多 ${GRAPHIC_LIMITS.files} 个`);
  if (names.reduce((n, k) => n + files[k]!.length, 0) > GRAPHIC_LIMITS.total) throw new FileError(`源码过大，合计最多 ${GRAPHIC_LIMITS.total / 1000}K 字符`);
}
const PROP = /^[A-Za-z][A-Za-z0-9_]{0,39}$/, RESERVED = new Set(['key', 'ref', 'children', 'constructor', 'dangerouslySetInnerHTML']);
export function parseGraphic(value: unknown): Graphic {
  const r = GraphicSchema.safeParse(value);
  if (!r.success) { const [i] = r.error.issues; throw new FileError(`动效的 ${i!.path.map(String).join('.') || '内容'} 有误：${i!.message}`); }
  checkFiles(r.data.files);
  const bad = Object.keys(r.data.props).find((k) => !PROP.test(k) || RESERVED.has(k));
  if (bad !== undefined) throw new FileError(`参数名 ${bad.slice(0, 40)} 不能使用，应以字母开头，只含字母、数字和下划线`);
  return r.data;
}

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** 代码内容的指纹。参数和尺寸只是数据，改动它们不需要重新确认 */
export const fingerprint = (files: Files): string => hash(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
const trustPath = (workspace: string): string => join(workspace, 'trusted.txt');
/** 随 OpenCut 发布的范例和示例工程里的动效，与应用本身同样可信 */
let shipped: Promise<Set<string>> | undefined;
const ownFingerprints = (): Promise<Set<string>> => (shipped ??= (async () => {
  const found = new Set<string>();
  for (const root of [join(KIT_DIR, 'examples'), resolve(import.meta.dirname, '../../../../apps/web/src/content/graphic-demo/graphics')]) for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory()) found.add(fingerprint(Object.fromEntries((await readTree(join(root, e.name))).filter(([n]) => n !== 'graphic.json').map(([n, data]) => [n, data.toString('utf8')]))));
  }
  return found;
})());
export async function isTrusted(files: Files, workspace = workspaceDir()): Promise<boolean> {
  const id = fingerprint(files);
  return (await readFile(trustPath(workspace), 'utf8').catch(() => '')).split('\n').includes(id) || (await ownFingerprints()).has(id);
}
export async function trust(files: Files, workspace = workspaceDir()): Promise<void> {
  if (await isTrusted(files, workspace)) return;
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  await appendFile(trustPath(workspace), `${fingerprint(files)}\n`, { mode: 0o600 });
}

// ---------- 工作区里的动效项目 ----------

/** graphic.json：除源码以外的内容，尺寸等可省略，缺省与画布相同 */
export type GraphicSettings = Partial<Omit<Graphic, 'files' | 'engine' | 'engineVersion'>> & { name?: string };
export interface Project { name: string; dir: string; files: Files; settings: GraphicSettings; /** 来自草稿、用户还没有确认过的代码 */ foreign: boolean; ignored: string[] }
const SOURCE = /\.(tsx|ts|css|json|svg)$/, FOREIGN = '.untrusted', NAME = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,59}$/u;
/** Agent 评测时每位选手各用一个文件夹（OPENCUT_GRAPHIC_PROJECTS），不会互相覆盖，也看不到对方和用户以前写的 */
export const projectsDir = (workspace = workspaceDir()): string => join(workspace, process.env.OPENCUT_GRAPHIC_PROJECTS || 'projects');
export const contestProjects = (draftId: string): string => `contest/${draftId}`;
const within = (root: string, path: string): boolean => { const r = relative(root, path); return r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r); };

/** 项目名或它的路径 → 项目目录。必须正好是 projects 下的一个文件夹 */
export function projectDir(project: string, workspace = workspaceDir()): string {
  const root = projectsDir(workspace), dir = resolve(root, project), name = relative(root, dir);
  if (!NAME.test(name)) throw new FileError(`项目应是 ${root} 里的一个文件夹，名称用文字、数字、空格、- 或 _：${project}`);
  return dir;
}
export const projectName = (title: string): string => title.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 40).trim() || 'graphic';

export async function readProject(project: string, workspace = workspaceDir()): Promise<Project> {
  const dir = projectDir(project, workspace), files: Files = {}, ignored: string[] = [];
  if (!(await lstat(dir).catch(() => null))?.isDirectory()) throw new FileError(`没有这个动效项目：${dir}`);
  let settings: GraphicSettings = {}, total = 0;
  const walk = async (folder: string, prefix: string): Promise<void> => {
    for (const e of await readdir(folder, { withFileTypes: true })) {
      const name = prefix + e.name, path = join(folder, e.name);
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      // 符号链接可能把别处的文件带进草稿
      if (e.isSymbolicLink()) throw new FileError(`${name} 是符号链接，请换成文件本身`);
      if (e.isDirectory()) { await walk(path, `${name}/`); continue; }
      if (name === 'graphic.json') { settings = parseSettings(await readFile(path, 'utf8')); continue; }
      if (!SOURCE.test(name)) { ignored.push(name); continue; }
      const { size } = await lstat(path);
      if ((total += size) > GRAPHIC_LIMITS.total * 4) throw new FileError(`源码过大，合计最多 ${GRAPHIC_LIMITS.total / 1000}K 字符`);
      files[name] = await readFile(path, 'utf8');
    }
  };
  await walk(dir, '');
  checkFiles(files);
  return { name: relative(projectsDir(workspace), dir), dir, files, settings, foreign: existsSync(join(dir, FOREIGN)), ignored };
}
function parseSettings(text: string): GraphicSettings {
  let value: unknown;
  try { value = JSON.parse(text); } catch (e) { throw new FileError(`graphic.json 不是有效的 JSON：${(e as Error).message}`); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FileError('graphic.json 应为一个对象');
  return value as GraphicSettings;
}

/** 写入源码与设置，没有提到的已有文件保留。projects 是符号链接时也不会写到外面 */
export async function writeProject(project: string, files: Files, settings: GraphicSettings, options: { foreign?: boolean; workspace?: string; replace?: boolean } = {}): Promise<string> {
  const { workspace = workspaceDir() } = options, dir = projectDir(project, workspace), root = projectsDir(workspace);
  await mkdir(root, { recursive: true, mode: 0o700 });
  if ((await lstat(dir).catch(() => null))?.isSymbolicLink()) throw new FileError(`${dir} 是符号链接，请换个名称`);
  if (options.replace) await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const home = await realpath(dir);
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    await mkdir(dirname(path), { recursive: true });
    if (!within(home, await realpath(dirname(path))) || (await lstat(path).catch(() => null))?.isSymbolicLink()) throw new FileError(`${name} 指向了项目以外的位置`);
    await writeFile(path, content);
  }
  await writeFile(join(dir, 'graphic.json'), `${JSON.stringify(settings, null, 2)}\n`);
  if (options.foreign) await writeFile(join(dir, FOREIGN), '这份代码来自草稿，用户还没有确认过。确认后会自动删除\n');
  return dir;
}
/** 用户同意运行这份来自别处的代码 */
export const approveProject = (project: Project): Promise<void> => rm(join(project.dir, FOREIGN), { force: true });
export async function listProjects(workspace = workspaceDir()): Promise<string[]> { return (await readdir(projectsDir(workspace), { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name).sort(); }

// ---------- 辅助代码 ----------

async function readTree(dir: string, prefix = ''): Promise<[string, Buffer][]> {
  const out: [string, Buffer][] = [];
  for (const e of (await readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) out.push(...await readTree(join(dir, e.name), `${prefix}${e.name}/`)); else out.push([prefix + e.name, await readFile(join(dir, e.name))]);
  }
  return out;
}
export const kitVersion = async (): Promise<string> => { const h = createHash('sha256'); for (const [name, data] of await readTree(join(KIT_DIR, 'kit'))) h.update(name).update('\0').update(data).update('\0'); return h.digest('hex').slice(0, 16); };
/** 把辅助代码写进 dir；打包时用 */
export async function copyKit(dir: string): Promise<void> {
  for (const [name, data] of await readTree(join(KIT_DIR, 'kit'))) { await mkdir(dirname(join(dir, name)), { recursive: true }); await writeFile(join(dir, name), data); }
}
const TSCONFIG = { compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', jsx: 'react-jsx', strict: true, skipLibCheck: true, noEmit: true, resolveJsonModule: true, lib: ['ES2022', 'DOM', 'DOM.Iterable'], paths: { '@opencut/kit': ['./kit/index.ts'] } }, include: ['projects', 'kit'] };
/** 准备工作区：建好目录，把 kit 副本更新到当前版本。没装 Remotion 时也能用，便于先写代码 */
export async function prepareWorkspace(workspace = workspaceDir()): Promise<void> {
  await mkdir(projectsDir(workspace), { recursive: true, mode: 0o700 });
  const target = join(workspace, 'kit'), version = await kitVersion();
  if (await readFile(join(target, '.version'), 'utf8').catch(() => '') !== version) {
    const next = join(workspace, `.kit-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(next); await copyKit(next); await writeFile(join(next, '.version'), version);
      await rm(target, { recursive: true, force: true }); await rename(next, target);
    } catch (e) { await rm(next, { recursive: true, force: true }); if (!existsSync(target)) throw e; }
  }
  if (!existsSync(join(workspace, 'tsconfig.json'))) await writeFile(join(workspace, 'tsconfig.json'), `${JSON.stringify(TSCONFIG, null, 2)}\n`);
}
