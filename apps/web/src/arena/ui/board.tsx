import { ArrowDown, ArrowUp, Ellipsis, Trash2, Trophy } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button, IconButton, MenuButton, confirmDialog, toast } from '@/ui';
import { contenderKey, isEarlier, scoreboard, type Score, type ScoreRow } from '../stats.ts';
import { arenaStore, contenderLabel, removeTrials } from '../store.ts';
import { CASE_GROUPS, type CaseGroup, type Trial } from '../types.ts';
import { problemText } from './bits.tsx';
import { GROUPS } from './case-form.tsx';
import { finished, formatCost, formatCount, formatDay, formatSpan } from './lib.ts';
import { go } from './route.ts';
import css from './arena.module.css';

export function Board() {
  const all = arenaStore((s) => s.trials), votes = arenaStore((s) => s.votes), versions = arenaStore((s) => s.versions), cases = arenaStore((s) => s.cases), [picked, setPicked] = useState<CaseGroup | null>(null);
  const groups = GROUPS.filter((g) => all.some((t) => finished(t) && t.case.group === g)), group = picked && groups.includes(picked) ? picked : null, trials = useMemo(() => all.filter((t) => !group || t.case.group === group), [all, group]);
  const rows = useMemo(() => {
    const dates = new Map(versions.map((v) => [v.commit, v.dateMs])), latest = new Map<string, number>();
    for (const t of trials) { const k = contenderKey(t.contender); latest.set(k, Math.max(latest.get(k) ?? 0, t.createdAtMs)); }
    // 版本新的在上；同一版本里，有未提交修改的更新。版本已不在仓库里时按跑的时间排
    const age = (r: ScoreRow) => dates.get(r.contender.commit) ?? latest.get(r.key) ?? 0;
    return scoreboard(trials, votes).sort((a, b) => age(b) - age(a) || Number(b.contender.changes !== '') - Number(a.contender.changes !== '') || latest.get(b.key)! - latest.get(a.key)!);
  }, [trials, votes, versions]);
  // 列按题目列表的次序；题目删掉后仍显示成绩里的名字
  const columns = useMemo(() => {
    const names = new Map<string, Trial['case']>();
    for (const t of trials) if (finished(t) && t.state !== 'interrupted') names.set(t.case.id, names.get(t.case.id) ?? t.case);
    const at = (id: string) => { const i = cases.findIndex((c) => c.id === id); return i < 0 ? cases.length : i; };
    return [...names.values()].sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || at(a.id) - at(b.id));
  }, [trials, cases]);
  const of = (r: ScoreRow, caseId?: string) => trials.filter((t) => contenderKey(t.contender) === r.key && finished(t) && (!caseId || t.case.id === caseId)).sort((a, b) => b.createdAtMs - a.createdAtMs);
  const remove = async (list: Trial[], what: string) => { if (await confirmDialog({ title: '删除成绩', message: `删除${what}的 ${list.length} 份成绩？剪好的草稿和投票也会一起删除，不可恢复。`, danger: true, confirm: '删除' })) await removeTrials(list.map((t) => t.id)).catch((e: unknown) => toast.error(problemText(e))); };
  /** 同样的 Agent、模型、编辑方式，往前最近的一个版本。并行的分支不算 */
  const previous = (i: number) => rows.slice(i + 1).find((r) => isEarlier(r.contender, rows[i]!.contender, versions));
  /** 有上一版的成绩就直接并排，否则只看这一份 */
  const open = (r: ScoreRow, before: ScoreRow | undefined, caseId: string) => go('view', ...[r, before].flatMap((x) => (x && of(x, caseId).find((t) => t.state !== 'interrupted')?.id) ?? []));
  if (!rows.length && !picked) return <div className={css.nothing}><Trophy size={34} strokeWidth={1.2} /><h2>还没有成绩</h2><p>做过的每次对比都会记在这里：一行是一个选手，一列是一道题。Agent 改版之后再跑同样的题，就能看出哪几题变好、哪几题退步。</p><Button variant="primary" onClick={() => go()}>去做第一次对比</Button></div>;
  return (
    <div className={css.board}>
      <div className={css.boardBar}>
        <div className={css.chips} role="group" aria-label="题目类别"><button type="button" aria-pressed={!group} onClick={() => setPicked(null)}>全部题目</button>{groups.map((g) => <button key={g} type="button" aria-pressed={group === g} onClick={() => setPicked(g)}>{CASE_GROUPS[g]}</button>)}</div>
        <span className={css.gap} /><small>点格子回看成片，有上一版的会并排显示。次数少时只供参考。</small>
      </div>
      <div className={css.table} tabIndex={0} role="region" aria-label="成绩单">
        <table>
          <thead><tr><th scope="col">选手</th><th scope="col">合计</th>{columns.map((c) => <th key={c.id} scope="col" title={c.prompt}>{c.title}<small>{CASE_GROUPS[c.group]}</small></th>)}</tr></thead>
          <tbody>
            {rows.map((r, i) => {
              const before = previous(i), label = contenderLabel(r.contender), same = versions.filter((v) => v.commit === r.contender.commit), date = same.find((v) => v.id !== 'current') ?? same[0];
              return (
                <tr key={r.key}>
                  <th scope="row"><div><b title={label}>{label}</b><MenuButton placement="bottom-end" items={() => [{ label: '删除这位选手的成绩', icon: Trash2, danger: true, onSelect: () => void remove(of(r), `「${label}」`) }]}>{({ ref, toggle }) => <span ref={ref as React.RefObject<never>}><IconButton size="s" icon={Ellipsis} label={`${label} 的更多操作`} onClick={toggle} /></span>}</MenuButton></div>
                    <small title={date?.title}>{r.contender.name ? `${r.contender.versionLabel} · ` : ''}{date && !r.contender.changes ? date.title : `${r.contender.changes && '有未提交的修改 · '}${formatDay(of(r)[0]!.createdAtMs)}`}</small></th>
                  <td><Total score={r.total} /></td>
                  {columns.map((c) => { const s = r.cells[c.id]; return <td key={c.id}>{s ? <button type="button" className={css.cell} aria-label={`${label}，${c.title}：${describe(s)}。回看成片`} onClick={() => open(r, before, c.id)}><Cell score={s} before={before?.cells[c.id]} /></button> : <span className={css.never} aria-label="没做过">—</span>}</td>; })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className={css.legend}><span><b>2/3</b> 核对通过 2 次，共核对 3 次</span><span><b>胜 平 负</b> 你投票的结果</span><span><ArrowUp size={12} data-up />比同一设置的上一版通过得更多</span><span><ArrowDown size={12} data-down />更少</span></p>
    </div>
  );
}
const votesText = (s: Score): string | null => (s.wins + s.ties + s.losses ? `胜 ${s.wins} 平 ${s.ties} 负 ${s.losses}` : null);
const describe = (s: Score): string => [s.checked ? `核对 ${s.checked} 次，通过 ${s.passed} 次` : `跑了 ${s.runs} 次`, votesText(s)].filter(Boolean).join('，');
function Cell({ score: s, before }: { score: Score; before: Score | undefined }) {
  const change = s.checked && before?.checked ? s.passed / s.checked - before.passed / before.checked : 0, hint = before && change ? `上一版 ${before.passed}/${before.checked}` : undefined;
  return <>{s.checked > 0 ? <b data-rate={s.passed === s.checked ? 'all' : s.passed ? 'some' : 'none'} title={hint}>{s.passed}/{s.checked}{change > 0 ? <ArrowUp size={12} data-up aria-label={`${hint}，变好`} /> : change < 0 && <ArrowDown size={12} data-down aria-label={`${hint}，退步`} />}</b> : <b>跑了 {s.runs} 次</b>}<small>{votesText(s) ?? (s.checked ? '' : '还没投票')}</small></>;
}
function Total({ score: s }: { score: Score }) {
  const judged = s.wins + s.ties + s.losses;
  return (
    <dl className={css.sum}>
      <div><dt>通过</dt><dd>{s.checked ? `${s.passed}/${s.checked}` : '—'}</dd></div>
      <div title="投票中胜出的比例，差不多算在总数里"><dt>胜率</dt><dd>{judged ? <>{Math.round((s.wins / judged) * 100)}%<small>（{judged} 票）</small></> : '—'}</dd></div>
      <div><dt>平均用时</dt><dd>{formatSpan(s.avgSeconds)}</dd></div>
      <div><dt>平均 token</dt><dd>{formatCount(s.avgTokens)}</dd></div>
      <div><dt>平均费用</dt><dd>{formatCost(s.avgCost)}</dd></div>
      <div><dt>次数</dt><dd>{s.runs}</dd></div>
    </dl>
  );
}
