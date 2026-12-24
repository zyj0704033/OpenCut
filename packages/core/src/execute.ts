import { Immer } from 'immer';
import { z } from 'zod';
import type { ResourceCatalog } from './catalog/catalog.ts';
import { CommandContext } from './commands/context.ts';
import { captureLinkage, checkInvariants, cleanup, normalize, usedTracks } from './commands/normalize.ts';
import { plain, relinkDetached } from './commands/ops.ts';
import { commandNames, getCommand } from './commands/registry.ts';
import { CommandError, type CommandIssue } from './errors.ts';
import { ClipSchema, type Clip, type Draft } from './schema/index.ts';

/** 未经类型检查的调用（来自模型或脚本） */
export interface RawCall { name: string; params?: unknown }
export type ExecuteOutcome =
  | { ok: true; draft: Draft; results: unknown[] }
  | { ok: false; error: CommandIssue };

const immer = new Immer({ autoFreeze: true });

/** 去掉值为 undefined 的键，并把 "$0.clipId" 换成同批次第 0 条命令的返回值 */
function resolveRefs(value: unknown, results: readonly unknown[], path: string): unknown {
  if (typeof value === 'string') {
    const match = /^\$(\d+)\.([\w.]+)$/.exec(value);
    if (!match) return value;
    const index = Number(match[1]);
    if (index >= results.length) throw new CommandError('INVALID_PARAMS', `引用 ${value} 指向尚未执行的命令`, path, `只能引用本批次中更早的命令（0 到 ${results.length - 1}）`);
    const found = match[2]!.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), results[index]);
    if (found === undefined) throw new CommandError('INVALID_PARAMS', `引用 ${value} 没有对应的返回字段`, path, `该命令返回：${JSON.stringify(results[index] ?? null).slice(0, 300)}`);
    return found;
  }
  if (Array.isArray(value)) return value.map((v, i) => resolveRefs(v, results, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, resolveRefs(v, results, path ? `${path}.${k}` : k)]));
  }
  return value;
}

/** 编辑距离，用于给写错的命令名找近似 */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

const formatPath = (path: readonly PropertyKey[]) => path.reduce<string>((s, k) => (typeof k === 'number' ? `${s}[${k}]` : s ? `${s}.${String(k)}` : String(k)), '');

interface Issue { path: readonly PropertyKey[]; message: string; code?: string; expected?: unknown; values?: readonly unknown[]; keys?: readonly string[]; errors?: readonly (readonly Issue[])[]; minimum?: unknown; maximum?: unknown }
function hintFor(issue: Issue): string | undefined {
  if (issue.code === 'invalid_value' && issue.values) return `可选：${issue.values.slice(0, 40).map(String).join(', ')}`;
  if (issue.code === 'invalid_type') return `需要 ${String(issue.expected)} 类型`;
  if (issue.code === 'too_small') return `不能小于 ${String(issue.minimum)}`;
  if (issue.code === 'too_big') return `不能大于 ${String(issue.maximum)}`;
  return undefined;
}

