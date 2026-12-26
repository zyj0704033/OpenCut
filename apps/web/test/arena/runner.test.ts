import { createDraft, type Draft } from '@opencut/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunEvent, RunRequest } from '../../../../packages/cli/src/arena/protocol.ts';
import type { Activity } from '@/ai/live/store.ts';
import type { AppServices } from '@/contracts';

const metrics = { seconds: 5, calls: 1, errors: 0, inputTokens: null, outputTokens: null, cost: null, model: null, summary: '' };
const h = vi.hoisted(() => ({ drafts: new Map<string, unknown>(), open: [] as string[], most: 0, runs: [] as { request: unknown; emit(e: unknown): void; end(): void; signal: AbortSignal }[], live: null as null | ((s: { items: unknown[] }) => void), tables: {} as Record<string, Map<string, unknown>>,
  versions: [{ id: 'current', commit: 'aaaaaaaaaa', changes: 'f00dcafe', names: ['main'], tagged: false, before: ['bbbbbbbbbb'], title: '', dateMs: 0, editChoices: ['default'] }, { id: 'bbbbbbbbbb', commit: 'bbbbbbbbbb', changes: '', names: ['before-code-editing'], tagged: true, before: [], title: '', dateMs: 0, editChoices: ['default'] }] }));
vi.mock('@/app/projects.ts', () => ({ saveNow: async () => true }));
vi.mock('@/arena/cases/index.ts', () => ({ builtinCases: [
  { id: 'good', title: '能核对', group: 'basic', prompt: '剪短', focus: [], builtin: true, checkable: true, createdAtMs: 0, prepare: async (id: string, name: string) => createDraft({ id, name }), check: (_: Draft, after: Draft) => (after.markers.length ? [] : ['没有标记']) },
  { id: 'taste', title: '看审美', group: 'creative', prompt: '好看', focus: [], builtin: true, checkable: false, createdAtMs: 0, prepare: async (id: string, name: string) => createDraft({ id, name }) },
] }));
vi.mock('@/arena/db.ts', () => {
  const table = (t: string) => (h.tables[t] ??= new Map());
  return { put: async (t: string, r: { id: string }) => { table(t).set(r.id, structuredClone(r)); }, drop: async (t: string, ids: string[]) => { ids.forEach((i) => table(t).delete(i)); }, readAll: async () => Object.fromEntries(['cases', 'contenders', 'rounds', 'trials', 'votes'].map((t) => [t, [...table(t).values()]])) };
});
vi.mock('@/arena/pool.ts', () => ({
  openFrame: async (id: string) => { h.open.push(id); h.most = Math.max(h.most, h.open.length); return { opencut: { draft: () => 0, saveNow: async () => true, stores: { live: { subscribe: (l: typeof h.live) => { h.live = l; return () => { h.live = null; }; } } } } }; },
  closeFrame: (id: string) => { h.open = h.open.filter((x) => x !== id); },
}));
vi.mock('@/arena/service.ts', () => ({
  fetchAgents: async () => [{ kind: 'claude', installed: true, version: '2' }, { kind: 'codex', installed: false, version: null }],
  OFFLINE: '连接断了',
  freezeCurrent: async () => h.versions[0],
  fetchVersions: async () => h.versions,
  streamRun: (request: unknown, signal: AbortSignal, emit: (e: unknown) => void) => new Promise<void>((end, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); h.runs.push({ request, emit, end, signal }); }),
}));

/** 只实现用到的部分：同名排队，请求在前一个释放后得到；ifAvailable 时占用中就给 null */
const held = new Map<string, Promise<unknown>>(), busy = new Set<string>();
type Take = (lock: object | null) => unknown;
function request(name: string, second: Take | { ifAvailable: true }, third?: Take): Promise<unknown> {
  const run = typeof second === 'function' ? second : third!;
  if (typeof second !== 'function' && busy.has(name)) return Promise.resolve(run(null));
  const own = async () => { busy.add(name); try { return await run({}); } finally { busy.delete(name); } }, p = busy.has(name) ? held.get(name)!.then(own) : own();
  held.set(name, p.catch(() => undefined));
  return p;
}
vi.stubGlobal('navigator', { ...globalThis.navigator, platform: '', userAgent: '', locks: { request, query: async () => ({ held: [...busy].map((name) => ({ name })) }) } });
const storage = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); }, removeItem: (k: string) => { storage.delete(k); } });

