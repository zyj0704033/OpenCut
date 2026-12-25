import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { GraphicSchema, type Graphic } from '@opencut/core';
import { FileError } from '../container.ts';
import type { LiveClient } from '../live/client.ts';
import type { LiveReply } from '../live/protocol.ts';
import { KIT_DIR, approveProject, checkFiles, findChrome, graphicStatus, isTrusted, listProjects, prepareWorkspace, projectDir, projectName, readProject, trust, workspaceDir, writeProject, type GraphicSettings } from './workspace.ts';

const object = (properties: Record<string, object>, required: string[] = []): Tool['inputSchema'] => ({ type: 'object', properties, required });
const read = { readOnlyHint: true, openWorldHint: false }, write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const ms = (description: string) => ({ type: 'integer', minimum: 0, description });
const text = { type: 'string' }, amount = { type: 'number' };
const PARAM = object({
  key: { ...text, description: 'props 里的同名属性' }, label: { ...text, description: '给用户看的名称' }, type: { enum: ['text', 'number', 'boolean', 'color', 'select', 'time', 'table'], description: 'color 的值为 #RRGGBB，time 为相对动效开头的毫秒，table 为行的数组' },
  min: amount, max: amount, step: amount, unit: text, options: { type: 'array', items: object({ value: text, label: text }, ['value', 'label']), description: 'select 的选项' },
  columns: { type: 'array', items: object({ key: text, label: text, type: { enum: ['text', 'number', 'color'] } }, ['key', 'label', 'type']), description: 'table 的列' },
}, ['key', 'label', 'type']);

/** 用 Remotion 写代码做动效 */
export const GRAPHIC_TOOLS: Tool[] = [
  { name: 'graphic_status', description: '能不能渲染动效：Remotion 装好没有、工作区在哪、已有哪些动效项目。没装好时给出安装命令，安装前先征得用户同意。', inputSchema: object({}), annotations: read },
  { name: 'graphic_guide', description: '做动效的准则、@opencut/kit 用法和范例源码。不给 topic 时返回总则与可查的主题。', inputSchema: object({ topic: { type: 'string', description: '主题或范例名' } }), annotations: read },
  { name: 'graphic_context', description: '某段时间里做动效需要的现场：画布、逐词时间、节拍、人脸和跟踪目标的位置、字幕与文字占的地方、取自画面的配色，以及带标尺的截图。时间都已换算成相对这段开头的毫秒。', inputSchema: object({ fromMs: ms('缺省为播放头'), toMs: ms('缺省为之后 5 秒，最长 60 秒'), clipId: { type: 'string', description: '给出时用这个片段的起止时间，修改已有动效时用' }, frames: { type: 'integer', minimum: 1, maximum: 4, default: 3, description: '截图张数' } }), annotations: read },
  {
    name: 'render_graphic',
    description: `把一段 Remotion 动效渲染成透明画面并放上时间线，返回片段编号和放好后的画面。对应一步撤销。
源码在工作区的 projects/<project>/ 里：index.tsx 默认导出 React 组件，props 就是下面的 props；尺寸、帧率、时长用 useVideoConfig 读取；背景留空即透明。能写文件就先写好 index.tsx 和 graphic.json（durationMs、props、params 等）再调用；也可以用 files 直接传源码，只传改动的文件即可。
先用 preview 渲染几帧静图看效果，满意后再正式渲染：静图几秒钟就好，会叠在成片画面上。`,
    inputSchema: object({
      project: { type: 'string', description: '项目文件夹名，如 price-chart' },
      files: { type: 'object', additionalProperties: { type: 'string' }, description: '相对路径 → 源码，写入项目；没提到的已有文件保留' },
      atMs: ms('放在时间线的哪一刻。预览时也给出，才会合成到对应的画面上'),
      clipId: { type: 'string', description: '替换这个动效片段，保留它的位置、大小和动画。与 atMs 二选一' },
      preview: { type: 'array', items: ms('相对动效开头的毫秒'), minItems: 1, maxItems: 8, description: '只渲染这些时刻的静图，不改时间线' },
      name: { type: 'string', description: '给用户看的名称，如「价格对比图」' },
      durationMs: { type: 'integer', minimum: 1, maximum: 600_000 },
      props: { type: 'object', additionalProperties: true, description: '传给组件的值，与 graphic.json 里的合并' },
      params: { type: 'array', items: PARAM, description: '用户能在面板里改的参数，每个都要在 props 里有值。文字、数据、颜色和关键时刻都值得开放；time 落在口播上时会自动记住对应的那句话' },
      width: { type: 'integer', description: '缺省与画布相同，坐标最好算' }, height: { type: 'integer' }, fps: { type: 'number' },
      trackId: { type: 'string', description: '缺省自动放在画面之上、文字之下' },
      trust: { type: 'boolean', description: '仅当提示代码来自别处、并且用户已经同意运行时，才设为 true' },
    }, ['project']),
    annotations: write,
  },
  { name: 'open_graphic', description: '取回时间线上某段动效的源码和参数，写进工作区继续改。改完用 render_graphic 带上 clipId 替换。', inputSchema: object({ clipId: { type: 'string' }, project: { type: 'string', description: '写到哪个项目文件夹，缺省按名称自动取' } }, ['clipId']), annotations: write },
];
export const isGraphicTool = (name: string): boolean => GRAPHIC_TOOLS.some((t) => t.name === name);
/** 只读本机、不需要打开草稿的 */
export const OFFLINE_GRAPHIC_TOOLS: readonly string[] = ['graphic_status', 'graphic_guide'];

