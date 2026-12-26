import { MAX_NAME, type Draft } from '@opencut/core';
import { create } from 'zustand';
import { saveNow } from '@/app/projects.ts';
import { services } from '@/app/services.ts';
import { newProjectId } from '@/storage/projects.ts';
import { editorStore } from '@/store';
import { builtinCases } from './cases/index.ts';
import { drop, put, readAll, type Records } from './db.ts';
import { fetchAgents, fetchVersions, freezeCurrent } from './service.ts';
import type { AgentInfo, AgentKind, EditChoice, VersionInfo } from '../../../../packages/cli/src/arena/protocol.ts';
import { isArenaDraft, versionNick, type ArenaCase, type Contender, type ContenderSnapshot, type Round, type Trial, type Vote } from './types.ts';

export interface ArenaState {
  /** 历史记录已读出 */
  ready: boolean;
  /** 内置题在前，自建题按新旧排 */
  cases: ArenaCase[]; contenders: Contender[];
  /** 新的轮次在前；同一轮的成绩按题目、选手的次序 */
  rounds: Round[]; trials: Trial[];
  votes: Vote[];
  versions: VersionInfo[]; agents: AgentInfo[];
  /** 本机服务能不能启动 Agent */
  service: 'unknown' | 'ok' | 'missing';
}
export const arenaStore = create<ArenaState>(() => ({ ready: false, cases: builtinCases, contenders: [], rounds: [], trials: [], votes: [], versions: [], agents: [], service: 'unknown' }));
const get = arenaStore.getState, set = arenaStore.setState;

let serial = 0;
/** 按生成先后排列：读出记录时同一轮的次序不变 */
export const newId = (prefix: string): string => `${prefix}_${Date.now().toString(36)}${(serial++ % 1296).toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 6)}`;
export const active = (t: Trial): boolean => t.state === 'waiting' || t.state === 'running';
const newestFirst = <T extends { createdAtMs: number }>(list: T[]): T[] => [...list].sort((a, b) => b.createdAtMs - a.createdAtMs);
/** 存下并更新界面；已有的原位替换，新的放在 at 指定的一端 */
export async function record<K extends keyof Records>(table: K, item: Records[K], at: 'first' | 'last' = 'first'): Promise<void> {
  const list = get()[table] as Records[K][], known = list.some((x) => x.id === item.id);
  set({ [table]: known ? list.map((x) => (x.id === item.id ? item : x)) : at === 'first' ? [item, ...list] : [...list, item] });
  await put(table, item);
}
async function forget(table: keyof Records, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  set({ [table]: (get()[table] as { id: string }[]).filter((x) => !ids.includes(x.id)) });
  await drop(table, ids);
}

// ---------- 读取 ----------

/** 一轮进行期间，所在窗口持有这把锁；窗口关闭或刷新时浏览器自动释放 */
const LOCK = 'opencut-arena:';
export const roundLock = (roundId: string): string => `${LOCK}${roundId}`;
/** 本窗口正在跑的轮次 */
export const running = new Set<string>();

async function loadRecords(): Promise<void> {
  if (running.size) return;
  const r = await readAll();
  set({ ready: true, cases: [...builtinCases, ...newestFirst(r.cases)], contenders: r.contenders, rounds: newestFirst(r.rounds), trials: newestFirst(r.trials), votes: r.votes });
  // 拿得到锁说明没有窗口在跑它：没跑完的是中途关掉的。别的窗口正在跑时，等它结束再读一次
  for (const id of new Set(r.trials.filter(active).map((t) => t.roundId))) void navigator.locks.request(roundLock(id), async () => {
    const { trials } = await readAll();
    for (const t of trials.filter((x) => x.roundId === id)) await record('trials', settled(t));
  });
  void removeStrays().catch((e: unknown) => console.warn('清理评测草稿失败', e));
}
/** 准备途中关掉页面会留下没有记录的草稿，界面上看不到。先列草稿、再看有没有窗口在准备或运行、最后读记录，这样不会误删别的窗口刚存下的 */
async function removeStrays(): Promise<void> {
  const { projects } = services(), drafts = (await projects.ids()).filter(isArenaDraft);
  if (!drafts.length || (await navigator.locks.query()).held?.some((l) => l.name?.startsWith(LOCK))) return;
  const { cases, trials } = await readAll(), known = new Set([...cases.map((c) => c.id), ...trials.flatMap((t) => [t.id, t.sourceDraftId])]), strays = drafts.filter((id) => !known.has(id));
  for (const id of strays) await projects.remove(id);
  if (strays.length) await projects.collectGarbage();
}
async function loadService(): Promise<void> {
  const [agents, versions] = await Promise.all([fetchAgents(), fetchVersions()]);
  set(agents && versions ? { agents, versions, service: 'ok' } : { service: 'missing' });
}
/** 开始前取得最新的版本；要用当前代码时，先存成固定的一份，之后再改也不影响这一轮 */
export async function prepareVersions(contenders: readonly Pick<Contender, 'version'>[]): Promise<void> {
  const frozen = contenders.some((c) => c.version === 'current') ? await freezeCurrent() : null, versions = await fetchVersions();
  if (versions) set({ versions: frozen ? [frozen, ...versions.filter((v) => v.id !== 'current')] : versions });
}

