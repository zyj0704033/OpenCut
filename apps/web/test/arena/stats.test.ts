import { DraftEditor, createDraft } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import type { VersionInfo } from '../../../../packages/cli/src/arena/protocol.ts';
import { compareDrafts, isEarlier, rivalOf, scoreboard } from '@/arena/stats.ts';
import type { Trial, Vote } from '@/arena/types.ts';

const player = (over = {}) => ({ id: 'a', name: '', agent: 'claude', model: '', version: 'current', edit: 'default', commit: 'c1', changes: '', versionLabel: 'c1', ...over }) as Trial['contender'];
const metrics = (over = {}) => ({ seconds: 10, calls: 4, errors: 0, inputTokens: 100, outputTokens: 20, cost: 0.1, model: null, summary: '', ...over });
let at = 0;
const trial = (id: string, contender: Trial['contender'], over: Partial<Trial> = {}): Trial => ({ id, roundId: 'r', case: { id: 'x', title: 'X', group: 'basic', prompt: '', focus: [], builtin: true, checkable: true }, contender, attempt: 1, mode: 'auto', state: 'done', error: null, createdAtMs: ++at, metrics: metrics(), sourceDraftId: 's', problems: [], log: [], ...over });
const vote = (a: string, b: string, winner: string): Vote => ({ id: `${a}${b}${winner}`, caseId: 'x', trialIds: [a, b], winner, blind: true, note: '', createdAtMs: 0 });

describe('成绩单', () => {
  it('提交、未提交的修改、模型、编辑方式不同各成一行，改名不影响；最近的在前', () => {
    const rows = scoreboard([trial('1', player()), trial('2', player({ id: 'b', name: '改名了' })), trial('3', player({ commit: 'c2' })), trial('4', player({ changes: 'x' })), trial('5', player({ model: 'opus' })), trial('6', player({ edit: 'code' }))], []);
    expect(rows.map((r) => r.total.runs)).toEqual([1, 1, 1, 1, 2]);
    expect(rows.at(-1)!.contender.name).toBe('改名了');
  });
  it('「其他 Agent」按名字分开', () => {
    const rows = scoreboard([trial('1', player({ agent: 'other', name: 'Cursor' })), trial('2', player({ agent: 'other', name: 'Gemini CLI' }))], [vote('1', '2', '1')]);
    expect(rows.map((r) => [r.contender.name, r.total.wins, r.total.losses])).toEqual([['Gemini CLI', 0, 1], ['Cursor', 1, 0]]);
  });
  it('上一版只算历史里的，并行的分支不算；没有上一版时拿最近的别的选手对照', () => {
    const v = (id: string, before: string[]) => ({ id, commit: id, before }) as VersionInfo, versions = [v('c3', ['c2', 'c1']), v('side', ['c1']), v('c2', ['c1']), v('c1', [])], now = player({ commit: 'c3' });
    expect([isEarlier(player({ commit: 'c2' }), now, versions), isEarlier(player({ commit: 'side' }), now, versions), isEarlier(player({ commit: 'c2', model: 'opus' }), now, versions)]).toEqual([true, false, false]);
    expect(isEarlier(player({ commit: 'side' }), now, [])).toBe(true);
    const trials = [trial('a', player({ commit: 'c2' })), trial('b', player({ commit: 'c1' })), trial('c', player({ commit: 'side' })), trial('d', now), trial('e', player({ commit: 'c2' }), { state: 'failed' })];
    expect(rivalOf(now, 'x', trials, versions)?.id).toBe('a');
    expect(rivalOf(player({ model: 'opus' }), 'x', trials, versions)?.id).toBe('d');
    expect(rivalOf(now, 'y', trials, versions)).toBeUndefined();
  });
  it('中断的不算；没做完的算没通过；取不到的数据不当作 0', () => {
    const [row] = scoreboard([
      trial('1', player()), trial('2', player(), { problems: ['时长不对'], metrics: metrics({ seconds: 20, cost: null, inputTokens: null, outputTokens: null }) }),
      trial('3', player(), { state: 'failed', problems: null, metrics: null }), trial('4', player(), { state: 'interrupted', problems: null, metrics: metrics({ seconds: 999 }) }),
      trial('5', player(), { problems: null, metrics: metrics({ seconds: 30, cost: 0.3 }), case: { ...trial('', player()).case, id: 'y', checkable: false } }),
    ], []);
    expect(row!.cells.x).toMatchObject({ passed: 1, checked: 3, runs: 3, avgSeconds: 15, avgTokens: 120, avgCost: 0.1 });
    expect(row!.cells.y).toMatchObject({ passed: 0, checked: 0, runs: 1 });
    expect(row!.total).toMatchObject({ runs: 4, avgSeconds: 20, avgCost: 0.2 });
    expect(scoreboard([trial('1', player(), { metrics: null })], [])[0]!.total.avgSeconds).toBeNull();
  });
  it('投票对双方各计一次；都不行、自己比自己不计', () => {
    const a = player(), b = player({ commit: 'c2' });
    const rows = scoreboard([trial('a1', a), trial('a2', a), trial('b1', b)], [vote('a1', 'b1', 'a1'), vote('a2', 'b1', 'tie'), vote('a1', 'b1', 'neither'), vote('a1', 'a2', 'a2')]);
    const of = (commit: string) => rows.find((r) => r.contender.commit === commit)!.total;
    expect(of('c1')).toMatchObject({ wins: 1, ties: 1, losses: 0 });
    expect(of('c2')).toMatchObject({ wins: 0, ties: 1, losses: 1 });
  });
});

describe('变化概况', () => {
  const editor = () => new DraftEditor(createDraft({ id: 'd' }));
  it('说明时长、片段增减与改动，草稿改名不算', () => {
    const e = editor();
    e.run([{ name: 'add_text', params: { content: '一', atMs: 0, durationMs: 2000 } }]);
    const before = e.draft, r = e.run([{ name: 'add_text', params: { content: '二', atMs: 2000, durationMs: 1500 } }]);
    expect(r.ok).toBe(true);
    const got = compareDrafts(before, { ...e.draft, name: '别的名字' });
    expect(got).toMatchObject({ beforeMs: 2000, afterMs: 3500, added: 1, removed: 0, changed: 0, counts: [{ type: 'text', before: 1, after: 2 }], text: '时长 2 秒 → 3.5 秒，文字 +1' });
    expect(compareDrafts(before, { ...before, id: 'x', name: '别的名字' }).text).toBe('没有改动');
  });
});
