import { MAX_NAME, type Draft } from '@opencut/core';
import { useMemo } from 'react';
import { services } from '@/app/services.ts';
import { agentName, type Activity } from '@/ai/live/store.ts';
import { builtinCases } from './cases/index.ts';
import { drop } from './db.ts';
import { closeFrame, openFrame, type FrameWindow } from './pool.ts';
import { OFFLINE, fetchLaunch, streamRun } from './service.ts';
import { rivalOf } from './stats.ts';
import { BUSY, active, arenaStore, inTurn, loadDraft, newId, prepareVersions, record, roundLock, running, snapshotOf, whileIdle } from './store.ts';
import { frozenId, type LaunchInfo, type RunMetrics, type RunRequest } from '../../../../packages/cli/src/arena/protocol.ts';
import type { ArenaCase, Round, Trial } from './types.ts';

const MAX_LOG = 200;
type LogItem = Trial['log'][number];
const find = (id: string): Trial | undefined => arenaStore.getState().trials.find((t) => t.id === id);
const patch = async (id: string, change: Partial<Trial>): Promise<void> => { const t = find(id); if (t) await record('trials', { ...t, ...change }); };

// ---------- 排队 ----------

/** 先来先跑，同时最多 limit 个 */
export function createQueue(run: (id: string) => Promise<void>, limit = 2) {
  const waiting: string[] = [], busy = new Set<string>();
  const next = (): void => {
    while (waiting.length && busy.size < limit) {
      const id = waiting.shift()!;
      busy.add(id);
      void run(id).finally(() => { busy.delete(id); next(); });
    }
  };
  return {
    push(ids: readonly string[]) { waiting.push(...ids); next(); },
    /** 还没开始的移出队列，返回是否移出 */
    remove(id: string): boolean { const i = waiting.indexOf(id); if (i >= 0) waiting.splice(i, 1); return i >= 0; },
  };
}
interface Job { abort: AbortController; finish(): void }
const jobs = new Map<string, Job>();
const queue = createQueue(runTrial);

// ---------- 一轮 ----------

const releases = new Map<string, () => void>();
/** 占住这一轮的锁，别的窗口据此知道它还在跑 */
async function hold(roundId: string): Promise<void> {
  if (running.has(roundId)) return;
  running.add(roundId);
  await new Promise<void>((held, busy) => {
    void navigator.locks.request(roundLock(roundId), { ifAvailable: true }, (lock) => {
      if (!lock) { running.delete(roundId); busy(new Error(BUSY)); return undefined; }
      return new Promise<void>((release) => { releases.set(roundId, release); held(); });
    });
  });
}
function settleRound(roundId: string): void {
  if (arenaStore.getState().trials.some((t) => t.roundId === roundId && active(t))) return;
  running.delete(roundId);
  releases.get(roundId)?.(); releases.delete(roundId);
}
if (typeof window !== 'undefined') window.addEventListener('beforeunload', (e) => { if (running.size) e.preventDefault(); });

const copyOf = (draft: Draft, id: string, title: string): Draft => ({ ...draft, id, name: title.slice(0, MAX_NAME), createdAtMs: Date.now() });
async function startDraft(c: ArenaCase, id: string): Promise<Draft> {
  const builtin = builtinCases.find((b) => b.id === c.id);
  return copyOf(builtin ? await builtin.prepare(id, c.title) : await loadDraft(c.id), id, c.title);
}

