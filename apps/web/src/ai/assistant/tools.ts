import { catalog, getBatchTool, getToolDefinitions, runQuery, type CommandIssue, type DraftEditor } from '@opencut/core';
import { z } from 'zod';
import { captureFrames } from '@/app/capture.ts';
import { contactSheet } from '../features/footage.ts';
import { Notice, type FeatureResult } from '../features/common.ts';
import { getSmartTool, smartTools, type SmartTool } from '../features/index.ts';
import type { StepReport } from '../features/recipe.ts';
import { isAbort, runJob } from '../jobs.ts';
import type { Batch } from './batches.ts';
import type { ImagePart, ToolCall, ToolOutcome, ToolSpec } from './types.ts';

const jsonSchema = (s: z.ZodType): Record<string, unknown> => { const { $schema: _, ...rest } = z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>; return rest; };

const ViewFrames = z.object({ timesMs: z.array(z.number().int().min(0)).min(1).max(8).describe('时间线毫秒'), height: z.number().int().min(180).max(720).default(360) });
const ViewAsset = z.object({ assetId: z.string(), count: z.number().int().min(1).max(24).default(12), fromMs: z.number().int().min(0).optional(), toMs: z.number().int().min(0).optional() });
const Plan = z.object({ steps: z.array(z.object({ title: z.string().min(1).max(40), status: z.enum(['todo', 'doing', 'done', 'skipped']).default('todo') })).min(2).max(10) });
export type PlanStep = z.output<typeof Plan>['steps'][number];
const DescribeCommands = z.object({ names: z.array(z.string()).min(1).max(12) });

let specs: ToolSpec[] | null = null;
export function toolSpecs(): ToolSpec[] {
  specs ??= [
    ...getToolDefinitions().filter((t) => t.kind === 'query').map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    { name: 'describe_commands', description: '返回若干命令的完整参数 JSON Schema。', inputSchema: jsonSchema(DescribeCommands) },
    (({ name, description, inputSchema }) => ({ name, description, inputSchema }))(getBatchTool()),
    { name: 'view_frames', description: '渲染时间线若干时刻的画面并看图，内容包含你已做的修改。', inputSchema: jsonSchema(ViewFrames) },
    { name: 'view_asset', description: '把一段原始素材按时间铺成一张标有时刻的缩略图拼图，用来快速了解素材内容、挑选可用的部分。时刻为素材时间，可用于 sourceStartMs。', inputSchema: jsonSchema(ViewAsset) },
    { name: 'update_plan', description: '向用户展示分步计划及进度。需要三步以上的任务，动手前先列出步骤；每完成一步就更新一次状态，每次都给出全部步骤。简单修改不要用。', inputSchema: jsonSchema(Plan) },
    ...smartToolSpecs(),
  ];
  return specs;
}
export function toolTitle(name: string): string {
  if (name === 'view_frames') return '查看画面';
  if (name === 'view_asset') return '浏览素材';
  if (name === 'update_plan') return '更新计划';
  if (name === 'describe_commands') return '查阅命令说明';
  if (name === 'apply_edits') return '编辑时间线';
  return getSmartTool(name)?.title ?? getToolDefinitions().find((t) => t.name === name)?.title ?? name;
}

export interface ToolContext {
  /** 工具读写的草稿：网页助手用工作副本，修改先进方案；本地智能体直接用打开着的草稿 */
  scratch: Pick<DraftEditor, 'draft' | 'run'>;
  sequenceId: string;
  signal: AbortSignal;
  /** 每成功一批就登记，供生成方案与实时预览 */
  onBatch(batch: Batch, label: string | undefined): void;
  onPlan?(steps: PlanStep[]): void;
  onStep?(step: StepReport): void;
  /** 智能工具只给建议，不改草稿 */
  suggest?: boolean;
}
export interface ToolRun { outcome: ToolOutcome; /** 界面上显示的一句话 */ note: string }

export const smartToolSpecs = (): ToolSpec[] => smartTools.map((t) => ({ name: t.name, description: t.description, inputSchema: jsonSchema(t.params) }));
export const base64 = async (b: Blob): Promise<string> => { const bytes = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const LIMIT = 24_000;
const text = (v: unknown): string => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > LIMIT ? `${s.slice(0, LIMIT)}\n…（内容过长已截断，请缩小查询范围）` : s; };

/** 在工作副本上执行一个智能工具；助手调用和一键流程共用 */
export async function applySmartTool(smart: SmartTool, params: unknown, ctx: ToolContext): Promise<{ result: FeatureResult; error?: CommandIssue }> {
  const result = (await runJob(smart.title, async (job) => {
    // 处理期间草稿有改动就按最新内容重算：识别等耗时结果有缓存，重算很快
    for (let attempt = 0; ; attempt++) {
      const { draft } = ctx.scratch, r = await smart.run({ draft, sequenceId: ctx.sequenceId, job, onStep: ctx.onStep, suggest: ctx.suggest }, params);
      if (ctx.scratch.draft === draft || attempt >= 2) return r;
    }
  }, { signal: ctx.signal, silent: true }))!;
  if (!result.calls.length || ctx.suggest) return { result };
  const r = ctx.scratch.run(result.calls, { origin: 'ai', label: result.label });
  if (!r.ok) return { result, error: r.error };
  ctx.onBatch({ calls: result.calls, results: r.results }, result.label);
  return { result };
}

/** 建议的内容：依据，加上照做时要执行的命令。识别结果等不影响剪辑的命令不列出；太长时只留依据 */
function suggestion({ calls, data }: FeatureResult): unknown {
  const commands = calls.filter((c) => c.name !== 'set_asset_analysis'), long = JSON.stringify(commands).length > LIMIT / 3;
  return { ok: true, suggestion: true, note: '草稿没有改动。以下是按规则得出的建议，请自己判断取舍', ...(long ? { commandCount: commands.length } : { commands }), ...(data !== undefined ? { data } : {}) };
}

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
    if (call.name === 'view_asset') {
      const p = parse(ViewAsset), sheet = (await runJob('浏览素材', (job) => contactSheet(ctx.scratch.draft, p.assetId, job, p), { signal: ctx.signal, silent: true }))!;
      return done(`${p.assetId} 的画面，从左到右、从上到下为素材时刻（毫秒）：${sheet.timesMs.join('、')}`, `${sheet.timesMs.length} 处画面`, [{ mediaType: 'image/jpeg', base64: await base64(sheet.blob) }]);
    }
    if (call.name === 'update_plan') {
      const { steps } = parse(Plan);
      ctx.onPlan?.(steps);
      return done({ ok: true }, `${steps.filter((x) => x.status === 'done').length}/${steps.length}`);
    }
    if (call.name === 'describe_commands') {
      const p = parse(DescribeCommands), found = getToolDefinitions().filter((t) => t.kind === 'command' && p.names.includes(t.name));
      return found.length ? done(found.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))) : fail({ code: 'UNKNOWN_COMMAND', message: `没有命令 ${p.names.join('、')}` });
    }
    const smart = getSmartTool(call.name);
    if (smart) {
      const { result, error } = await applySmartTool(smart, parse(smart.params), ctx);
      if (error) return fail(error);
      if (ctx.suggest) return done(suggestion(result), '只看建议');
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
