import { catalog, executeCommands, type CommandIssue, type Draft, type RawCall } from '@opencut/core';

/** 助手的一次批量编辑。$n 引用只在本批内有效 */
export interface Batch { calls: readonly RawCall[]; results: readonly unknown[] }

const mapStrings = (value: unknown, f: (s: string) => string): unknown => {
  if (typeof value === 'string') return f(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, f));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, f)]));
  return value;
};
/** 多批合为一批：批内引用按前面的命令数整体后移 */
export function flatten(batches: readonly Pick<Batch, 'calls'>[]): RawCall[] {
  const out: RawCall[] = [];
  for (const { calls } of batches) {
    const offset = out.length;
    for (const c of calls) out.push({ name: c.name, params: mapStrings(c.params ?? {}, (s) => s.replace(/^\$(\d+)\./, (_, n: string) => `$${Number(n) + offset}.`)) });
  }
  return out;
}

/** 对照两次执行的返回值，收集新建对象的 ID 对应关系 */
function pairIds(a: unknown, b: unknown, map: Map<string, string>): void {
  if (typeof a === 'string' && typeof b === 'string') { if (a !== b) map.set(a, b); return; }
  if (Array.isArray(a) && Array.isArray(b)) { a.forEach((v, i) => pairIds(v, b[i], map)); return; }
  if (a && b && typeof a === 'object' && typeof b === 'object') for (const k of Object.keys(a)) pairIds((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], map);
}
/**
 * 把方案套用到已经变化的草稿上（用户在助手工作期间改过内容）。
 * 新草稿中新建对象的 ID 会不同，后续批次里的引用随之替换。返回可一次执行的命令；做不到时返回错误。
 */
export function rebase(batches: readonly Batch[], draft: Draft): { ok: true; calls: RawCall[] } | { ok: false; error: CommandIssue } {
  const ids = new Map<string, string>(), moved: Batch[] = [];
  let current = draft;
  for (const b of batches) {
    const calls = b.calls.map((c) => ({ name: c.name, params: mapStrings(c.params ?? {}, (s) => ids.get(s) ?? s) }));
    const r = executeCommands(current, calls, catalog);
    if (!r.ok) return r;
    pairIds(b.results, r.results, ids);
    current = r.draft;
    moved.push({ calls, results: r.results });
  }
  return { ok: true, calls: flatten(moved) };
}