const { setServices } = await import('@/app/services.ts');
setServices({ projects: { save: async (d: Draft) => { h.drafts.set(d.id, d); }, load: async (id: string) => h.drafts.get(id) ?? null, remove: async (id: string) => { h.drafts.delete(id); }, ids: async () => [...h.drafts.keys()], collectGarbage: async () => 0 } } as unknown as AppServices);
const S = await import('@/arena/store.ts'), R = await import('@/arena/runner.ts');
const trials = () => S.arenaStore.getState().trials, state = () => trials().map((t) => t.state).join();
const until = (test: () => void) => vi.waitFor(test, { interval: 1 });
const finish = (i: number, ...events: RunEvent[]) => { events.forEach((e) => h.runs[i]!.emit(e)); h.runs[i]!.end(); };
const CALL: RunEvent = { type: 'call', tool: 'run_script', detail: '写脚本' }, DONE: RunEvent = { type: 'done', metrics };
const player = (id: string, over = {}) => ({ id, name: '', agent: 'claude' as const, model: '', version: 'current', edit: 'default' as const, ...over });
const start = (o: Partial<Parameters<typeof R.startRound>[0]> = {}) => R.startRound({ caseIds: ['good'], contenderIds: ['p1', 'p2'], attempts: 1, mode: 'auto', ...o });

beforeEach(async () => {
  for (const r of S.arenaStore.getState().rounds) R.cancelRound(r.id);
  await until(() => expect(S.running.size).toBe(0));
  h.drafts.clear(); h.runs = []; h.most = 0; h.tables = {}; storage.clear();
  S.arenaStore.setState({ trials: [], rounds: [], votes: [], contenders: [player('p1'), player('p2', { version: 'bbbbbbbbbb' })] });
});

