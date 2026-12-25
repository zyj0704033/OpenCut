import type { VersionInfo } from '../../../../../packages/cli/src/arena/protocol.ts';
import { versionNick, type Contender, type Trial, type Vote } from '../types.ts';

const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length)}…` : text);
export const versionTitle = (v: VersionInfo): string => (v.id === 'current' ? `当前版本${v.changes ? '（有未提交的修改）' : ''}` : v.names[0] ? `${v.names[0]} · ${cut(v.title, 22)}` : cut(v.title, 34));
export const versionName = (id: string, versions: readonly VersionInfo[]): string => {
  if (id === 'current') return '当前版本';
  const v = versions.find((x) => x.id === id);
  return v ? versionNick(v) ?? cut(v.title, 18) : id.slice(0, 7);
};

export const FIELDS = { agent: 'Agent', model: '模型', version: '版本', edit: '编辑方式' } as const;
type Field = keyof typeof FIELDS;
/** 所选选手在哪几项上不同 */
export const differences = (list: readonly Contender[]): Field[] => (Object.keys(FIELDS) as Field[]).filter((k) => new Set(list.map((c) => c[k])).size > 1);

export const formatDay = (ms: number): string => {
  const d = new Date(ms), today = new Date().toDateString() === d.toDateString(), clock = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  return `${today ? '今天' : d.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })} ${clock}`;
};
const NONE = '—';
export const formatSpan = (seconds: number | null | undefined): string => (seconds == null ? NONE : Math.round(seconds) < 60 ? `${Math.round(seconds)} 秒` : `${Math.floor(Math.round(seconds) / 60)} 分 ${Math.round(seconds) % 60} 秒`);
export const formatCount = (n: number | null | undefined): string => (n == null ? NONE : n >= 10_000 ? `${(n / 10_000).toFixed(1)} 万` : `${Math.round(n * 10) / 10}`);
export const formatCost = (usd: number | null | undefined): string => (usd == null ? NONE : usd > 0 && usd < 0.01 ? '不到 $0.01' : `$${usd.toFixed(2)}`);
export const tokensOf = (t: Trial): number | null => (t.metrics && (t.metrics.inputTokens !== null || t.metrics.outputTokens !== null) ? (t.metrics.inputTokens ?? 0) + (t.metrics.outputTokens ?? 0) : null);

/** 越小越好的一行里明显更好的那个：至少比第二名少两成。差距不大或没得比时返回 null */
export function clearlyLeast(values: readonly (number | null)[]): { index: number; less: number } | null {
  const known = values.flatMap((value, index) => (value === null ? [] : [{ value, index }])).sort((a, b) => a.value - b.value), [first, second] = known;
  if (!first || !second || second.value <= 0) return null;
  const less = 1 - first.value / second.value;
  return less >= 0.2 ? { index: first.index, less } : null;
}

// ---------- 盲评 ----------
export const NAMES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
const hash = (text: string): number => { let h = 2166136261; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619); h = Math.imul(h ^ (h >>> 15), 2246822507); return (h ^ (h >>> 13)) >>> 0; };
export const groupKey = (trials: readonly Trial[]): string => trials.map((t) => t.id).sort().join('+');
/** 看不出规律、但每次打开都一样的次序 */
export function shuffled(trials: readonly Trial[]): Trial[] {
  const key = groupKey(trials), rank = (t: Trial) => hash(`${key}/${t.id}`);
  return [...trials].sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1));
}
export const voteId = (a: string, b: string): string => `vote_${[a, b].sort().join('_')}`;
export const voteOf = (votes: readonly Vote[], a: string, b: string): Vote | undefined => votes.findLast((v) => v.trialIds.includes(a) && v.trialIds.includes(b));
export const pairsOf = <T,>(list: readonly T[]): [T, T][] => list.flatMap((a, i) => list.slice(i + 1).map((b): [T, T] => [a, b]));
export const finished = (t: Trial): boolean => t.state !== 'waiting' && t.state !== 'running';