interface RoundOptions { caseIds: readonly string[]; contenderIds: readonly string[]; /** 每题每个选手跑几次 */ attempts: number; /** 「其他 Agent」只能手动 */ mode: 'auto' | 'manual' }
/** 开始一轮：准备好所有草稿后返回，之后在后台依次进行。同题的选手排在一起。整轮都用开始那一刻的代码 */
export async function startRound({ caseIds, contenderIds, attempts, mode }: RoundOptions): Promise<Round> {
  const { cases, contenders } = arenaStore.getState(), { projects } = services();
  const chosen = caseIds.flatMap((id) => cases.find((c) => c.id === id) ?? []), players = contenderIds.flatMap((id) => contenders.find((c) => c.id === id) ?? []);
  if (!chosen.length || !players.length) throw new Error('请至少选择一道题和一个选手');
  await prepareVersions(players);
  const { trials: past, versions } = arenaStore.getState(), rivals = players.length > 1 ? [] : chosen.flatMap((c) => { const r = rivalOf(snapshotOf(players[0]!), c.id, past, versions); return r ? [[c.id, r.id]] : []; });
  const createdAtMs = Date.now(), round: Round = { id: newId('round'), createdAtMs, caseIds: chosen.map((c) => c.id), contenderIds: players.map((c) => c.id), ...(rivals.length ? { rivals: Object.fromEntries(rivals) as Record<string, string> } : {}) }, trials: Trial[] = [], saved: string[] = [];
  const save = async (d: Draft) => { await projects.save(d); saved.push(d.id); };
  // 从准备起就占住：离开页面会提醒，别的窗口也不会把刚存下的草稿当成没人要的
  await hold(round.id);
  try {
    const sources = new Map<string, Draft>();
    for (const c of chosen) { const d = await startDraft(c, newId('trial')); await save(d); sources.set(c.id, d); }
    for (let attempt = 1; attempt <= attempts; attempt++) for (const c of chosen) for (const p of players) {
      const id = newId('trial'), source = sources.get(c.id)!, { title, group, prompt, focus, builtin, checkable } = c;
      await save(copyOf(source, id, title));
      trials.push({ id, roundId: round.id, case: { id: c.id, title, group, prompt, focus, builtin, checkable }, contender: snapshotOf(p), attempt, mode: p.agent === 'other' ? 'manual' : mode, state: 'waiting', error: null, createdAtMs, metrics: null, sourceDraftId: source.id, problems: null, log: [] });
    }
  } catch (e) {
    for (const id of saved) await projects.remove(id);
    settleRound(round.id);
    throw e;
  }
  await record('rounds', round);
  for (const t of trials.toReversed()) await record('trials', t);
  queue.push(trials.map((t) => t.id));
  return round;
}
/** 重跑中断或失败的一次：从起始草稿重新开始，用此刻的代码 */
export const rerunTrial = (id: string): Promise<void> => inTurn(async () => {
  const old = find(id);
  if (!old) return;
  // 别的窗口可能已经重跑过，先看最新的情况
  await whileIdle([old.roundId], async () => undefined);
  const t = find(id);
  if (!t || (t.state !== 'interrupted' && t.state !== 'failed')) return;
  const { versionLabel: _label, commit: _commit, changes: _changes, ...contender } = t.contender;
  await prepareVersions([contender]);
  const source = await loadDraft(t.sourceDraftId);
  await hold(t.roundId);
  // 先标为等待：同一轮的另一份这时跑完，也不会把锁放掉
  await patch(id, { contender: snapshotOf(contender), state: 'waiting', error: null, metrics: null, problems: null, log: [] });
  try { await services().projects.save(copyOf(source, id, t.case.title)); } catch (e) { await patch(id, t); settleRound(t.roundId); throw e; }
  // 旧结果已经不在，针对它的投票一并作废
  const votes = arenaStore.getState().votes.filter((v) => v.trialIds.includes(id));
  if (votes.length) { arenaStore.setState((s) => ({ votes: s.votes.filter((v) => !votes.includes(v)) })); await drop('votes', votes.map((v) => v.id)); }
  queue.push([id]);
});

// ---------- 一次成绩 ----------

const requestOf = (t: Trial): Omit<RunRequest, 'agent'> => ({ model: t.contender.model, version: t.contender.version === 'current' ? frozenId(t.contender) : t.contender.version, edit: t.contender.edit, draftId: t.id, draftName: t.case.title, prompt: t.case.prompt });

interface Result { state: 'done' | 'failed' | 'interrupted'; error: string | null; metrics: RunMetrics | null }
const appendLog = (id: string, item: LogItem): void => { const t = find(id); if (t) void patch(id, { log: [...t.log, item].slice(-MAX_LOG) }); };