const LICENSE = 'Remotion 有自己的授权条款：个人和小团队通常免费，较大的公司需要购买，由用户自行确认是否适用 https://www.remotion.dev/docs/license';
const ASK = '先告诉用户做动效需要安装 Remotion（约 230MB，装在工作区里，不影响别的项目）并说明授权条款，他同意后再运行安装命令。他不想装时，用文字、贴纸、关键帧、转场等现有能力把画面做好，不必再提';
const ok = (value: unknown): LiveReply => ({ content: typeof value === 'string' ? value : JSON.stringify(value), isError: false });
const fail = (message: string, hint?: string): LiveReply => ({ content: JSON.stringify({ ok: false, error: { message, ...(hint ? { hint } : {}) } }), isError: true });

/** 执行一个动效操作。inline：调用方可能读不了文件，把源码也放进返回内容 */
export async function callGraphic(live: LiveClient, name: string, args: Record<string, unknown>, options: { inline: boolean }): Promise<LiveReply> {
  const workspace = workspaceDir();
  switch (name) {
    case 'graphic_status': {
      const s = graphicStatus(workspace);
      await prepareWorkspace(workspace).catch(() => undefined);
      return ok({
        ready: s.ready, workspace, projects: await listProjects(workspace), version: s.version,
        ...(s.ready ? { browser: findChrome() ?? '没有找到 Chrome，第一次渲染时 Remotion 会自动下载一个（约 100MB）' } : { install: s.install, next: s.version ? '安装不完整，或几个包的版本不一致，征得用户同意后重新运行安装命令' : ASK }),
        license: LICENSE,
      });
    }
    case 'graphic_guide': return ok(await guide(typeof args.topic === 'string' ? args.topic.trim() : ''));
    case 'render_graphic': return render(live, args, workspace);
    case 'open_graphic': return open(live, args, workspace, options.inline);
    default: return live.call(name, args);
  }
}

// ---------- 说明 ----------