const SEEDED = 'opencut-arena-ready', BASELINE = 'before-code-editing';
/** 第一次使用时给出两个选手作为起点，之后完全由用户决定 */
async function seedContenders(): Promise<void> {
  const { agents, versions, contenders } = get(), installed = agents.filter((a) => a.installed).map((a) => a.kind);
  if (localStorage.getItem(SEEDED) || !installed.length || !versions.length) return;
  localStorage.setItem(SEEDED, '1');
  if (contenders.length) return;
  const base = (agent: AgentKind, version: string): Contender => ({ id: newId('contender'), name: '', agent, model: '', version, edit: 'default' });
  const old = versions.find((v) => v.id !== 'current' && v.names.includes(BASELINE)), first = base(installed[0]!, 'current'), other = old ? base(installed[0]!, old.id) : installed[1] && base(installed[1], 'current');
  for (const c of [first, ...(other ? [other] : [])]) await record('contenders', c, 'last');
}
let loading: Promise<void> | null = null;
/** 进入评测时调用，可以反复调用 */
export function loadArena(): Promise<void> {
  loading ??= loadRecords().then(loadService).then(seedContenders).finally(() => { loading = null; });
  return loading;
}

// ---------- 选手 ----------

export const saveContender = (c: Contender): Promise<void> => record('contenders', c, 'last');
export const removeContender = (id: string): Promise<void> => forget('contenders', [id]);

export const AGENT_NAMES: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex', other: '其他 Agent' };
export const EDIT_NAMES: Record<EditChoice, string> = { default: '默认方式', code: '写脚本', tools: '逐条命令', both: '脚本加命令' };
const versionName = (v: VersionInfo): string => versionNick(v) ?? v.commit.slice(0, 7);
/** 选手的显示名：用户起的名字，没有则由各项拼出，默认的项不写 */
export function contenderLabel(c: Contender | ContenderSnapshot): string {
  if (c.name) return c.name;
  const found = get().versions.find((v) => v.id === c.version), version = 'versionLabel' in c ? c.versionLabel : c.version === 'current' ? '当前版本' : found ? versionName(found) : c.version.slice(0, 7);
  return [AGENT_NAMES[c.agent], c.model, version, c.edit === 'default' ? '' : EDIT_NAMES[c.edit]].filter(Boolean).join(' · ');
}
/** 记下此刻实际的代码。「当前版本」过后会变，因此以提交号称呼，有未提交的修改时附上指纹 */
export function snapshotOf(c: Contender): ContenderSnapshot {
  const v = get().versions.find((x) => x.id === c.version), commit = v?.commit ?? (c.version === 'current' ? '' : c.version), changes = v?.changes ?? '';
  return { ...c, commit, changes, versionLabel: v && c.version !== 'current' ? versionName(v) : commit ? `${commit.slice(0, 7)}${changes && ` 改动 ${changes.slice(0, 4)}`}` : '当前版本' };
}

// ---------- 题目 ----------

