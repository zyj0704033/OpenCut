import { CLIP_LABELS, diffDrafts, sequenceDuration, type Clip, type Draft } from '@opencut/core';
import type { VersionInfo } from '../../../../packages/cli/src/arena/protocol.ts';
import type { ContenderSnapshot, Trial, Vote } from './types.ts';

export interface Score {
  /** 核对通过的次数 / 核对过的次数。有标准答案的题没做完，算核对过但没通过 */
  passed: number; checked: number;
  /** 跑完的次数，含失败，不含中断 */
  runs: number;
  /** 评选结果，每次投票对双方各计一次；「都不行」不计入 */
  wins: number; ties: number; losses: number;
  /** 取不到数据的次数不参与平均；都取不到为 null */
  avgSeconds: number | null; avgCalls: number | null; avgErrors: number | null;
  /** 输入与输出合计 */
  avgTokens: number | null;
  avgCost: number | null;
}
export interface ScoreRow { key: string; /** 最近一次的快照 */ contender: ContenderSnapshot; /** 键为题目编号；没做过的题没有这一项 */ cells: Record<string, Score>; total: Score }

type Setup = Pick<ContenderSnapshot, 'agent' | 'model' | 'edit' | 'name'>;
/** 除了 OpenCut 版本以外的设置。改名不影响；「其他 Agent」只能靠名字分辨是哪一个 */
export const setupKey = ({ agent, model, edit, name }: Setup): string => [agent, model, edit, agent === 'other' ? name : ''].join('|');
/** 同一个选手：换了代码、模型或编辑方式就是新的一行 */
export const contenderKey = (c: ContenderSnapshot): string => [setupKey(c), c.commit, c.changes].join('|');
const finished = (t: Trial): boolean => t.state === 'done' || t.state === 'failed';

function group<T>(list: readonly T[], keyOf: (x: T) => string): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const x of list) { const k = keyOf(x), own = map.get(k); if (own) own.push(x); else map.set(k, [x]); }
  return [...map];
}
function score(trials: readonly Trial[], votes: readonly Vote[]): Score {
  const ids = new Set(trials.map((t) => t.id)), runs = trials.filter(finished), checked = runs.filter((t) => t.problems !== null || (t.state === 'failed' && t.case.checkable));
  const mean = (read: (m: NonNullable<Trial['metrics']>) => number | null) => { const v = runs.flatMap((t) => { const x = t.metrics && read(t.metrics); return x === null ? [] : [x]; }); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  // 同一选手的两次成绩互比，说明不了选手之间谁好
  const judged = votes.filter((v) => ids.has(v.trialIds[0]) !== ids.has(v.trialIds[1])), ties = judged.filter((v) => v.winner === 'tie').length, wins = judged.filter((v) => ids.has(v.winner)).length;
  return {
    passed: checked.filter((t) => t.state === 'done' && t.problems?.length === 0).length, checked: checked.length, runs: runs.length,
    wins, ties, losses: judged.filter((v) => v.trialIds.includes(v.winner)).length - wins,
    // 手动运行按收到的操作计时，一次操作也没有就无从得知
    avgSeconds: mean((m) => (m.calls || m.seconds ? m.seconds : null)), avgCalls: mean((m) => m.calls), avgErrors: mean((m) => m.errors),
    avgTokens: mean((m) => (m.inputTokens === null && m.outputTokens === null ? null : (m.inputTokens ?? 0) + (m.outputTokens ?? 0))), avgCost: mean((m) => m.cost),
  };
}
/** 成绩单：每个选手一行，最近跑过的在前。总是带着次数，不替人下结论 */
export function scoreboard(trials: readonly Trial[], votes: readonly Vote[]): ScoreRow[] {
  const newest = trials.filter(finished).sort((a, b) => b.createdAtMs - a.createdAtMs);
  return group(newest, (t) => contenderKey(t.contender)).map(([key, own]) => ({
    key, contender: own[0]!.contender, total: score(own, votes),
    cells: Object.fromEntries(group(own, (t) => t.case.id).map(([id, list]) => [id, score(list, votes)])),
  }));
}

/** a 能不能算 b 的上一版：设置相同，代码在 b 的历史里。并行的分支不算；版本信息还没取到时无从分辨，先按能算 */
export const isEarlier = (a: ContenderSnapshot, b: ContenderSnapshot, versions: readonly VersionInfo[]): boolean => setupKey(a) === setupKey(b) && a.commit !== b.commit && (!versions.length || Boolean(versions.find((v) => v.commit === b.commit)?.before.includes(a.commit)));
/** 只跑了一位选手时拿谁来对照：同一题以前做完的成绩里，优先上一版，其次最近的别的选手 */
export function rivalOf(contender: ContenderSnapshot, caseId: string, trials: readonly Trial[], versions: readonly VersionInfo[]): Trial | undefined {
  const old = trials.filter((t) => t.case.id === caseId && t.state === 'done' && contenderKey(t.contender) !== contenderKey(contender)).sort((a, b) => b.createdAtMs - a.createdAtMs);
  const history = versions.find((v) => v.commit === contender.commit)?.before ?? [], earlier = old.filter((t) => isEarlier(t.contender, contender, versions));
  return earlier.sort((a, b) => history.indexOf(a.contender.commit) - history.indexOf(b.contender.commit))[0] ?? old[0];
}

export interface DraftChanges {
  beforeMs: number; afterMs: number;
  /** 数量有增减的片段类型 */
  counts: { type: Clip['type']; label: string; before: number; after: number }[];
  /** 新增、删除、改动过的片段数 */
  added: number; removed: number; changed: number;
  /** 一句话，如「时长 20 秒 → 12.5 秒，文字 +3」 */
  text: string;
}
/** 成片和原片一样时的说明 */
export const UNCHANGED = '没有改动';
const seconds = (ms: number): string => `${Math.round(ms / 100) / 10} 秒`;
/** 成片相对起始草稿的变化概况 */
export function compareDrafts(before: Draft, after: Draft): DraftChanges {
  const clips = (d: Draft) => d.tracks.flatMap((t) => t.clips), count = (list: Clip[]) => { const n = new Map<Clip['type'], number>(); for (const c of list) n.set(c.type, (n.get(c.type) ?? 0) + 1); return n; };
  const a = count(clips(before)), b = count(clips(after)), beforeMs = sequenceDuration(before), afterMs = sequenceDuration(after);
  const counts = (Object.keys(CLIP_LABELS) as Clip['type'][]).map((type) => ({ type, label: CLIP_LABELS[type], before: a.get(type) ?? 0, after: b.get(type) ?? 0 })).filter((c) => c.before !== c.after);
  const changes = diffDrafts(before, { ...after, name: before.name }), of = (kind: string) => changes.filter((c) => c.entity === 'clip' && c.kind === kind).length, changed = of('changed');
  const parts = [...(beforeMs === afterMs ? [] : [`时长 ${seconds(beforeMs)} → ${seconds(afterMs)}`]), ...counts.map((c) => `${c.label} ${c.after > c.before ? '+' : '−'}${Math.abs(c.after - c.before)}`), ...(changed ? [`改动 ${changed} 个片段`] : [])];
  return { beforeMs, afterMs, counts, added: of('added'), removed: of('removed'), changed, text: parts.join('，') || (changes.length ? '只改了画布或素材等设置' : UNCHANGED) };
}
