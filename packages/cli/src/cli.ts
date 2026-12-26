import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { CommandError, RESOURCE_KINDS, catalog, diffDrafts, getToolDefinitions, type ResourceKind } from '@opencut/core';
import { FileError, applyToFile, newDraft, parseCalls, query, readDraft, summary, undoFile } from './draft-file.ts';
import { GRAPHIC_TOOLS, OFFLINE_GRAPHIC_TOOLS, callGraphic, isGraphicTool } from './graphic/agent.ts';
import type { EditMode } from './mcp.ts';
import { LiveError, callerName, createLiveClient, filesFor, liveStatus } from './live/client.ts';
import { FREE_TOOLS } from './live/protocol.ts';
import { LIVE_TOOLS } from './live/tools.ts';
import { createProxy } from './proxy.ts';
import { describeApi } from './script/api.ts';
import { scriptOnFile, scriptOnPage } from './script/edit.ts';

const HELP = `opencut：用与界面相同的命令编辑 OpenCut 草稿

直接操作网页里打开着的草稿（改动立刻显示，用户可撤销）。--draft 指定草稿编号，只操作这一份
  opencut live                                                    查看连接状态与全部操作
  opencut live state [--draft 编号]                                时间线、选中的片段、播放头；不给编号时为用户最近在看的
  opencut live apply <命令.json | -> --draft 编号 [--label 说明] [--dry-run]
                                                                  原子执行一组命令
  opencut live run <脚本.ts | -> --draft 编号 [--label 说明] [--dry-run] [--args JSON]
                                                                  用一段 TypeScript 修改，适合批量和需要计算的修改
  opencut api [函数名…]                                            脚本里可用的函数及参数
  opencut live undo --draft 编号                                   撤销自己最近一次修改
  opencut live <操作名> [参数 JSON] --draft 编号                     其他操作，如 view_frames、run_smart_tool、render_graphic

操作草稿文件：JSON，或界面导出的 .opencut 工程文件（素材原样保留）
  opencut new <草稿.json> [--name 名称] [--ratio 9:16] [--fps 30]   新建草稿
  opencut inspect <草稿.json> [--from 毫秒] [--to 毫秒] [--sequence ID] [--transcript]
                                                                  紧凑的文本时间线
  opencut query <草稿.json> <查询名> [参数 JSON]                    查询片段、素材、可调属性
  opencut search [关键词] [--kind 类别] [--limit 20]                搜索滤镜、转场、动画等资源
  opencut tools [命令名]                                          列出命令，或查看某条命令的参数 schema
  opencut apply <草稿.json> <命令.json | -> [--dry-run] [--label 说明] [--out 另存为.json]
                                                                  原子执行一组命令；- 从标准输入读取
  opencut run <草稿.json> <脚本.ts | -> [--label 说明] [--dry-run]    用脚本修改草稿文件
  opencut undo <草稿.json>                                        撤销最近一次 apply
  opencut diff <旧.json> <新.json>                                 列出两份草稿的差异
  opencut validate <草稿.json>                                    检查草稿能否打开
  opencut mcp [--root 目录]                                       启动 MCP 服务（标准输入输出）
      [--edit code|tools|both]                                    修改方式：写脚本（默认）、JSON 命令或两者都给
      [--draft 编号]                                               只操作网页里的这份草稿
  opencut proxy --target https://api.example.com [--port 8790]    为不允许浏览器直连的模型服务做本地转发

选项
  --json    输出 JSON，便于程序读取
  --port    开着多个 OpenCut 服务时，指定 live 连接哪一个

示例
  echo '[{"name":"add_text","params":{"content":"你好","atMs":0}}]' | opencut apply demo.json -
`;
export interface Io { out(text: string): void; err(text: string): void; stdin(): Promise<string> }
const defaultIo: Io = { out: (s) => void process.stdout.write(`${s}\n`), err: (s) => void process.stderr.write(`${s}\n`), stdin: () => text(process.stdin) };