export async function loadDraft(id: string): Promise<Draft> {
  const draft = await services().projects.load(id);
  if (!draft) throw new Error('草稿不存在或已被删除');
  return draft;
}
/** 把一份草稿存成题目：拍下快照，之后继续剪原来的草稿不影响题目 */
export async function createCase({ title, group, prompt, focus, draftId }: Pick<ArenaCase, 'title' | 'group' | 'prompt' | 'focus'> & { draftId: string }): Promise<ArenaCase> {
  if (editorStore.getState().projectId === draftId && !(await saveNow())) throw new Error('草稿还没有保存成功，请稍后再试');
  const id = newId('case'), item: ArenaCase = { id, title, group, prompt, focus, builtin: false, checkable: false, createdAtMs: Date.now() };
  await navigator.locks.request(roundLock(id), async () => {
    await services().projects.save({ ...await loadDraft(draftId), id, name: title.slice(0, MAX_NAME) });
    await put('cases', item);
  });
  set((s) => ({ cases: [...builtinCases, item, ...s.cases.filter((c) => !c.builtin)] }));
  return item;
}
/** 修改自建题；内置题固定不变 */
export async function updateCase(c: ArenaCase): Promise<void> { if (!c.builtin) await record('cases', c); }
/** 删除自建题。已有的成绩各有快照，不受影响 */
export async function removeCase(id: string): Promise<void> {
  if (builtinCases.some((c) => c.id === id)) return;
  await forget('cases', [id]);
  await services().projects.remove(id);
}

// ---------- 成绩与评选 ----------

export const addVote = (v: Vote): Promise<void> => record('votes', v, 'last');
/** 没有窗口在跑它却还没跑完的，是中途关掉的 */
const settled = (t: Trial): Trial => (active(t) ? { ...t, state: 'interrupted', error: '页面在中途关闭或刷新了' } : t);
export const BUSY = '这一轮正在另一个窗口里运行，等它结束再试';
/** 占住没在本窗口运行的几轮再做 run，期间别的窗口不能重跑它们。有一轮正在别的窗口里跑就不做 */
export async function whileIdle<T>(roundIds: readonly string[], run: () => Promise<T>): Promise<T> {
  const [id, ...rest] = roundIds.filter((r) => !running.has(r));
  if (!id) return run();
  return await navigator.locks.request(roundLock(id), { ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error(BUSY);
    // 别的窗口可能重跑过，本窗口里的还是旧样子
    for (const t of (await readAll()).trials) if (t.roundId === id && get().trials.some((x) => x.id === t.id)) await record('trials', settled(t));
    return whileIdle(rest, run);
  }) as T;
}
let turn: Promise<unknown> = Promise.resolve();
/** 本窗口里的重跑与删除依次进行：连着点两个「重跑」时，不会互相当成别的窗口占着锁 */
export function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const p = turn.then(run);
  turn = p.catch(() => undefined);
  return p;
}
/** 删除成绩，连同草稿、相关投票与空了的轮次。正在跑的不删 */
export const removeTrials = (ids: readonly string[]): Promise<void> => inTurn(async () => {
  await whileIdle([...new Set(get().trials.filter((t) => ids.includes(t.id)).map((t) => t.roundId))], () => removeIdle(ids));
});
async function removeIdle(ids: readonly string[]): Promise<void> {
  const { trials, votes, rounds } = get(), gone = trials.filter((t) => ids.includes(t.id) && !active(t)), left = trials.filter((t) => !gone.includes(t)), { projects } = services();
  const names = gone.map((t) => t.id), sources = new Set(gone.map((t) => t.sourceDraftId).filter((id) => !left.some((t) => t.sourceDraftId === id)));
  await forget('trials', names);
  await forget('votes', votes.filter((v) => v.trialIds.some((id) => names.includes(id))).map((v) => v.id));
  await forget('rounds', rounds.filter((r) => gone.some((t) => t.roundId === r.id) && !left.some((t) => t.roundId === r.id)).map((r) => r.id));
  for (const id of [...names, ...sources]) await projects.remove(id);
  await projects.collectGarbage();
}
/** 采用这一版：复制成普通草稿，返回编号。盲评还没揭晓时用 alias 代替选手的名字 */
export async function adoptTrial(id: string, alias?: string): Promise<string> {
  const t = get().trials.find((x) => x.id === id), draft = await loadDraft(id), copy = { ...draft, id: newProjectId(), name: `${t?.case.title ?? draft.name} ${alias ?? (t ? contenderLabel(t.contender) : '')}`.trim().slice(0, MAX_NAME), createdAtMs: Date.now() };
  await services().projects.save(copy);
  return copy.id;
}