/** 由本机服务启动 Agent，读取过程直到结束 */
async function runAuto(t: Trial, signal: AbortSignal): Promise<Result> {
  let result: Result | null = null, worked = false;
  await streamRun({ ...requestOf(t), agent: t.contender.agent as RunRequest['agent'] }, signal, (e) => {
    const atMs = Date.now();
    switch (e.type) {
      case 'call': worked = true; appendLog(t.id, { atMs, kind: 'call', text: e.detail || e.tool }); break;
      case 'call_failed': appendLog(t.id, { atMs, kind: 'error', text: e.message || e.tool }); break;
      case 'say': appendLog(t.id, { atMs, kind: 'say', text: e.text }); break;
      case 'done': result = { state: 'done', error: null, metrics: e.metrics }; break;
      // 一步都没做就停了，多半是没有登录、没接上或额度用完，不是选手的问题，算中断，不计入成绩
      case 'failed': result = { state: worked ? 'failed' : 'interrupted', error: [e.message, e.hint].filter(Boolean).join('。'), metrics: e.metrics ?? null };
    }
  });
  if (!result) throw new Error(OFFLINE);
  return result;
}
/** 手动运行没有 Agent 自己的数据，按网页收到的操作统计。每个操作按编号记一次，列表只留最近几十条也不影响 */
export function countActivity() {
  const seen = new Map<number, Activity>();
  let firstMs = 0, lastMs = 0;
  return {
    /** 返回新出现或刚结束的操作 */
    update(items: readonly Activity[], nowMs: number): Activity[] {
      const fresh = items.filter((i) => seen.get(i.id)?.state !== i.state), ids = new Set(items.map((i) => i.id));
      for (const [id, a] of seen) if (a.state === 'running' && !ids.has(id)) seen.delete(id);
      for (const i of fresh) seen.set(i.id, i);
      if (fresh.length) { firstMs ||= Math.min(nowMs, fresh[0]!.atMs); lastMs = nowMs; }
      return fresh.filter((i) => i.state !== 'running');
    },
    metrics: (): RunMetrics => ({ seconds: Math.round((lastMs - firstMs) / 1000), calls: seen.size, errors: [...seen.values()].filter((a) => a.state === 'error').length, inputTokens: null, outputTokens: null, cost: null, model: null, summary: '' }),
  };
}
async function runManual(t: Trial, w: FrameWindow, finished: Promise<void>): Promise<Result> {
  const counter = countActivity(), { live } = w.opencut.stores;
  const stop = live.subscribe(({ items }) => {
    for (const i of counter.update(items, Date.now())) appendLog(t.id, { atMs: Date.now(), kind: i.state === 'error' ? 'error' : 'call', text: `${agentName(i.agent)}：${[i.title, i.note].filter(Boolean).join('，')}` });
  });
  try { await finished; } finally { stop(); }
  const metrics = counter.metrics();
  // 命令没接上或误点了一下，不是选手的问题
  return metrics.calls ? { state: 'done', error: null, metrics } : { state: 'interrupted', error: '没有收到任何操作，请检查命令或接入配置有没有运行成功', metrics: null };
}
/** 核对有标准答案的题。核对程序自己出错时当作没有核对 */
async function verify(t: Trial): Promise<string[] | null> {
  const check = builtinCases.find((c) => c.id === t.case.id)?.check;
  if (!check) return null;
  try { return check(await loadDraft(t.sourceDraftId), await loadDraft(t.id)); } catch (e) { console.warn('核对失败', e); return null; }
}
/** 存到不再有新改动为止 */
async function saveFrame(w: FrameWindow): Promise<boolean> {
  for (;;) { const before = w.opencut.draft(), ok = await w.opencut.saveNow(); if (!ok || w.opencut.draft() === before) return ok; }
}

async function runTrial(id: string): Promise<void> {
  const t = find(id);
  if (!t) return;
  const abort = new AbortController(), { signal } = abort, finished = new Promise<void>((finish) => { jobs.set(id, { abort, finish }); });
  const stopped = new Promise<never>((_, reject) => { signal.addEventListener('abort', () => reject(new Error('已停止'))); });
  stopped.catch(() => undefined);
  try {
    await patch(id, { state: 'running' });
    const w = await Promise.race([openFrame(id), stopped]);
    const result = await Promise.race([t.mode === 'auto' ? runAuto(t, signal) : runManual(t, w, finished), stopped]);
    if (!(await saveFrame(w))) throw new Error('成片没有保存成功，请检查磁盘空间');
    await patch(id, { ...result, problems: result.state === 'done' ? await verify(t) : null });
  } catch (e) {
    abort.abort();
    await patch(id, { state: 'interrupted', error: e instanceof Error ? e.message : String(e) });
  } finally {
    jobs.delete(id);
    closeFrame(id);
    settleRound(t.roundId);
  }
}

// ---------- 控制 ----------

export function cancelTrial(id: string): void {
  if (jobs.has(id)) { jobs.get(id)!.abort.abort(); return; }
  const t = find(id);
  if (t && queue.remove(id)) void patch(id, { state: 'interrupted', error: '已停止' }).then(() => settleRound(t.roundId));
}
/** 先清掉排队的，免得停下一个又补上一个 */
export function cancelRound(id: string): void {
  const own = arenaStore.getState().trials.filter((t) => t.roundId === id && active(t));
  for (const state of ['waiting', 'running'] as const) for (const t of own) if (t.state === state) cancelTrial(t.id);
}
/** 手动运行时用户点「剪完了」 */
export const finishManual = (id: string): void => jobs.get(id)?.finish();
/** 手动运行要用的命令与提示词 */
export const launchInfo = (t: Trial): Promise<LaunchInfo> => fetchLaunch({ ...requestOf(t), agent: t.contender.agent });

/** 正在跑的成绩，界面用 TrialFrame 显示它们；不显示也照常进行 */
export function useActiveTrials(): Trial[] { const trials = arenaStore((s) => s.trials); return useMemo(() => trials.filter((t) => t.state === 'running'), [trials]); }
