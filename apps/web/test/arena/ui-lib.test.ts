import { describe, expect, it } from 'vitest';
import type { Contender, ContenderSnapshot, Trial, Vote } from '../../src/arena/types.ts';
import type { VersionInfo } from '../../../../packages/cli/src/arena/protocol.ts';
import { clearlyLeast, codeNote, differences, formatCost, formatCount, formatSpan, groupsOf, pairsOf, previousVersion, progressOf, sameContender, shuffled, tokensOf, versionOptions } from '../../src/arena/ui/lib.ts';

const trial = (id: string, metrics: Partial<Trial['metrics']> | null = null) => ({ id, metrics }) as Trial;
const contender = (patch: Partial<Contender>): Contender => ({ id: 'a', name: '', agent: 'claude', model: '', version: 'current', edit: 'default', ...patch });

describe('盲评次序', () => {
  it('与传入次序无关，每次相同', () => {
    const list = ['trial_1', 'trial_2', 'trial_3'].map((id) => trial(id)), ids = (l: Trial[]) => shuffled(l).map((t) => t.id);
    expect(ids(list)).toEqual(ids([...list].reverse()));
    expect(ids(list).sort()).toEqual(['trial_1', 'trial_2', 'trial_3']);
  });
  it('先建的选手不会总在左边', () => {
    const left = Array.from({ length: 400 }, (_, i) => shuffled([trial(`trial_a${i}`), trial(`trial_b${i}`)])[0]!.id.startsWith('trial_a')).filter(Boolean).length;
    expect(left).toBeGreaterThan(150);
    expect(left).toBeLessThan(250);
  });
});
describe('数据对照', () => {
  it('至少少两成才标出', () => {
    expect(clearlyLeast([100, 60])).toEqual({ index: 1, less: 0.4 });
    expect(clearlyLeast([100, 90])).toBeNull();
    expect(clearlyLeast([0, 3])).toEqual({ index: 0, less: 1 });
  });
  it('没得比或并列时不标', () => {
    expect(clearlyLeast([null, 60])).toBeNull();
    expect(clearlyLeast([0, 0])).toBeNull();
    expect(clearlyLeast([10, 10, 50])).toBeNull();
  });
  it('取不到的显示「—」，不当作 0', () => {
    expect([formatSpan(null), formatCount(null), formatCost(null)]).toEqual(['—', '—', '—']);
    expect(tokensOf(trial('t', { inputTokens: null, outputTokens: null }))).toBeNull();
    expect(tokensOf(trial('t', { inputTokens: 5, outputTokens: null }))).toBe(5);
  });
  it('换算', () => {
    expect([formatSpan(59.6), formatSpan(119.7), formatCount(165_000), formatCost(0.004), formatCost(0)]).toEqual(['1 分 0 秒', '2 分 0 秒', '16.5 万', '不到 $0.01', '$0.00']);
  });
});
it('选手的差别与两两组合', () => {
  expect(differences([contender({}), contender({ name: '新', model: 'opus' })])).toEqual(['model']);
  expect(pairsOf(['a', 'b', 'c'])).toEqual([['a', 'b'], ['a', 'c'], ['b', 'c']]);
});

it('设置相同的选手只要一位；不同名字的「其他 Agent」是不同选手', () => {
  const list = [contender({ id: 'x', model: 'opus' }), contender({ id: 'y', name: '老将' }), contender({ id: 'z', agent: 'other', name: 'Cursor' })];
  expect(sameContender(contender({ id: 'n', model: 'opus' }), list)?.id).toBe('x');
  expect(sameContender(contender({ id: 'n' }), list)?.id).toBe('y');
  expect(sameContender(contender({ id: 'n', name: '新名字' }), list)).toBeUndefined();
  expect(sameContender(contender({ id: 'n', agent: 'other', name: 'Gemini CLI' }), list)).toBeUndefined();
  expect(differences([list[2]!, { ...list[2]!, name: 'Gemini CLI' }])).toEqual(['agent']);
});

describe('版本', () => {
  const at = (y: number, m: number, d: number) => new Date(y, m, d).getTime(), version = (id: string, over: Partial<VersionInfo> = {}): VersionInfo => ({ id, commit: id, changes: '', names: [], tagged: false, before: [], title: `说明${id}`, dateMs: at(2026, 0, 10), editChoices: ['default'], ...over });
  // c 为当前；branch 比 b 新，但是另外的分支
  const list = [version('current', { commit: 'c', before: ['b', 'a'] }), version('c', { before: ['b', 'a'] }), version('branch', { names: ['motion'], before: ['a'], dateMs: at(2026, 0, 9) }), version('b', { before: ['a'], dateMs: at(2026, 0, 8) }), version('a', { names: ['v1'], tagged: true, dateMs: at(2025, 11, 31) })];
  it('旧版本只从当前版本的历史里选，优先有标签的', () => {
    expect(previousVersion(list)?.id).toBe('a');
    const plain = list.map((v) => ({ ...v, tagged: false }));
    expect(previousVersion(plain)?.id).toBe('b');
    expect(previousVersion([{ ...plain[0]!, changes: 'x' }, ...plain.slice(1)])?.id).toBe('c');
    expect(previousVersion([])).toBeUndefined();
  });
  it('下拉列表带日期，其他分支排在后面并写明', () => {
    const options = versionOptions(list);
    expect(options.map((o) => o.value)).toEqual(['current', 'c', 'b', 'a', 'branch']);
    expect(options.at(-1)!.label).toMatch(/^其他分支 · motion · 说明branch · 1月9日$/);
    expect(options[2]!.label).toBe('说明b · 1月8日');
  });
  it('成绩对应的代码：此刻的写明当前版本，以前的写说明和日期', () => {
    const snap = (over: Partial<ContenderSnapshot>) => ({ ...contender({}), commit: 'c', changes: '', versionLabel: 'c', ...over }) as ContenderSnapshot;
    expect(codeNote(snap({}), list)).toBe('当前版本 · 说明current');
    expect(codeNote(snap({ changes: 'x' }), list)).toBe('说明c · 有未提交的修改 · 1月10日');
    expect(codeNote(snap({ commit: 'b' }), list)).toBe('说明b · 1月8日');
    expect(codeNote(snap({ commit: 'gone' }), list)).toBe('');
  });
});

it('一轮分成各组：只有一位选手的，剪完后加上以前的成绩；进度看投没投票', () => {
  const t = (id: string, over: Partial<Trial> = {}) => ({ id, roundId: 'r', case: { id: 'x' }, contender: { id: 'p' }, attempt: 1, state: 'done', ...over }) as Trial, round = { id: 'r', createdAtMs: 0, caseIds: ['x', 'y'], contenderIds: ['p'], rivals: { x: 'old' } };
  const trials = [t('n1'), t('n2', { attempt: 2, state: 'running' }), t('m1', { case: { id: 'y' } as Trial['case'] }), t('old', { roundId: 'q' })], groups = groupsOf(round, trials);
  expect(groups.map((g) => [g.caseId, g.attempt, g.trials.map((x) => x.id)])).toEqual([['x', 1, ['n1', 'old']], ['x', 2, ['n2']], ['y', 1, ['m1']]]);
  const progress = (votes: Vote[]) => groups.map((g) => progressOf(g.trials, votes));
  expect(progress([])).toEqual(['vote', 'running', 'none']);
  expect(progress([{ trialIds: ['old', 'n1'] } as Vote])).toEqual(['voted', 'running', 'none']);
});
