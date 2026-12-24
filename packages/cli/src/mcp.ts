import { readdir } from 'node:fs/promises';
import { readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { CommandError, getBatchTool, getToolDefinitions, runQuery, catalog, createDraft } from '@opencut/core';
import { FileError, applyToFile, newDraft, parseCalls, readDraft, summary, undoFile } from './draft-file.ts';

const INSTRUCTIONS = `编辑 OpenCut 视频草稿：草稿 JSON，或界面导出的 .opencut 工程文件（直接改其中的草稿，素材不动）。先用 get_timeline 了解内容，再用 apply_edits 提交一组命令；一组命令要么全部成功要么全部不生效。
时间为整数毫秒；坐标以画布中心为 (0,0)、边缘为 ±0.5；轨道从下到上叠放。命令的参数用 describe_commands 查询，滤镜、转场等资源 ID 用 search_resources 查找。
出错时按返回的 path 与 hint 改正后重试。file 为草稿文件路径。`;

type Json = Record<string, unknown>;
const FILE = { type: 'string', description: '草稿文件路径，相对于服务的工作目录' };
/** 在已有工具参数前加上 file */
function withFile(schema: Json): Tool['inputSchema'] {
  const { properties = {}, required = [], ...rest } = schema as { properties?: Json; required?: string[] };
  return { ...rest, type: 'object', properties: { file: FILE, ...(properties as Record<string, object>) }, required: ['file', ...required] };
}
const object = (properties: Record<string, object>, required: string[] = []): Tool['inputSchema'] => ({ type: 'object', properties, required });

export function listTools(): Tool[] {
  const read = { readOnlyHint: true, openWorldHint: false }, write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
  const batch = getBatchTool();
  return [
    { name: 'list_drafts', description: '列出工作目录下的草稿文件。', inputSchema: object({}), annotations: read },
    { name: 'create_draft', description: '新建空草稿文件。', inputSchema: object({ file: FILE, name: { type: 'string' }, ratio: { type: 'string', description: '如 16:9、9:16、1:1；缺省跟随第一段素材' }, fps: { type: 'number' } }, ['file']), annotations: write },
    // search_resources 与草稿无关，不要求 file
    ...getToolDefinitions().filter((t) => t.kind === 'query').map((t): Tool => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.name === 'search_resources' ? ({ type: 'object', ...t.inputSchema } as Tool['inputSchema']) : withFile(t.inputSchema), annotations: read })),
    { name: 'describe_commands', description: '列出可用的编辑命令；给 names 时返回其完整参数 JSON Schema。', inputSchema: object({ names: { type: 'array', items: { type: 'string' } } }), annotations: read },
    { name: batch.name, title: batch.title, description: batch.description, inputSchema: withFile(batch.inputSchema), annotations: write },
    { name: 'undo', description: '撤销最近一次写入该草稿的修改，可连续撤销。', inputSchema: object({ file: FILE }, ['file']), annotations: write },
    { name: 'validate_draft', description: '检查草稿文件能否正常打开，返回问题或内容概况。', inputSchema: object({ file: FILE }, ['file']), annotations: read },
  ];
}

const outside = (path: string): boolean => path.startsWith('..') || isAbsolute(path);
/** 解开符号链接后的位置；文件还不存在时解开它所在的目录 */
function realPath(path: string): string {
  try { return realpathSync(path); } catch { /* 还不存在，或是断掉的链接 */ }
  try { return resolve(dirname(path), readlinkSync(path)); } catch { /* 不是链接 */ }
  const parent = dirname(path);
  return parent === path ? path : join(realPath(parent), basename(path));
}

export function createServer(root: string): Server {
  const base = resolve(root);
  /** 只允许访问工作目录内的草稿 */
  const locate = (file: unknown): string => {
    if (typeof file !== 'string' || !file) throw new FileError('缺少 file 参数');
    const path = resolve(base, file), inside = relative(base, path);
    // 目录里的符号链接可能指向外面，按真实位置判断
    if (outside(inside) || outside(relative(realPath(base), realPath(path)))) throw new FileError(`只能访问工作目录内的文件：${base}`);
    if (!/\.(json|opencut)$/.test(path)) throw new FileError('草稿文件应以 .json 或 .opencut 结尾');
    return path;
  };
  const server = new Server({ name: 'opencut', version: '0.1.0' }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: listTools() }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: args = {} } }): Promise<CallToolResult> => {
    const reply = (v: unknown, isError = false): CallToolResult => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 1) }], ...(isError ? { isError } : {}) });
    try {
      const { file, ...rest } = args;
      switch (name) {
        case 'list_drafts': return reply(await findDrafts(base));
        case 'create_draft': { const d = await newDraft(locate(file), rest as { name?: string; ratio?: string; fps?: number }); return reply(summary(d)); }
        case 'describe_commands': {
          const names = rest.names as string[] | undefined, commands = getToolDefinitions().filter((t) => t.kind === 'command');
          if (!names?.length) return reply(commands.map((t) => `${t.name}：${t.title}。${t.description}`).join('\n'));
          const found = commands.filter((t) => names.includes(t.name)), missing = names.filter((n) => !found.some((t) => t.name === n));
          return reply({ commands: found.map(({ name: n, description, inputSchema }) => ({ name: n, description, inputSchema })), ...(missing.length ? { missing } : {}) }, !found.length);
        }
        case 'apply_edits': {
          const { calls, label } = parseCalls({ commands: rest.commands, label: rest.label });
          const r = await applyToFile(locate(file), calls, { dryRun: rest.dryRun === true, ...(label ? { label } : {}) });
          return r.ok ? reply({ ok: true, dryRun: r.dryRun, results: r.results, changes: r.changes.map((c) => c.text) }) : reply(r, true);
        }
        case 'undo': { const label = await undoFile(locate(file)); return label === null ? reply('没有可以撤销的修改', true) : reply(`已撤销：${label}`); }
        case 'validate_draft': { const d = await readDraft(locate(file)); return reply(`草稿有效\n${summary(d, { includeAssets: false })}`); }
        default: {
          const draft = name === 'search_resources' ? createDraft({ id: 'none' }) : await readDraft(locate(file)), r = runQuery(draft, name, rest, catalog);
          return r.ok ? reply(r.result) : reply({ ok: false, error: r.error.toJSON() }, true);
        }
      }
    } catch (e) {
      if (e instanceof CommandError) return reply({ ok: false, error: e.toJSON() }, true);
      if (e instanceof FileError || e instanceof SyntaxError) return reply({ ok: false, error: { message: e.message } }, true);
      throw e;
    }
  });
  return server;
}

async function findDrafts(root: string): Promise<{ file: string; name: string; durationMs?: number; problem?: string }[]> {
  const out = [];
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !/\.(json|opencut)$/.test(e.name) || e.name.startsWith('.') || e.parentPath.includes('node_modules')) continue;
    const path = join(e.parentPath, e.name);
    try { const d = await readDraft(path); out.push({ file: relative(root, path), name: d.name }); } catch { /* 目录里的其他 JSON 不是草稿 */ }
    if (out.length >= 200) break;
  }
  return out;
}

export async function serveStdio(root: string): Promise<void> {
  const server = createServer(root);
  await server.connect(new StdioServerTransport());
}
