import type { VersionInfo } from '../../../../../packages/cli/src/arena/protocol.ts';
import { setupKey } from '../stats.ts';
import { versionNick, type Contender, type ContenderSnapshot, type Round, type Trial, type Vote } from '../types.ts';

const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length)}…` : text);
const formatDate = (ms: number): string => new Date(ms).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
/** 下拉列表里的写法。inHistory 为 false 是另外的分支，不能当成更早的版本 */
export const versionTitle = (v: VersionInfo, inHistory = true): string => (v.id === 'current' ? `当前版本${v.changes ? '（有未提交的修改）' : ''}` : [inHistory ? '' : '其他分支', v.names[0], cut(v.title, v.names[0] ? 20 : 30), formatDate(v.dateMs)].filter(Boolean).join(' · '));
/** 当前版本的历史在前，其他分支在后 */
export function versionOptions(versions: readonly VersionInfo[]): { value: string; label: string }[] {
  const now = versions[0], own = (v: VersionInfo) => v.id === 'current' || v.commit === now?.commit || Boolean(now?.before.includes(v.id));
  return [...versions.filter(own), ...versions.filter((v) => !own(v))].map((v) => ({ value: v.id, label: versionTitle(v, own(v)) }));
}
/** 当前版本往前最近的一个有标签的版本，没有标签时取最近的一个。有未提交的修改时，它所在的提交也算以前的 */
export const previousVersion = (versions: readonly VersionInfo[]): VersionInfo | undefined => {
  const [now] = versions, own = [...(now?.changes ? [now.commit] : []), ...(now?.before ?? [])].flatMap((id) => versions.find((v) => v.id === id) ?? []);
  return own.find((v) => v.tagged) ?? own[0];
};
/** 成绩对应的是哪一份代码，如「当前版本」「改了标题 · 12月25日」 */
export const codeNote = (c: ContenderSnapshot, versions: readonly VersionInfo[]): string => {
  const [now] = versions, v = versions.find((x) => x.id === c.commit) ?? versions.find((x) => x.commit === c.commit);
  if (now && c.commit === now.commit && c.changes === now.changes) return now.changes ? '当前版本（有未提交的修改）' : `当前版本 · ${cut(now.title, 24)}`;
  return [c.name && c.versionLabel, v && cut(v.title, 24), c.changes && '有未提交的修改', v && formatDate(v.dateMs)].filter(Boolean).join(' · ');
};
export const versionName = (id: string, versions: readonly VersionInfo[]): string => {
  if (id === 'current') return '当前版本';
  const v = versions.find((x) => x.id === id);
  return v ? versionNick(v) ?? cut(v.title, 18) : id.slice(0, 7);
};

export const FIELDS = { agent: 'Agent', model: '模型', version: '版本', edit: '编辑方式' } as const;
type Field = keyof typeof FIELDS;
/** 所选选手在哪几项上不同 */
export const differences = (list: readonly Contender[]): Field[] => (Object.keys(FIELDS) as Field[]).filter((k) => new Set(list.map((c) => (k === 'agent' && c.agent === 'other' ? `other ${c.name}` : c[k]))).size > 1);
/** 已有的、设置完全相同的选手。起了不同名字的算另一位 */
export const sameContender = (c: Contender, list: readonly Contender[]): Contender | undefined => list.find((x) => x.id !== c.id && x.version === c.version && setupKey(x) === setupKey(c) && (!c.name || c.name === x.name));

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

// ---------- 一轮里的各组 ----------
/** 一起比的一组：同一轮、同一题、同一次 */
export interface Group { caseId: string; attempt: number; trials: Trial[] }
/** 一轮分成的各组，按题目、次数排。只有一位选手的，剪完后加上以前的成绩来对照 */
export function groupsOf(round: Round, trials: readonly Trial[]): Group[] {
  const mine = trials.filter((t) => t.roundId === round.id), ids = [...new Set([...round.caseIds, ...mine.map((t) => t.case.id)])];
  return ids.flatMap((caseId) => [...new Set(mine.filter((t) => t.case.id === caseId).map((t) => t.attempt))].sort((a, b) => a - b).map((attempt) => {
    const own = mine.filter((t) => t.case.id === caseId && t.attempt === attempt).sort((a, b) => round.contenderIds.indexOf(a.contender.id) - round.contenderIds.indexOf(b.contender.id));
    const other = own.length === 1 && own[0]!.state === 'done' ? trials.find((t) => t.id === round.rivals?.[caseId]) : undefined;
    return { caseId, attempt, trials: other ? [...own, other] : own };
  }));
}
/** 还没投票的组合。没剪完的不用投 */
export const pendingPairs = (trials: readonly Trial[], votes: readonly Vote[]): [Trial, Trial][] => pairsOf(trials.filter((t) => t.state === 'done')).filter(([a, b]) => !voteOf(votes, a.id, b.id));
/** 一组的进度：全剪完后，还有没投的为 vote，投完为 voted，没得投为 none */
export type Progress = 'waiting' | 'running' | 'vote' | 'voted' | 'none';
export const progressOf = (trials: readonly Trial[], votes: readonly Vote[]): Progress => {
  if (!trials.every(finished)) return trials.some((t) => t.state === 'running') ? 'running' : 'waiting';
  return pendingPairs(trials, votes).length ? 'vote' : trials.filter((t) => t.state === 'done').length > 1 ? 'voted' : 'none';
};
