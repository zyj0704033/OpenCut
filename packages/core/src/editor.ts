import { freeze } from 'immer';
import { catalog as defaultCatalog } from './catalog/builtin/index.ts';
import type { ResourceCatalog } from './catalog/catalog.ts';
import { getCommand, type CommandCall, type CommandInput, type CommandName, type CommandResult } from './commands/registry.ts';
import { diffDrafts, type DraftChange } from './diff.ts';
import type { CommandIssue } from './errors.ts';
import { executeCommands, type RawCall } from './execute.ts';
import type { Draft } from './schema/index.ts';

export type Origin = 'user' | 'ai';
export interface HistoryEntry {
  id: number;
  label: string;
  origin: Origin;
  atMs: number;
  commands: readonly RawCall[];
  /** 执行后的草稿快照（与前后版本共享未变部分） */
  after: Draft;
  before: Draft;
}
export interface RunOptions {
  origin?: Origin;
  /** 历史记录标题，缺省取命令名 */
  label?: string;
  /** 只计算结果，不提交 */
  dryRun?: boolean;
  /** 与 dryRun 合用：跳过逐片段的完整校验，供拖动时每帧预览；提交时仍会校验 */
  quick?: boolean;
  /** 连续两次提交的 mergeKey 相同且间隔小于 mergeWindowMs 时，合并为一次撤销（滑杆、方向键微调） */
  mergeKey?: string;
}
export type RunResult =
  | { ok: true; draft: Draft; results: unknown[]; changes: DraftChange[]; historyId: number | null }
  | { ok: false; error: CommandIssue };
export type SingleResult<N extends CommandName> =
  | { ok: true; result: CommandResult<N>; draft: Draft; changes: DraftChange[] }
  | { ok: false; error: CommandIssue };
export type EditorEvent = { type: 'commit' | 'undo' | 'redo' | 'load'; origin: Origin; entry: HistoryEntry | null };

export interface EditorOptions { catalog?: ResourceCatalog; historyLimit?: number; now?: () => number; mergeWindowMs?: number }

/** 草稿会话：命令执行、撤销重做、变更通知。界面、AI 和脚本都只通过它修改草稿。 */
export class DraftEditor {
  readonly catalog: ResourceCatalog;
  private current: Draft;
  private entries: HistoryEntry[] = [];
  /** entries 中已生效的条数 */
  private position = 0;
  private sequence = 1;
  private lastMerge: { key: string; atMs: number } | null = null;
  private readonly listeners = new Set<(draft: Draft, event: EditorEvent) => void>();
  private readonly options: Required<Omit<EditorOptions, 'catalog'>>;

  constructor(draft: Draft, options: EditorOptions = {}) {
    this.catalog = options.catalog ?? defaultCatalog;
    this.options = { historyLimit: options.historyLimit ?? 300, now: options.now ?? Date.now, mergeWindowMs: options.mergeWindowMs ?? 800 };
    this.current = freeze(draft, true);
  }

  get draft(): Draft { return this.current; }
  get canUndo(): boolean { return this.position > 0; }
  get canRedo(): boolean { return this.position < this.entries.length; }
  /** 历史记录，position 之后的为已撤销 */
  get history(): { entries: readonly HistoryEntry[]; position: number } { return { entries: this.entries, position: this.position }; }

  subscribe(listener: (draft: Draft, event: EditorEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  /** 换成另一份草稿并清空历史 */
  load(draft: Draft): void {
    this.current = freeze(draft, true);
    this.entries = []; this.position = 0; this.lastMerge = null;
    this.emit('load', 'user', null);
  }

  /** 原子执行一批命令，对应一次撤销。参数可引用同批更早命令的返回值："$0.clipId"。 */
  run(calls: readonly (CommandCall | RawCall)[], options: RunOptions = {}): RunResult {
    const before = this.current;
    const outcome = executeCommands(before, calls as readonly RawCall[], this.catalog, { quick: options.dryRun === true && options.quick === true });
    if (!outcome.ok) return outcome;
    const { draft, results } = outcome;
    if (options.dryRun || draft === before) {
      return { ok: true, draft, results, historyId: null, get changes() { return diffDrafts(before, draft); } };
    }
    const origin = options.origin ?? 'user', atMs = this.options.now();
    const last = this.entries[this.position - 1];
    this.entries.length = this.position;
    let entry: HistoryEntry;
    if (options.mergeKey !== undefined && last && last.origin === origin && this.lastMerge?.key === options.mergeKey && atMs - this.lastMerge.atMs <= this.options.mergeWindowMs) {
      entry = { ...last, after: draft, atMs, commands: [...last.commands, ...calls] };
      this.entries[this.position - 1] = entry;
    } else {
      const titles = [...new Set(calls.map((c) => getCommand(c.name)!.title))];
      const label = options.label ?? (titles.length > 2 ? `${titles[0]}等 ${calls.length} 步` : titles.join('、'));
      entry = { id: this.sequence++, label, origin, atMs, commands: calls, before, after: draft };
      this.entries.push(entry);
      if (this.entries.length > this.options.historyLimit) this.entries.shift();
      this.position = this.entries.length;
    }
    this.lastMerge = options.mergeKey === undefined ? null : { key: options.mergeKey, atMs };
    this.current = draft;
    this.emit('commit', origin, entry);
    return { ok: true, draft, results, historyId: entry.id, get changes() { return diffDrafts(before, draft); } };
  }

  /** 执行单条命令，返回值带类型 */
  dispatch<N extends CommandName>(name: N, params: CommandInput<N>, options: RunOptions = {}): SingleResult<N> {
    const r = this.run([{ name, params }], options);
    if (!r.ok) return r;
    return { ok: true, result: r.results[0] as CommandResult<N>, draft: r.draft, get changes() { return r.changes; } };
  }

  undo(): HistoryEntry | null {
    const entry = this.entries[this.position - 1];
    if (!entry) return null;
    this.position--;
    this.travel(entry.before, 'undo', entry);
    return entry;
  }
  redo(): HistoryEntry | null {
    const entry = this.entries[this.position];
    if (!entry) return null;
    this.position++;
    this.travel(entry.after, 'redo', entry);
    return entry;
  }
  /** 跳到历史中的某个位置（0 为最初） */
  goTo(position: number): void {
    const target = Math.max(0, Math.min(this.entries.length, position));
    if (target === this.position || !this.entries.length) return;
    const forward = target > this.position;
    this.position = target;
    const entry = target === 0 ? this.entries[0]! : this.entries[target - 1]!;
    this.travel(target === 0 ? entry.before : entry.after, forward ? 'redo' : 'undo', entry);
  }

  private travel(draft: Draft, type: 'undo' | 'redo', entry: HistoryEntry): void {
    // ID 计数只增不减，撤销掉的 ID 不会被新对象复用
    const nextId = Math.max(draft.nextId, this.current.nextId);
    this.current = nextId === draft.nextId ? draft : freeze({ ...draft, nextId });
    this.lastMerge = null;
    this.emit(type, entry.origin, entry);
  }
  private emit(type: EditorEvent['type'], origin: Origin, entry: HistoryEntry | null): void {
    for (const listener of [...this.listeners]) listener(this.current, { type, origin, entry });
  }
}
