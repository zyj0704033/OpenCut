import { catalog, getBatchTool, getToolDefinitions, runQuery, type CommandIssue, type DraftEditor } from '@opencut/core';
import { z } from 'zod';
import { captureFrames } from '@/app/capture.ts';
import { Notice } from '../features/common.ts';
import { getSmartTool, smartTools } from '../features/index.ts';
import { isAbort, runJob } from '../jobs.ts';
import type { Batch } from './batches.ts';
import type { ImagePart, ToolCall, ToolOutcome, ToolSpec } from './types.ts';

const jsonSchema = (s: z.ZodType): Record<string, unknown> => { const { $schema: _, ...rest } = z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>; return rest; };

const ViewFrames = z.object({ timesMs: z.array(z.number().int().min(0)).min(1).max(8).describe('时间线毫秒'), height: z.number().int().min(180).max(720).default(360) });
const DescribeCommands = z.object({ names: z.array(z.string()).min(1).max(12) });

let specs: ToolSpec[] | null = null;
export function toolSpecs(): ToolSpec[] {
  specs ??= [
    ...getToolDefinitions().filter((t) => t.kind === 'query').map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    { name: 'describe_commands', description: '返回若干命令的完整参数 JSON Schema。', inputSchema: jsonSchema(DescribeCommands) },
    (({ name, description, inputSchema }) => ({ name, description, inputSchema }))(getBatchTool()),
    { name: 'view_frames', description: '渲染时间线若干时刻的画面并看图，内容包含你已做的修改。', inputSchema: jsonSchema(ViewFrames) },
    ...smartTools.map((t) => ({ name: t.name, description: t.description, inputSchema: jsonSchema(t.params) })),
  ];
  return specs;
}
export function toolTitle(name: string): string {
  if (name === 'view_frames') return '查看画面';
  if (name === 'describe_commands') return '查阅命令说明';
  if (name === 'apply_edits') return '编辑时间线';
  return getSmartTool(name)?.title ?? getToolDefinitions().find((t) => t.name === name)?.title ?? name;
}

export interface ToolContext {
  /** 助手的工作副本：修改先作用于它，不影响用户的草稿 */
  scratch: DraftEditor;
  sequenceId: string;
  signal: AbortSignal;
  /** 每成功一批就登记，供生成方案与实时预览 */
  onBatch(batch: Batch, label: string | undefined): void;
}
export interface ToolRun { outcome: ToolOutcome; /** 界面上显示的一句话 */ note: string }

const base64 = async (b: Blob): Promise<string> => { const bytes = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const LIMIT = 24_000;
const text = (v: unknown): string => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > LIMIT ? `${s.slice(0, LIMIT)}\n…（内容过长已截断，请缩小查询范围）` : s; };