/** 在草稿上原子地执行一批命令，返回新草稿；任一条失败则整批不生效。纯函数，不影响传入的草稿。 */
export function executeCommands(draft: Draft, calls: readonly RawCall[], catalog: ResourceCatalog, options: { quick?: boolean } = {}): ExecuteOutcome {
  const produce = (base: Draft, mutate: (ctx: CommandContext) => void): Draft =>
    immer.produce(base, (d: Draft) => { mutate(new CommandContext(d, catalog)); }) as Draft;
  let committed = draft;
  const hadClips = new Set(usedTracks(draft));
  const results: unknown[] = [];
  let index = 0;
  let current = '';
  try {
    for (; index < calls.length; index++) {
      const { name, params } = calls[index]!;
      current = name;
      const command = getCommand(name);
      if (!command) {
        const near = commandNames().map((n) => ({ n, d: distance(n, String(name)) })).sort((a, b) => a.d - b.d).slice(0, 3).map((x) => x.n);
        throw new CommandError('UNKNOWN_COMMAND', `没有名为 ${name} 的命令`, 'name', `是否想用：${near.join(', ')}`);
      }
      const parsed = command.params.safeParse(resolveRefs(params ?? {}, results, ''));
      if (!parsed.success) {
        const issue = parsed.error.issues[0] as Issue;
        throw new CommandError('INVALID_PARAMS', `参数 ${formatPath(issue.path) || '(整体)'} 无效：${issue.message}`, formatPath(issue.path), hintFor(issue));
      }
      // 每条命令用一份新代理：上一条命令新建的对象在这里同样可安全修改
      const working = immer.createDraft(committed) as Draft;
      const ctx = new CommandContext(working, catalog);
      const linkage = command.timing ? captureLinkage(committed) : null;
      const result = command.execute(ctx, parsed.data as never), steps = command.expand?.(ctx, parsed.data as never);
      results.push(plain(result) ?? {});
      relinkDetached(ctx);
      // 收尾后代理失效，联动只需要右段的 ID
      const cuts = new Map([...ctx.cuts].map(([id, list]) => [id, list.map((c) => ({ atMs: c.atMs, right: plain(c.right) }))]));
      committed = immer.finishDraft(working) as Draft;
      if (steps) {
        const inner = executeCommands(committed, steps, catalog, { quick: true });
        // 内部步骤的位置对调用方没有意义，只保留原因
        if (!inner.ok) throw new CommandError(inner.error.code, inner.error.message, '', inner.error.hint);
        committed = inner.draft;
      }
      if (calls.length > 1) for (const id of usedTracks(committed)) hadClips.add(id);
      if (linkage) committed = normalize(committed, ctx.linkageHandled ? null : linkage, cuts, produce);
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      // 参数各自合法、组合出的片段却不合法时，同样给出可纠正的错误
      const issue = error.issues[0] as Issue;
      return { ok: false, error: new CommandError('INVALID_PARAMS', `${formatPath(issue.path) || '参数'} 无效：${issue.message}`, `commands[${index}]`, hintFor(issue)).toJSON() };
    }
    if (!(error instanceof CommandError)) throw error;
    error.commandIndex = index;
    error.command = current;
    error.path = `commands[${index}]${error.path === 'name' && error.code === 'UNKNOWN_COMMAND' ? '.name' : error.path ? `.params.${error.path}` : ''}`;
    return { ok: false, error: error.toJSON() };
  }
  const next = cleanup(committed, draft, hadClips, produce);
  const problem = validateChanged(draft, next, options.quick);
  if (problem) return { ok: false, error: { code: 'INVALID_RESULT', message: problem, path: 'commands', hint: '命令执行结果不合法，已放弃；请换一种操作方式' } };
  return { ok: true, draft: next, results };
}

/** 只对变化过的片段做完整 schema 校验，保证草稿始终可保存、可重新打开 */
function validateChanged(before: Draft, after: Draft, quick = false): string | null {
  if (before === after) return null;
  if (before.tracks !== after.tracks || before.compounds !== after.compounds || before.assets !== after.assets || before.motions !== after.motions || before.canvas !== after.canvas) {
    const problem = checkInvariants(after);
    if (problem) return problem;
  }
  if (quick) return null;
  const clips = (d: Draft): Clip[] => [...d.tracks, ...Object.values(d.compounds).flatMap((c) => c.tracks)].flatMap((t) => t.clips);
  const known = new Set(clips(before));
  for (const clip of clips(after)) {
    if (known.has(clip)) continue;
    const parsed = ClipSchema.safeParse(clip);
    if (!parsed.success) return `片段 ${clip.id} 的 ${formatPath(parsed.error.issues[0]!.path)} 无效：${parsed.error.issues[0]!.message}`;
  }
  return null;
}
