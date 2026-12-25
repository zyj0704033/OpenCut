import { ChevronRight, Swords } from 'lucide-react';
import { useEffect, useState } from 'react';
import { openArena } from '@/app/projects.ts';
import { useEditor } from '@/store';
import { Button, Spinner, toast } from '@/ui';
import { arenaStore, contenderLabel, createCase, loadArena } from '../store.ts';
import type { Round } from '../types.ts';
import { problemText } from './bits.tsx';
import { CaseFields, EMPTY_CASE, caseFields, type CaseText } from './case-form.tsx';
import { finished, formatDay, groupsOf, pairsOf, pendingPairs, voteOf } from './lib.ts';
import { setupStore } from './setup.ts';
import css from './arena.module.css';

/** AI 面板里的「评测」：拿当前草稿快速发起，看最近几次结果 */
export function ArenaTab() {
  const [value, setValue] = useState<CaseText>(EMPTY_CASE), [busy, setBusy] = useState(false), id = useEditor((s) => s.draft.id), empty = useEditor((s) => !s.draft.tracks.some((t) => t.clips.length));
  const ready = arenaStore((s) => s.ready), rounds = arenaStore((s) => s.rounds), trials = arenaStore((s) => s.trials);
  useEffect(() => { void loadArena(); }, []);
  const start = async () => {
    setBusy(true);
    try { const c = await createCase({ ...caseFields(value), draftId: id }); setupStore.setState({ caseIds: [c.id] }); await openArena(`new/${c.id}`); } catch (e) { toast.error(problemText(e)); } finally { setBusy(false); }
  };
  const recent = rounds.map((r) => ({ round: r, list: trials.filter((t) => t.roundId === r.id) })).filter((r) => r.list.length).sort((a, b) => b.round.createdAtMs - a.round.createdAtMs).slice(0, 4);
  return (
    <div className={css.tab}>
      <section>
        <h3>用这份草稿比一比</h3>
        <p>让两个 Agent、两种模型或新旧两个版本，各自剪一遍同一份草稿，再并排看谁更好。原草稿不会被改动。</p>
        {empty ? <p className={css.note}>先往时间线上放些素材，再来对比。</p> : <div className={css.form}><CaseFields compact value={value} onChange={setValue} /><Button variant="primary" block disabled={busy || !value.prompt.trim()} onClick={() => void start()}>{busy ? '正在保存…' : '下一步：选选手'}</Button></div>}
      </section>
      <section>
        <h3>最近的对比</h3>
        {!ready ? <Spinner /> : !recent.length ? <p>还没有。也可以直接用准备好的题目来测。</p> : recent.map(({ round, list }) => (
          <button key={round.id} type="button" className={css.recent} onClick={() => void openArena(`round/${round.id}`)}>
            <b>{[...new Set(list.map((t) => t.case.title))].join('、')}</b><span>{outcome(round)}</span><small>{formatDay(round.createdAtMs)}</small><ChevronRight size={13} />
          </button>
        ))}
        <Button block icon={Swords} onClick={() => void openArena()}>打开完整评测</Button>
      </section>
    </div>
  );
}
/** 盲评没投完时不透露结果 */
function outcome(round: Round): string {
  const { votes, trials } = arenaStore.getState(), groups = groupsOf(round, trials), list = groups.flatMap((g) => g.trials), left = list.filter((t) => !finished(t)).length;
  if (left) return `正在进行，还剩 ${left} 次`;
  const pairs = groups.flatMap((g) => pairsOf(g.trials.filter((t) => t.state === 'done'))), pending = groups.flatMap((g) => pendingPairs(g.trials, votes)).length, voted = pairs.flatMap(([a, b]) => voteOf(votes, a.id, b.id) ?? []);
  if (!pairs.length) return list.some((t) => t.state === 'done') ? '剪完了' : '没有完成';
  if (pending) return voted.length ? `投了 ${voted.length}/${pairs.length} 组` : '等你投票';
  const wins = new Map<string, number>();
  for (const v of voted) { const t = list.find((x) => x.id === v.winner); if (t) { const n = contenderLabel(t.contender); wins.set(n, (wins.get(n) ?? 0) + 1); } }
  return wins.size ? [...wins].sort((a, b) => b[1] - a[1]).map(([n, k]) => `${n} 胜 ${k}`).join('，') : '不分胜负';
}