const options = {
  json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, name: { type: 'string' }, ratio: { type: 'string' }, fps: { type: 'string' }, force: { type: 'boolean' },
  from: { type: 'string' }, to: { type: 'string' }, sequence: { type: 'string' }, transcript: { type: 'boolean' }, kind: { type: 'string' }, limit: { type: 'string' },
  'dry-run': { type: 'boolean' }, label: { type: 'string' }, out: { type: 'string' }, root: { type: 'string' }, target: { type: 'string' }, args: { type: 'string' }, edit: { type: 'string' }, draft: { type: 'string' }, port: { type: 'string' },
} satisfies ParseArgsConfig['options'];

/** 执行一条命令行，返回退出码：0 成功，1 命令或内容有误，2 用法错误 */
export async function main(argv: readonly string[], io: Io = defaultIo): Promise<number> {
  let parsed;
  try { parsed = parseArgs({ args: [...argv], options, allowPositionals: true }); } catch (e) { io.err((e as Error).message); return 2; }
  const { values: v, positionals: [command, ...rest] } = parsed;
  if (!command || v.help) { io.out(HELP); return command || v.help ? 0 : 2; }
  const need = (i: number, what: string): string => { const x = rest[i]; if (!x) throw new UsageError(`缺少${what}`); return x; };
  const number = (key: 'from' | 'to' | 'limit' | 'fps' | 'port'): number | undefined => { const x = v[key]; if (x === undefined) return undefined; const n = Number(x); if (!Number.isFinite(n) || n < 0) throw new UsageError(`--${key} 应为非负数字`); return n; };
  const show = (data: unknown, plain: string) => io.out(v.json ? JSON.stringify(data, null, 2) : plain);
  try {
    switch (command) {
      case 'new': {
        const path = need(0, '草稿路径'), fps = number('fps');
        const d = await newDraft(path, { ...(v.name ? { name: v.name } : {}), ...(v.ratio ? { ratio: v.ratio } : {}), ...(fps ? { fps } : {}), ...(v.force ? { force: true } : {}) });
        show({ ok: true, file: path, id: d.id }, `已新建 ${path}（${d.canvas.width}x${d.canvas.height}，${d.canvas.fps}fps）`);
        return 0;
      }
      case 'inspect': {
        const d = await readDraft(need(0, '草稿路径')), fromMs = number('from'), toMs = number('to');
        const s = summary(d, { ...(v.sequence ? { sequenceId: v.sequence } : {}), ...(fromMs !== undefined ? { fromMs } : {}), ...(toMs !== undefined ? { toMs } : {}), includeTranscript: v.transcript ?? false });
        show(v.json ? d : null, s);
        return 0;
      }
      case 'query': { const d = await readDraft(need(0, '草稿路径')), r = query(d, need(1, '查询名'), rest[2] ? JSON.parse(rest[2]) : {}); io.out(typeof r === 'string' ? r : JSON.stringify(r, null, 2)); return 0; }
      case 'search': {
        if (v.kind && !(RESOURCE_KINDS as readonly string[]).includes(v.kind)) throw new UsageError(`--kind 可选：${RESOURCE_KINDS.join(', ')}`);
        const found = catalog.search({ ...(rest.length ? { text: rest.join(' ') } : {}), ...(v.kind ? { kind: v.kind as ResourceKind } : {}), limit: number('limit') ?? 20 });
        show(found, found.map((r) => `${r.id}  ${r.name}（${r.category}）${r.description}`).join('\n') || '没有找到相关资源');
        return 0;
      }
      case 'tools': {
        const all = getToolDefinitions(), name = rest[0];
        if (!name) { show(all, all.map((t) => `${t.name.padEnd(24)}${t.title}  ${t.description}`).join('\n')); return 0; }
        const tool = all.find((t) => t.name === name);
        if (!tool) throw new CommandError('UNKNOWN_COMMAND', `没有名为 ${name} 的命令`, 'name', '用 opencut tools 查看全部');
        io.out(JSON.stringify(tool, null, 2));
        return 0;
      }
      case 'apply': {
        const path = need(0, '草稿路径'), source = need(1, '命令文件（或 - 表示标准输入）');
        const { calls, label } = parseCalls(source === '-' ? await io.stdin() : await readFile(source, 'utf8').catch(() => { throw new FileError(`文件不存在：${source}`); }));
        const title = v.label ?? label, r = await applyToFile(path, calls, { dryRun: v['dry-run'] ?? false, ...(title ? { label: title } : {}), ...(v.out ? { out: v.out } : {}) });
        if (!r.ok) { fail(r.error); return 1; }
        const { draft: _, ...data } = r;
        show(data, `${r.dryRun ? '试运行，文件未改动' : `已写入 ${v.out ?? path}`}，${r.changes.length} 处变化\n${r.changes.map((c) => `  ${{ added: '+', removed: '-', changed: '~' }[c.kind]} ${c.text}`).join('\n')}`.trimEnd());
        return 0;
      }
      case 'undo': { const label = await undoFile(need(0, '草稿路径')); if (label === null) throw new FileError('没有可以撤销的修改'); show({ ok: true, undone: label }, `已撤销：${label}`); return 0; }
      case 'diff': { const changes = diffDrafts(await readDraft(need(0, '旧草稿')), await readDraft(need(1, '新草稿'))); show(changes, changes.map((c) => c.text).join('\n') || '没有差异'); return 0; }
      case 'validate': { const d = await readDraft(need(0, '草稿路径')); show({ ok: true, id: d.id, schemaVersion: d.schemaVersion }, `有效：${d.name}（格式版本 ${d.schemaVersion}）`); return 0; }
      case 'live': return await live();
      case 'api': io.out(describeApi(rest)); return 0;
      case 'run': { const path = need(0, '草稿路径'), r = await scriptOnFile(path, await script(need(1, '脚本文件（或 - 表示标准输入）'))); (r.isError ? io.err : io.out)(r.content); return r.isError ? 1 : 0; }
      case 'mcp': { const { EDIT_MODES, serveStdio } = await import('./mcp.ts'), port = number('port'), mode = v.edit as EditMode | undefined; if (mode && !EDIT_MODES.includes(mode)) throw new UsageError(`--edit 可选：${EDIT_MODES.join(', ')}`); await serveStdio(v.root ?? process.cwd(), { ...(port ? { port } : {}), ...(mode ? { mode } : {}), ...(v.draft ? { draft: v.draft } : {}) }); await new Promise<void>((done) => process.stdin.once('close', done)); return 0; }
      case 'proxy': {
        if (!v.target) throw new UsageError('缺少 --target');
        const port = number('port') ?? 8790, server = createProxy(v.target);
        await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(port, '127.0.0.1', ok); });
        io.out(`本地转发已启动：http://127.0.0.1:${port} → ${v.target}\n在 AI 设置中把接口地址改为 http://127.0.0.1:${port}，按 Ctrl+C 结束`);
        await new Promise<void>((done) => { server.once('close', done); process.once('SIGINT', () => server.close()); });
        return 0;
      }
      default: throw new UsageError(`没有 ${command} 这个命令`);
    }
  } catch (e) {
    if (e instanceof UsageError) { io.err(`${e.message}。运行 opencut --help 查看用法`); return 2; }
    if (e instanceof CommandError) { fail(e.toJSON()); return 1; }
    if (e instanceof FileError || e instanceof LiveError || e instanceof SyntaxError || (e instanceof Error && 'code' in e)) { fail({ message: e instanceof SyntaxError ? `JSON 格式有误：${e.message}` : e.message }); return 1; }
    throw e;
  }
  async function script(source: string) {
    const code = source === '-' ? await io.stdin() : await readFile(source, 'utf8').catch(() => { throw new FileError(`文件不存在：${source}`); });
    return { code, dryRun: v['dry-run'] ?? false, ...(v.label ? { label: v.label } : {}), ...(v.args ? { args: JSON.parse(v.args) as unknown } : {}) };
  }
  async function live(): Promise<number> {
    const [action, input] = rest, port = number('port');
    if (!action) {
      const status = await liveStatus(port), queries = getToolDefinitions().filter((t) => t.kind === 'query' && t.name !== 'search_resources');
      if (!status) throw new LiveError('OpenCut 没有在运行。先运行 npm start（保持运行），再用 Chrome 打开它给出的地址');
      show(status, [
        status.pages.length ? `已连接 ${status.url}` : `服务在运行，但没有打开着的页面。请用 Chrome 打开 ${status.url}`,
        ...status.pages.map((p) => `  ${p.projectId ? `正在编辑「${p.name}」（${p.projectId}）` : '停在首页'}${p.enabled ? '' : '，用户暂停了本地 Agent 编辑'}`),
        '\n操作（参数为 JSON，时间为毫秒）', '  state、apply、undo 见 opencut --help',
        '  create_draft  新建草稿并在网页里打开。参数：name、ratio（如 9:16）、fps',
        ...[...LIVE_TOOLS, ...GRAPHIC_TOOLS].map((t) => `  ${t.name}  ${t.description}参数：${Object.keys(t.inputSchema.properties ?? {}).join('、') || '无'}`),
        ...queries.map((t) => `  ${t.name}  ${t.description}`),
        '\n剪辑命令与参数用 opencut tools [命令名] 查看，资源 ID 用 opencut search 查找',
      ].join('\n'));
      return 0;
    }
    const agent = callerName();
    let tool = action === 'state' ? 'get_editor_state' : action === 'apply' ? 'apply_edits' : action, args: Record<string, unknown> = {};
    // 每条命令都是新的进程，记不住先前操作的是哪份草稿，因此要求写明，免得用户切换后改错
    if (!v.draft && tool !== 'get_editor_state' && !FREE_TOOLS.includes(tool) && !OFFLINE_GRAPHIC_TOOLS.includes(tool)) {
      const open = (await liveStatus(port))?.pages.filter((p) => p.projectId).map((p) => `「${p.name}」（${p.projectId}）`) ?? [];
      throw new LiveError(`请用 --draft 写明要操作的草稿编号${open.length ? `。现在打开着：${open.join('、')}` : ''}。用户没有给出编号时，先用 opencut live state 查看他正在看的草稿`);
    }
    const client = createLiveClient({ agent: () => agent, session: `cli:${agent}:${v.draft ?? ''}`, port, draft: FREE_TOOLS.includes(tool) ? undefined : v.draft });
    if (action === 'run') { const r = await scriptOnPage(client, await script(need(1, '脚本文件（或 - 表示标准输入）'))); (r.isError ? io.err : io.out)(r.content); return r.isError ? 1 : 0; }
    if (action === 'apply') {
      const source = need(1, '命令文件（或 - 表示标准输入）');
      const { calls, label } = parseCalls(source === '-' ? await io.stdin() : await readFile(source, 'utf8').catch(() => { throw new FileError(`文件不存在：${source}`); })), title = v.label ?? label;
      args = { commands: calls, ...(title ? { label: title } : {}), ...(v['dry-run'] ? { dryRun: true } : {}) };
    } else if (input) args = JSON.parse(input === '-' ? await io.stdin() : input) as Record<string, unknown>;
    const r = isGraphicTool(tool) ? await callGraphic(client, tool, args, { inline: false }) : await client.call(tool, args, filesFor(tool, args, process.cwd()));
    // 图片存成文件，智能体用自己的看图工具打开
    const dir = r.images?.length ? await mkdtemp(join(tmpdir(), 'opencut-')) : '';
    const images = await Promise.all((r.images ?? []).map(async (x, i) => { const path = join(dir, `${i + 1}.${x.mediaType === 'image/png' ? 'png' : 'jpg'}`); await writeFile(path, Buffer.from(x.base64, 'base64')); return path; }));
    (r.isError ? io.err : io.out)([r.content, ...images.map((p) => `图片：${p}`)].join('\n'));
    return r.isError ? 1 : 0;
  }
  function fail(error: { message: string; path?: string; hint?: string | undefined; code?: string }): void {
    if (v.json) io.out(JSON.stringify({ ok: false, error }, null, 2));
    else io.err([`错误：${error.message}`, error.path && `位置：${error.path}`, error.hint && `建议：${error.hint}`].filter(Boolean).join('\n'));
  }
}
class UsageError extends Error {}