describe('评测运行', () => {
  it('同时最多两个，其余排队；按题核对并记下实际提交', async () => {
    await start({ caseIds: ['good', 'taste'] });
    await until(() => expect(h.runs).toHaveLength(2));
    expect(state()).toBe('running,running,waiting,waiting');
    const [a, b] = trials();
    expect([a!.contender.commit, a!.contender.versionLabel, b!.contender.versionLabel]).toEqual(['aaaaaaaaaa', 'aaaaaaa 改动 f00d', 'before-code-editing']);
    expect(a!.sourceDraftId).toBe(b!.sourceDraftId);
    expect(h.runs[1]!.request as RunRequest).toMatchObject({ draftId: b!.id, version: 'bbbbbbbbbb', prompt: '剪短', draftName: '能核对' });
    h.drafts.set(a!.id, { ...(h.drafts.get(a!.id) as Draft), markers: [{}] });
    finish(0, CALL, DONE); finish(1, CALL, DONE);
    await until(() => expect(h.runs).toHaveLength(4));
    expect(trials().map((t) => t.problems)).toEqual([[], ['没有标记'], null, null]);
    finish(2, CALL, DONE); finish(3, CALL, { type: 'failed', message: '超时', hint: '再试' });
    await until(() => expect(state()).toBe('done,done,done,failed'));
    expect(trials()[3]!.error).toBe('超时。再试');
    expect([h.most, h.open.length]).toEqual([2, 0]);
    await until(() => expect(S.running.size).toBe(0));
  });
  it('一步都没做就失败、连接中断的不计入成绩，可以重跑', async () => {
    await start();
    await until(() => expect(h.runs).toHaveLength(2));
    finish(0, { type: 'started', atMs: 0 }, { type: 'failed', message: '没有登录' }); finish(1, CALL);
    await until(() => expect(state()).toBe('interrupted,interrupted'));
    const id = trials()[0]!.id;
    expect(trials()[0]!.error).toBe('没有登录');
    h.drafts.set(id, { broken: true });
    await S.addVote({ id: 'v', caseId: 'good', trialIds: [id, 'other'], winner: id, blind: false, note: '', createdAtMs: 0 });
    await R.rerunTrial(id);
    await until(() => expect(h.runs).toHaveLength(3));
    expect((h.drafts.get(id) as Draft).name).toBe('能核对');
    expect(trials()[0]).toMatchObject({ state: 'running', log: [], error: null });
    expect(S.arenaStore.getState().votes).toEqual([]);
  });
  it('连着点两份成绩的重跑，两份都会重跑；连点同一份只跑一次', async () => {
    await start();
    await until(() => expect(h.runs).toHaveLength(2));
    finish(0, { type: 'failed', message: '没有登录' }); finish(1, { type: 'failed', message: '没有登录' });
    await until(() => expect(S.running.size).toBe(0));
    const [a, b] = trials().map((t) => t.id);
    await Promise.all([R.rerunTrial(a!), R.rerunTrial(b!), R.rerunTrial(a!)]);
    await until(() => expect(state()).toBe('running,running'));
    expect([h.runs.length, S.running.size]).toEqual([4, 1]);
    finish(2, CALL, DONE); finish(3, CALL, DONE);
    await until(() => expect([state(), S.running.size]).toEqual(['done,done', 0]));
  });
  it('停止一个会轮到下一个；停止整轮时不再补上', async () => {
    const round = await start({ attempts: 2 });
    await until(() => expect(h.runs).toHaveLength(2));
    R.cancelTrial(trials()[0]!.id);
    await until(() => expect(h.runs).toHaveLength(3));
    expect(h.runs[0]!.signal.aborted).toBe(true);
    R.cancelRound(round.id);
    await until(() => expect(state()).toBe('interrupted,interrupted,interrupted,interrupted'));
    expect(h.runs).toHaveLength(3);
  });
  it('手动运行按收到的操作统计，点剪完了才结束', async () => {
    await start({ contenderIds: ['p1'], mode: 'manual' });
    await until(() => expect(h.live).not.toBeNull());
    const item = (id: number, s: Activity['state']) => ({ id, agent: 'claude-code', title: '修改', note: '', atMs: Date.now(), state: s, historyId: null });
    h.live!({ items: [item(1, 'running')] }); h.live!({ items: [item(1, 'ok'), item(2, 'running')] }); h.live!({ items: [item(1, 'ok'), item(2, 'error')] });
    expect(state()).toBe('running');
    R.finishManual(trials()[0]!.id);
    await until(() => expect(state()).toBe('done'));
    expect(trials()[0]!.metrics).toMatchObject({ calls: 2, errors: 1, cost: null });
    expect(trials()[0]!.log.map((l) => l.kind)).toEqual(['call', 'error']);
  });
  it('页面关闭后没跑完的标为中断；删除成绩连同草稿与投票', async () => {
    await start();
    await until(() => expect(h.runs).toHaveLength(2));
    const saved = structuredClone([...h.tables.trials!.values()]) as { id: string; roundId: string }[];
    R.cancelRound(trials()[0]!.roundId);
    await until(() => expect(S.running.size).toBe(0));
    // 换成关闭前最后存下的样子，再重新打开
    h.tables.trials = new Map(saved.map((t) => [t.id, t]));
    await S.loadArena();
    await until(() => expect(state()).toBe('interrupted,interrupted'));
    const [a, b] = trials();
    await S.addVote({ id: 'v', caseId: 'good', trialIds: [a!.id, b!.id], winner: 'tie', blind: false, note: '', createdAtMs: 0 });
    await S.removeTrials([a!.id]);
    expect(h.drafts.has(a!.sourceDraftId)).toBe(true);
    await S.removeTrials([b!.id]);
    expect([h.drafts.size, trials().length, S.arenaStore.getState().votes.length, S.arenaStore.getState().rounds.length]).toEqual([0, 0, 0, 0]);
  });
  it('整轮都用开始那一刻的代码：之后再改，正在排队的也不受影响；重跑才用新的', async () => {
    const changed = { ...h.versions[0]!, changes: 'beefbeef' }, before = h.versions;
    await start({ attempts: 2 });
    await until(() => expect(h.runs).toHaveLength(2));
    h.versions = [changed, before[1]!];
    try {
      finish(0, { type: 'failed', message: '没有登录' }); finish(1, CALL, DONE);
      await until(() => expect(h.runs).toHaveLength(4));
      expect(h.runs.map((r) => (r.request as RunRequest).version)).toEqual(['aaaaaaaaaa+f00dcafe', 'bbbbbbbbbb', 'aaaaaaaaaa+f00dcafe', 'bbbbbbbbbb']);
      await R.rerunTrial(trials()[0]!.id);
      await until(() => expect(trials()[0]!.contender.changes).toBe('beefbeef'));
      expect(trials()[2]!.contender.changes).toBe('f00dcafe');
    } finally { h.versions = before; }
  });
  it('手动运行一步操作都没收到，不算成绩', async () => {
    await start({ contenderIds: ['p1'], mode: 'manual' });
    await until(() => expect(h.live).not.toBeNull());
    R.finishManual(trials()[0]!.id);
    await until(() => expect(state()).toBe('interrupted'));
    expect(trials()[0]).toMatchObject({ metrics: null, error: expect.stringContaining('没有收到任何操作') });
  });
  it('只选一位选手时，记下以前的成绩来对照，优先上一版', async () => {
    await start();
    await until(() => expect(h.runs).toHaveLength(2));
    finish(0, CALL, DONE); finish(1, CALL, DONE);
    await until(() => expect(S.running.size).toBe(0));
    const old = trials()[1]!.id;
    S.arenaStore.setState((s) => ({ contenders: [...s.contenders, player('p3')] }));
    h.versions = [{ ...h.versions[0]!, changes: 'beefbeef' }, h.versions[1]!];
    try { expect((await start({ contenderIds: ['p3'], caseIds: ['good', 'taste'] })).rivals).toEqual({ good: old }); } finally { h.versions = [{ ...h.versions[0]!, changes: 'f00dcafe' }, h.versions[1]!]; }
  });
  it('准备途中关掉页面留下的草稿，下次打开时清理；有窗口在准备时不动', async () => {
    const put = (id: string) => h.drafts.set(id, createDraft({ id }));
    ['trial_stray', 'case_stray', 'draft_user'].forEach(put);
    let release = () => undefined as void;
    const other = navigator.locks.request(S.roundLock('round_other'), () => new Promise<void>((r) => { release = r; }));
    await S.loadArena(); await new Promise((r) => setTimeout(r, 5));
    expect(h.drafts.size).toBe(3);
    release(); await other;
    await S.loadArena();
    await until(() => expect([...h.drafts.keys()]).toEqual(['draft_user']));
  });
  it('正在另一个窗口里重跑的成绩，不能删除也不能再重跑', async () => {
    await start({ contenderIds: ['p1'] });
    await until(() => expect(h.runs).toHaveLength(1));
    finish(0, { type: 'failed', message: '没有登录' });
    await until(() => expect(S.running.size).toBe(0));
    const { id, roundId } = trials()[0]!;
    let release = () => undefined as void;
    const other = navigator.locks.request(S.roundLock(roundId), () => new Promise<void>((r) => { release = r; }));
    await expect(S.removeTrials([id])).rejects.toThrow('另一个窗口');
    await expect(R.rerunTrial(id)).rejects.toThrow('另一个窗口');
    expect([trials().length, h.drafts.has(id)]).toEqual([1, true]);
    // 那边跑完了：重跑只是换成最新的结果，不会盖掉它
    h.tables.trials!.set(id, { ...trials()[0]!, state: 'done', error: null });
    release(); await other;
    await R.rerunTrial(id);
    expect([state(), h.runs.length]).toEqual(['done', 1]);
    await S.removeTrials([id]);
    expect([trials().length, h.drafts.size]).toEqual([0, 0]);
  });
  it('盲评没揭晓时采用，草稿名不说出是谁剪的', async () => {
    await start({ contenderIds: ['p1'] });
    await until(() => expect(h.runs).toHaveLength(1));
    const { id } = trials()[0]!, name = async (alias?: string) => (h.drafts.get(await S.adoptTrial(id, alias)) as Draft).name;
    expect([await name('作品 B'), await name()]).toEqual(['能核对 作品 B', '能核对 Claude Code · aaaaaaa 改动 f00d']);
  });
  it('准备题目失败时不留下草稿', async () => {
    S.arenaStore.setState((s) => ({ cases: [...s.cases, { id: 'case_gone', title: '丢了', group: 'basic', prompt: '', focus: [], builtin: false, checkable: false, createdAtMs: 0 }] }));
    await expect(start({ caseIds: ['good', 'case_gone'] })).rejects.toThrow('草稿不存在');
    expect([h.drafts.size, trials().length]).toEqual([0, 0]);
  });
});

describe('默认选手', () => {
  it('第一次给出当前版本与旧版本，删掉后不再出现', async () => {
    S.arenaStore.setState({ contenders: [] });
    await S.loadArena();
    const list = S.arenaStore.getState().contenders;
    expect(list.map(S.contenderLabel)).toEqual(['Claude Code · 当前版本', 'Claude Code · before-code-editing']);
    for (const c of list) await S.removeContender(c.id);
    await S.loadArena();
    expect(S.arenaStore.getState().contenders).toEqual([]);
  });
});
