import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, readFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  CommandError, DraftEditor, DraftLoadError, catalog, createDraft, parseDraft, runQuery, serializeDraft, summarizeDraft,
  type Canvas, type CommandIssue, type Draft, type DraftChange, type RawCall, type SummaryOptions,
} from '@opencut/core';
import { FileError, isPackage, readDraftText, writeDraftText } from './container.ts';

export { FileError };
const UNDO_LIMIT = 20;
const undoPath = (path: string) => join(dirname(path), `.${basename(path)}.undo`);

export async function readDraft(path: string): Promise<Draft> {
  let text: string;
  try { text = await readDraftText(path); } catch (e) { if (e instanceof FileError) throw e; throw new FileError((e as NodeJS.ErrnoException).code === 'ENOENT' ? `文件不存在：${path}` : `无法读取 ${path}：${(e as Error).message}`); }
  try { return parseDraft(text); } catch (e) { if (e instanceof DraftLoadError) throw new FileError(`${path}：${e.message}`); throw e; }
}
export async function newDraft(path: string, options: { name?: string; ratio?: string; fps?: number; force?: boolean } = {}): Promise<Draft> {
  if (isPackage(path)) throw new FileError('新草稿请用 .json 文件；.opencut 工程文件由界面导出');
  if (existsSync(path) && !options.force) throw new FileError(`文件已存在：${path}`);
  const draft = createDraft({
    id: `draft_${Date.now().toString(36)}${randomBytes(3).toString('hex')}`, name: options.name ?? basename(path).replace(/\.json$/, ''), createdAtMs: Date.now(),
    ...(options.ratio ? { ratio: options.ratio as Canvas['ratio'] } : {}), ...(options.fps ? { fps: options.fps } : {}),
  });
  await writeDraftText(path, serializeDraft(draft, true));
  return draft;
}

export type ApplyResult = { ok: true; dryRun: boolean; results: unknown[]; changes: DraftChange[]; draft: Draft } | { ok: false; error: CommandIssue };
/** 读取草稿、原子执行命令、写回。执行的正是界面使用的那套命令；失败时文件不变 */
export async function applyToFile(path: string, calls: readonly RawCall[], options: { dryRun?: boolean; label?: string; out?: string } = {}): Promise<ApplyResult> {
  const before = await stat(path).catch(() => null), draft = await readDraft(path), editor = new DraftEditor(draft);
  const r = editor.run(calls, { origin: 'ai', dryRun: options.dryRun ?? false, ...(options.label ? { label: options.label } : {}) });
  if (!r.ok) return r;
  const { changes } = r, target = options.out ?? path;
  if (!options.dryRun && (r.draft !== draft || target !== path)) {
    if (target === path) {
      const now = await stat(path);
      if (before && now.mtimeMs !== before.mtimeMs) throw new FileError('执行期间文件被其他程序修改，请重试');
      await pushUndo(path, draft, options.label ?? changes[0]?.text ?? '');
    }
    if (isPackage(target) && !isPackage(path)) throw new FileError('只有 .opencut 工程文件才能另存为 .opencut');
    await writeDraftText(target, serializeDraft(r.draft, true), path);
  }
  return { ok: true, dryRun: options.dryRun ?? false, results: r.results, changes, draft: r.draft };
}

interface Snapshot { label: string; draft: Draft }
const readUndo = async (path: string): Promise<string[]> => (await readFile(undoPath(path), 'utf8').catch(() => '')).split('\n').filter(Boolean);
async function pushUndo(path: string, draft: Draft, label: string): Promise<void> {
  const line = JSON.stringify({ label, draft } satisfies Snapshot), lines = await readUndo(path);
  if (lines.length < UNDO_LIMIT) await appendFile(undoPath(path), `${line}\n`);
  else await writeDraftText(undoPath(path), `${[...lines.slice(1 - UNDO_LIMIT), line].join('\n')}\n`);
}
/** 撤销最近一次写入，返回被撤销的操作名；没有可撤销的内容返回 null */
export async function undoFile(path: string): Promise<string | null> {
  const lines = await readUndo(path), last = lines.pop();
  if (!last) return null;
  const { label, draft } = JSON.parse(last) as Snapshot, current = await readDraft(path);
  // ID 序号只增不减，撤销后新建的对象不会与先前返回过的 ID 重复
  await writeDraftText(path, serializeDraft({ ...draft, nextId: Math.max(draft.nextId, current.nextId) }, true));
  if (lines.length) await writeDraftText(undoPath(path), `${lines.join('\n')}\n`); else await rm(undoPath(path), { force: true });
  return label;
}

export const summary = (draft: Draft, options: Omit<SummaryOptions, 'catalog'> = {}): string => summarizeDraft(draft, { ...options, catalog });
export function query(draft: Draft, name: string, params: unknown): unknown {
  const r = runQuery(draft, name, params, catalog);
  if (!r.ok) throw r.error;
  return r.result;
}

/** 接受 [{name, params}…]、单条 {name, params} 或 {commands, label} */
export function parseCalls(input: unknown): { calls: RawCall[]; label?: string } {
  const data = (typeof input === 'string' ? JSON.parse(input) : input) as unknown;
  const wrapped = data && typeof data === 'object' && !Array.isArray(data) && 'commands' in data ? (data as { commands: unknown; label?: unknown }) : null;
  let list = wrapped ? wrapped.commands : data && !Array.isArray(data) ? [data] : data;
  if (typeof list === 'string') list = JSON.parse(list);
  if (!Array.isArray(list) || !list.length || list.some((c) => !c || typeof c !== 'object' || typeof (c as RawCall).name !== 'string')) throw new CommandError('INVALID_PARAMS', '命令应为非空数组，每项形如 {"name": "...", "params": {...}}', 'commands');
  return { calls: list as RawCall[], ...(typeof wrapped?.label === 'string' ? { label: wrapped.label } : {}) };
}