/** 执行一次工具调用。任何失败都变成模型可读的错误结果，由它改正后重试 */
export async function runTool(call: ToolCall, ctx: ToolContext): Promise<ToolRun> {
  const done = (content: unknown, note = '', images?: ImagePart[]): ToolRun => ({ note, outcome: { id: call.id, name: call.name, content: text(content), isError: false, ...(images ? { images } : {}) } });
  const fail = (error: Partial<CommandIssue> & { message: string }): ToolRun => ({ note: error.message, outcome: { id: call.id, name: call.name, content: JSON.stringify({ ok: false, error }), isError: true } });
  let args: unknown;
  try { args = call.args.trim() ? JSON.parse(call.args) : {}; } catch (e) { return fail({ code: 'INVALID_PARAMS', message: '参数不是有效的 JSON', hint: `${e instanceof Error ? e.message : ''}。请重新给出完整的 JSON；内容很长时分几次提交` }); }
  const parse = <S extends z.ZodType>(schema: S): z.output<S> => {
    const r = schema.safeParse(args);
    if (r.success) return r.data;
    const issue = r.error.issues[0]!;
    throw Object.assign(new Notice(`参数 ${issue.path.map(String).join('.') || '(整体)'} 无效：${issue.message}`), { path: issue.path.map(String).join('.') });
  };
  try {
    if (call.name === 'apply_edits') {
      const p = args as { commands?: unknown; label?: unknown; dryRun?: unknown };
      let commands = p.commands;
      // 有的模型会把数组再序列化一遍
      if (typeof commands === 'string') try { commands = JSON.parse(commands); } catch { /* 下面统一报错 */ }
      if (!Array.isArray(commands) || !commands.length || commands.some((c) => !c || typeof c !== 'object' || typeof (c as { name?: unknown }).name !== 'string')) return fail({ code: 'INVALID_PARAMS', message: 'commands 应为非空数组，每项形如 {name, params}', path: 'commands' });
      const calls = (commands as { name: string; params?: unknown }[]).map((c) => ({ name: c.name, params: c.params ?? {} }));
      const label = typeof p.label === 'string' ? p.label : undefined;
      const r = ctx.scratch.run(calls, { dryRun: p.dryRun === true, origin: 'ai', ...(label ? { label } : {}) });
      if (!r.ok) return fail(r.error);
      const changes = r.changes.map((c) => c.text);
      if (p.dryRun !== true) ctx.onBatch({ calls, results: r.results }, label);
      return done({ ok: true, ...(p.dryRun === true ? { dryRun: true } : {}), results: r.results, changes: changes.slice(0, 60), ...(changes.length > 60 ? { moreChanges: changes.length - 60 } : {}) }, p.dryRun === true ? '试运行' : label ?? `${changes.length} 处修改`);
    }
    if (call.name === 'view_frames') {
      const p = parse(ViewFrames), blobs = await captureFrames(ctx.scratch.draft, p.timesMs, { sequenceId: ctx.sequenceId, height: p.height, quality: 0.8 });
      ctx.signal.throwIfAborted();
      return done(`画面时刻（毫秒）：${p.timesMs.join('、')}`, `${p.timesMs.length} 帧`, await Promise.all(blobs.map(async (b) => ({ mediaType: 'image/jpeg' as const, base64: await base64(b) }))));
    }
    if (call.name === 'describe_commands') {
      const p = parse(DescribeCommands), found = getToolDefinitions().filter((t) => t.kind === 'command' && p.names.includes(t.name));
      return found.length ? done(found.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))) : fail({ code: 'UNKNOWN_COMMAND', message: `没有命令 ${p.names.join('、')}` });
    }
    const smart = getSmartTool(call.name);
    if (smart) {
      const params = parse(smart.params);
      const result = (await runJob(smart.title, (job) => smart.run({ draft: ctx.scratch.draft, sequenceId: ctx.sequenceId, job }, params), { signal: ctx.signal, silent: true }))!;
      const r = ctx.scratch.run(result.calls, { origin: 'ai', label: result.label });
      if (!r.ok) return fail(r.error);
      if (result.calls.length) ctx.onBatch({ calls: result.calls, results: r.results }, result.label);
      return done({ ok: true, summary: result.summary, ...(result.data !== undefined ? { data: result.data } : {}) }, result.summary);
    }
    const q = runQuery(ctx.scratch.draft, call.name, args, catalog);
    if (!q.ok) return fail(q.error.code === 'UNKNOWN_COMMAND' ? { ...q.error.toJSON(), hint: `可用工具：${toolSpecs().map((t) => t.name).join(', ')}。剪辑命令要放进 apply_edits 的 commands 中` } : q.error.toJSON());
    return done(q.result);
  } catch (e) {
    if (isAbort(e) && ctx.signal.aborted) throw e;
    if (isAbort(e)) return fail({ message: '用户取消了这一步' });
    if (!(e instanceof Notice)) console.warn(call.name, e);
    return fail({ message: e instanceof Error ? e.message : String(e), ...(e instanceof Notice && 'path' in e ? { path: String(e.path) } : {}) });
  }
}
