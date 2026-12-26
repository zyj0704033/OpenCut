import type { Draft } from '@opencut/core';
import { Check, TriangleAlert, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { UNCHANGED, compareDrafts } from '../stats.ts';
import { arenaStore, contenderLabel, loadDraft } from '../store.ts';
import type { Trial } from '../types.ts';
import { clearlyLeast, codeNote, formatCost, formatCount, formatSpan, tokensOf } from './lib.ts';
import css from './arena.module.css';

/** 成片相对原片的变化。草稿读不到时为 null */
function useChanges(trials: readonly Trial[]): Record<string, string> {
  const [out, setOut] = useState<Record<string, string>>({}), key = trials.map((t) => `${t.id}:${t.state}`).join();
  useEffect(() => {
    let live = true;
    const sources = new Map<string, Promise<Draft>>();
    for (const t of trials) {
      const source = sources.get(t.sourceDraftId) ?? loadDraft(t.sourceDraftId);
      sources.set(t.sourceDraftId, source);
      Promise.all([source, loadDraft(t.id)]).then(([a, b]) => { if (live) setOut((s) => ({ ...s, [t.id]: compareDrafts(a, b).text })); }, () => undefined);
    }
    return () => { live = false; };
  }, [key]);
  return out;
}

/** 客观数据对照。差两成以上才标出哪边更好，取不到的显示「—」 */
export function Metrics({ columns }: { columns: { trial: Trial; name: string }[] }) {
  const trials = columns.map((c) => c.trial), changes = useChanges(trials), versions = arenaStore((s) => s.versions);
  // 没做完、没做对、什么都没改的不参与比较：半途而废当然更快更省
  const fair = (t: Trial) => t.state === 'done' && !t.problems?.length && changes[t.id] !== undefined && changes[t.id] !== UNCHANGED;
  const row = (label: string, read: (t: Trial) => number | null, format: (n: number | null) => string, hint?: string) => {
    const values = trials.map(read), best = clearlyLeast(values.map((v, i) => (fair(trials[i]!) ? v : null)));
    return <tr key={label}><th scope="row" title={hint}>{label}</th>{values.map((v, i) => <td key={trials[i]!.id} data-best={best?.index === i || undefined}>{format(v)}{best?.index === i && <em>{best.less >= 1 ? '更好' : `少 ${Math.round(best.less * 100)}%`}</em>}</td>)}</tr>;
  };
  const plain = (label: string, cell: (t: Trial) => ReactNode) => <tr key={label} data-text><th scope="row">{label}</th>{trials.map((t) => <td key={t.id}>{cell(t)}</td>)}</tr>;
  return (
    <section className={css.metrics} aria-label="数据对照">
      <table>
        <thead><tr><th scope="col">数据</th>{columns.map((c) => <th key={c.trial.id} scope="col">{columns.length > 1 && <i>{c.name}</i>}{contenderLabel(c.trial.contender)}<small>{codeNote(c.trial.contender, versions)}</small></th>)}</tr></thead>
        <tbody>
          {trials.some((t) => t.case.checkable) && plain('核对结果', (t) => (t.problems === null ? '—' : t.problems.length === 0 ? <span className={css.pass}><Check size={13} />通过</span> : <div className={css.fail}><span><X size={13} />{t.problems.length} 处不对</span><ul>{t.problems.map((p) => <li key={p}>{p}</li>)}</ul></div>))}
          {/* 手动运行按收到的操作计时，一次操作也没有就无从得知 */}
          {row('用时', (t) => (t.metrics && (t.mode === 'auto' || t.metrics.calls) ? t.metrics.seconds : null), formatSpan)}
          {row('操作次数', (t) => t.metrics?.calls ?? null, formatCount, 'Agent 调用工具的次数')}
          {row('出错次数', (t) => t.metrics?.errors ?? null, formatCount, 'Agent 的操作被拒绝或失败的次数')}
          {row('token', tokensOf, formatCount, '输入与输出合计')}
          {row('费用', (t) => t.metrics?.cost ?? null, formatCost, '按官方价格折合成美元；使用订阅时不另外收费')}
          {plain('成片变化', (t) => changes[t.id] ?? '—')}
          {plain('实际模型', (t) => t.metrics?.model ?? '—')}
          {trials.some((t) => t.metrics?.summary) && plain('它最后说', (t) => (t.metrics?.summary ? <p className={css.said}>{t.metrics.summary}</p> : '—'))}
          {trials.some((t) => t.log.length) && plain('过程', (t) => (t.log.length ? <details className={css.log}><summary>{t.log.length} 条</summary><ol tabIndex={0}>{t.log.map((l, i) => <li key={i} data-kind={l.kind}>{l.kind === 'error' && <TriangleAlert size={12} aria-label="出错" />}{l.text}</li>)}</ol></details> : '—'))}
        </tbody>
      </table>
    </section>
  );
}