async function guide(topic: string): Promise<string> {
  const dir = join(KIT_DIR, 'guide'), pages = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.md')).map((n) => n.slice(0, -3)).sort();
  const examples = (await readdir(join(KIT_DIR, 'examples'), { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name).sort(), wanted = topic.replace(/^examples\//, '');
  if (wanted && pages.includes(wanted)) return readFile(join(dir, `${wanted}.md`), 'utf8');
  if (examples.includes(wanted)) {
    const from = join(KIT_DIR, 'examples', wanted), names = (await readdir(from)).filter((n) => /\.(tsx?|css|json|svg)$/.test(n)).sort();
    return (await Promise.all(names.map(async (n) => `// ${n}\n${await readFile(join(from, n), 'utf8')}`))).join('\n');
  }
  // 没有单独写说明时，源码里的注释就是说明
  if (wanted === 'kit') return (await Promise.all((await readdir(join(KIT_DIR, 'kit'))).filter((n) => /\.tsx?$/.test(n) && n !== 'index.ts').sort().map(async (n) => `// ${n}\n${await readFile(join(KIT_DIR, 'kit', n), 'utf8')}`))).join('\n');
  const main = pages.includes('index') ? await readFile(join(dir, 'index.md'), 'utf8') : '', heading = async (p: string) => /^#+\s*(.+)$/m.exec(await readFile(join(dir, `${p}.md`), 'utf8'))?.[1] ?? '';
  const others = await Promise.all(pages.filter((p) => p !== 'index').map(async (p) => `- ${p}：${await heading(p)}`));
  const shown = await Promise.all(examples.map(async (e) => { const title = (JSON.parse(await readFile(join(KIT_DIR, 'examples', e, 'graphic.json'), 'utf8').catch(() => '{}')) as { title?: string }).title; return `- ${e}：${title ?? ''}（范例源码）`; }));
  return [wanted ? `没有「${topic}」这个主题。` : main, '可查的主题（graphic_guide 的 topic）', ...others, ...(pages.includes('kit') ? [] : ['- kit：@opencut/kit 的全部函数和组件']), ...shown].filter(Boolean).join('\n');
}

// ---------- 渲染 ----------

type Given = Partial<Pick<Graphic, 'props' | 'params' | 'width' | 'height' | 'fps' | 'durationMs'>>;
const Settings = GraphicSchema.pick({ props: true, params: true, width: true, height: true, fps: true, durationMs: true }).partial();
/** 画面逐帧渲染，按真实时间走的写法会让每帧结果不确定 */
const RISKY: [RegExp, string][] = [
  [/\bMath\.random\s*\(/, '每帧结果不同，画面会闪，改用 kit 的 rand 或 Remotion 的 random(种子)'],
  [/\b(?:setTimeout|setInterval|requestAnimationFrame)\s*\(|\bDate\.now\s*\(|\bperformance\.now\s*\(/, '渲染时不按真实时间走，改用 useCurrentFrame'],
  [/(?:^|[\s{,;'"])(?:transition|animation|animationName)\s*:(?!\s*['"]?none)|@keyframes/, 'CSS 动画和过渡不会逐帧推进，改用 useCurrentFrame 计算'],
];
export const reviewSource = (files: Record<string, string>): string[] => Object.entries(files).filter(([n]) => !n.endsWith('.json')).flatMap(([name, code]) => code.split('\n').flatMap((line, i) => (/^\s*(?:\/\/|\*|\/\*)/.test(line) ? [] : RISKY.flatMap(([re, why]) => (re.test(line) ? [`${name}:${i + 1} ${why}`] : []))))).slice(0, 8);

async function render(live: LiveClient, args: Record<string, unknown>, workspace: string): Promise<LiveReply> {
  if (typeof args.project !== 'string' || !args.project) return fail('缺少 project', '给项目起个文件夹名，如 price-chart');
  if (args.atMs !== undefined && args.clipId !== undefined) return fail('atMs 和 clipId 只能给一个', '新放一段用 atMs，替换已有的用 clipId');
  const status = graphicStatus(workspace);
  if (!status.ready) return fail('还没有安装 Remotion，不能渲染动效', `${ASK}。安装命令：${status.install}。${LICENSE}`);
  await prepareWorkspace(workspace);
  const { files, project: name } = args, given = parse({ props: args.props, params: args.params, width: args.width, height: args.height, fps: args.fps, durationMs: args.durationMs }, '参数');
  const dir = projectDir(name, workspace), exists = existsSync(dir);
  if (files !== undefined && (!files || typeof files !== 'object' || Array.isArray(files))) return fail('files 应为 相对路径 → 源码 的对象');
  if (!exists && files === undefined) return fail(`没有这个动效项目：${dir}`, `先写好 ${join(dir, 'index.tsx')}，或用 files 直接传源码`);
  if (files !== undefined) {
    const next = files as Record<string, string>, { 'graphic.json': config, ...sources } = next, before = exists && existsSync(join(dir, 'index.tsx')) ? await readProject(name, workspace) : null;
    checkFiles({ ...before?.files, ...sources });
    const settings = config === undefined ? before?.settings ?? {} : JSON.parse(config) as GraphicSettings;
    await writeProject(name, sources, merge(settings, given), { workspace });
  }
  const project = await readProject(name, workspace), settings = merge(project.settings, given);
  if (files === undefined && Object.keys(given).length) await writeProject(name, {}, settings, { workspace });
  if (project.foreign) {
    if (args.trust !== true) return fail('这份代码来自草稿，不是在这台电脑上写的，没有运行', `先读一遍 ${dir} 里的源码，告诉用户它做什么；用户同意后加 trust: true 重试`);
    await approveProject(project);
  }
  // 智能体在本机写的代码就是用户让它写的，不必再问
  await trust(project.files, workspace);
  const { title, name: old, ...rest } = settings as GraphicSettings & { title?: string }, preview = args.preview, warnings = [...reviewSource(project.files), ...(project.ignored.length ? [`${project.ignored.slice(0, 5).join('、')} 没有带上：动效里只能有文本源码，图片请转成 SVG 或单独放上时间线`] : [])];
  const reply = await live.call('render_graphic', {
    graphic: { files: project.files, ...parse(rest, 'graphic.json') }, explicit: [...Object.keys(given.props ?? {}), ...(given.durationMs === undefined ? [] : ['durationMs'])], name: (typeof args.name === 'string' && args.name.trim()) || title || old || project.name,
    ...(args.atMs !== undefined ? { atMs: args.atMs } : {}), ...(args.clipId !== undefined ? { clipId: args.clipId } : {}), ...(args.trackId !== undefined ? { trackId: args.trackId } : {}), ...(preview !== undefined ? { previewMs: preview } : {}),
  });
  return warnings.length ? { ...reply, content: `${reply.content}\n注意：${warnings.join('；')}` } : reply;
}
/** 只留认识的字段；说明错在哪一项 */
function parse(value: object, where: string): Given {
  const r = Settings.safeParse(Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)));
  if (!r.success) { const [i] = r.error.issues; throw new FileError(`${where} 的 ${i!.path.map(String).join('.')} 有误：${i!.message}`); }
  return Object.fromEntries(Object.entries(r.data).filter(([k]) => (value as Record<string, unknown>)[k] !== undefined)) as Given;
}
const merge = (old: GraphicSettings, given: Given): GraphicSettings => ({ ...old, ...given, ...(old.props || given.props ? { props: { ...old.props, ...given.props } } : {}) } as GraphicSettings);

const INLINE = 40_000;
async function open(live: LiveClient, args: Record<string, unknown>, workspace: string, inline: boolean): Promise<LiveReply> {
  const reply = await live.call('open_graphic', { clipId: args.clipId });
  if (reply.isError) return reply;
  if (!reply.content.includes('"graphic"')) return reply;
  const { graphic, name } = JSON.parse(reply.content) as { graphic: Graphic; name: string }, { files, props, width, height, fps, durationMs } = graphic, params = graphic.params.map(({ anchor: _, ...p }) => p);
  checkFiles(files);
  await prepareWorkspace(workspace);
  let project = typeof args.project === 'string' && args.project ? args.project : '';
  if (!project) {
    for (const p of await listProjects(workspace)) if (await same(p, files, workspace)) { project = p; break; }
    // 同名的可能是用户或别的草稿的另一份代码，不覆盖
    const base = projectName(name.replace(/\.webm$/, ''));
    for (let i = 1; !project; i++) { const name = i === 1 ? base : `${base}-${i}`; if (!existsSync(projectDir(name, workspace))) project = name; }
  } else if (existsSync(projectDir(project, workspace)) && !(await same(project, files, workspace))) return fail(`${projectDir(project, workspace)} 里已经有别的内容`, '换一个项目名，或不给 project');
  const foreign = !(await isTrusted(files, workspace));
  const dir = await writeProject(project, files, { title: name, width, height, fps, durationMs, props, params } as GraphicSettings, { foreign, workspace, replace: true }), size = Object.values(files).reduce((n, s) => n + s.length, 0);
  return ok({
    project, dir, files: Object.keys(files), clipId: args.clipId,
    ...(foreign ? { untrusted: '这份代码不是在这台电脑上写的。先读一遍，告诉用户它做什么，用户同意后渲染时加 trust: true' } : {}),
    next: `改好后调用 render_graphic，project: "${project}"，clipId: "${String(args.clipId)}"`,
    settings: { width, height, fps, durationMs, props, params }, ...(inline && size <= INLINE ? { source: files } : {}),
  });
}
async function same(project: string, files: Record<string, string>, workspace: string): Promise<boolean> {
  try { const p = await readProject(project, workspace); return !p.ignored.length && JSON.stringify(Object.entries(p.files).sort()) === JSON.stringify(Object.entries(files).sort()); } catch { return false; }
}
