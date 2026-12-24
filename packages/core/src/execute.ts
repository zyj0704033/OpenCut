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
    // 字段名以字母开头，因此「$3.99」这样的价格不会被当成引用
    const match = /^\$(\d+)\.([A-Za-z_][\w.]*)$/.exec(value);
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

/** 逐条推进的一批命令：执行一条、看结果、再决定下一条，最后统一收尾。与一次交给 executeCommands 的结果完全相同 */
export class CommandBatch {
  private readonly before: Draft;
  private readonly catalog: ResourceCatalog;
  private readonly quick: boolean;
  private readonly hadClips: Set<string>;
  private committed: Draft;
  private readonly done: RawCall[] = [];
  private readonly results: unknown[] = [];

  constructor(draft: Draft, catalog: ResourceCatalog, options: { quick?: boolean } = {}) {
    this.before = this.committed = draft; this.catalog = catalog; this.quick = options.quick ?? false;
    this.hadClips = new Set(usedTracks(draft));
  }
  /** 到目前为止的草稿 */
  get draft(): Draft { return this.committed; }
  get calls(): readonly RawCall[] { return this.done; }

  /** 执行一条命令并返回结果。失败时抛出 CommandError，这一条不生效，之前的保留 */
  run(call: RawCall): unknown {
    const { name, params } = call, start = this.committed, index = this.done.length;
    try {
      const result = this.step(name, params, index);
      // 只有一条命令时用不到；从第二条起，之前每一步出现过内容的轨道都要算上
      this.used.push(this.settled!);
      if (index > 0) for (const d of this.used.splice(0)) for (const id of usedTracks(d)) this.hadClips.add(id);
      this.done.push(call);
      this.results.push(result);
      return result;
    } catch (error) {
      this.committed = start;
      if (error instanceof z.ZodError) {
        // 参数各自合法、组合出的片段却不合法时，同样给出可纠正的错误
        const issue = error.issues[0] as Issue;
        throw new CommandError('INVALID_PARAMS', `${formatPath(issue.path) || '参数'} 无效：${issue.message}`, `commands[${index}]`, hintFor(issue));
      }
      if (!(error instanceof CommandError)) throw error;
      error.commandIndex = index;
      error.command = name;
      error.path = `commands[${index}]${error.path === 'name' && error.code === 'UNKNOWN_COMMAND' ? '.name' : error.path ? `.params.${error.path}` : ''}`;
      throw error;
    }
  }

  private step(name: string, params: unknown, index: number): unknown {
    const command = getCommand(name);
    if (!command) {
      const near = commandNames().map((n) => ({ n, d: distance(n, String(name)) })).sort((a, b) => a.d - b.d).slice(0, 3).map((x) => x.n);
      throw new CommandError('UNKNOWN_COMMAND', `没有名为 ${name} 的命令`, 'name', `是否想用：${near.join(', ')}`);
    }
    const parsed = command.params.safeParse(resolveRefs(params ?? {}, this.results, ''));
    if (!parsed.success) {
      const issue = parsed.error.issues[0] as Issue;
      throw new CommandError('INVALID_PARAMS', `参数 ${formatPath(issue.path) || '(整体)'} 无效：${issue.message}`, formatPath(issue.path), hintFor(issue));
    }
    // 每条命令用一份新代理：上一条命令新建的对象在这里同样可安全修改
    const working = immer.createDraft(this.committed) as Draft;
    const ctx = new CommandContext(working, this.catalog);
    const linkage = command.timing ? captureLinkage(this.committed) : null;
    const result = plain(command.execute(ctx, parsed.data as never)) ?? {}, steps = command.expand?.(ctx, parsed.data as never);
    relinkDetached(ctx);
    // 收尾后代理失效，联动只需要右段的 ID
    const cuts = new Map([...ctx.cuts].map(([id, list]) => [id, list.map((c) => ({ atMs: c.atMs, right: plain(c.right) }))]));
    this.committed = immer.finishDraft(working) as Draft;
    if (steps) {
      const inner = executeCommands(this.committed, steps, this.catalog, { quick: true });
      // 内部步骤的位置对调用方没有意义，只保留原因
      if (!inner.ok) throw new CommandError(inner.error.code, inner.error.message, '', inner.error.hint);
      this.committed = inner.draft;
    }
    this.settled = this.committed;
    if (linkage) this.committed = normalize(this.committed, ctx.linkageHandled ? null : linkage, cuts, produceWith(this.catalog));
    return result;
  }
  /** 最近一条命令执行后、整理轨道前的草稿 */
  private settled: Draft | null = null;
  private readonly used: Draft[] = [];

  finish(): ExecuteOutcome {
    const next = cleanup(this.committed, this.before, this.hadClips, produceWith(this.catalog)), problem = validateChanged(this.before, next, this.quick);
    if (problem) return { ok: false, error: { code: 'INVALID_RESULT', message: problem, path: 'commands', hint: '命令执行结果不合法，已放弃；请换一种操作方式' } };
    return { ok: true, draft: next, results: this.results };
  }
}
const produceWith = (catalog: ResourceCatalog) => (base: Draft, mutate: (ctx: CommandContext) => void): Draft => immer.produce(base, (d: Draft) => { mutate(new CommandContext(d, catalog)); }) as Draft;

/** 在草稿上原子地执行一批命令，返回新草稿；任一条失败则整批不生效。纯函数，不影响传入的草稿。 */
export function executeCommands(draft: Draft, calls: readonly RawCall[], catalog: ResourceCatalog, options: { quick?: boolean } = {}): ExecuteOutcome {
  const batch = new CommandBatch(draft, catalog, options);
  try { for (const c of calls) batch.run(c); } catch (error) {
    if (error instanceof CommandError) return { ok: false, error: error.toJSON() };
    throw error;
  }
  return batch.finish();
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
