import { ArrowRight, Check, CircleAlert, CircleSlash, Equal, EyeOff, FileCheck2, Film, Pause, Play, RotateCw, Swords, ThumbsUp, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatTimecode } from '@opencut/core';
import { openProject } from '@/app/projects.ts';
import { isTyping } from '@/app/shortcuts.ts';
import { Button, Checkbox, IconButton, Input, Segmented, Select, Slider, Spinner, Switch, confirmDialog, toast } from '@/ui';
import type { LaunchInfo } from '../../../../../packages/cli/src/arena/protocol.ts';
import { TrialFrame, usePlaybackSync, type FrameApi } from '../frame.tsx';
import { cancelRound, cancelTrial, finishManual, launchInfo, rerunTrial, startRound } from '../runner.ts';
import { addVote, adoptTrial, arenaStore, contenderLabel, removeTrials } from '../store.ts';
import type { Round, Trial, Vote } from '../types.ts';
import { CopyBox, problemText } from './bits.tsx';
import { NAMES, codeNote, finished, formatDay, groupKey, groupsOf, pairsOf, progressOf, shuffled, voteId, voteOf, type Progress } from './lib.ts';
import { Metrics } from './metrics.tsx';
import { go } from './route.ts';
import css from './arena.module.css';

/** 界面上的一栏：name 为 A、B……，盲评时 trial 的身份不显示 */
interface Column { trial: Trial; name: string }
const usable = (t: Trial) => t.state === 'done';

export function RoundView({ roundId, caseId, attempt }: { roundId: string | null; caseId: string | null; attempt: number }) {
  const rounds = arenaStore((s) => s.rounds), trials = arenaStore((s) => s.trials), votes = arenaStore((s) => s.votes);
  const list = useMemo(() => [...rounds].filter((r) => trials.some((t) => t.roundId === r.id)).sort((a, b) => b.createdAtMs - a.createdAtMs), [rounds, trials]);
  const round = roundId ? list.find((r) => r.id === roundId) : list[0];
  if (!round) return <Nothing text={roundId && list.length ? '这一轮的成绩已经删除' : '还没有做过对比'} />;
  const groups = groupsOf(round, trials).map((g) => ({ ...g, progress: progressOf(g.trials, votes) })), ids = [...new Set(groups.map((g) => g.caseId))], running = trials.filter((t) => t.roundId === round.id && !finished(t));
  const current = caseId && ids.includes(caseId) ? caseId : ids[0]!, ofCase = groups.filter((g) => g.caseId === current), shown = ofCase.find((g) => g.attempt === attempt) ?? ofCase[0]!, at = shown.attempt, i = groups.indexOf(shown);
  const next = [...groups.slice(i + 1), ...groups.slice(0, i)].find((g) => g.progress === 'vote');
  return (
    <div className={css.compare}>
      <div className={css.roundBar}>
        <div className={css.roundPick}><Select label="选择哪一轮" value={round.id} options={list.slice(0, 40).map((r) => ({ value: r.id, label: roundTitle(r, trials) }))} onChange={(id) => go('round', id)} /></div>
        {ids.length > 1 && <nav className={css.cases} aria-label="这一轮的题目">{ids.map((id) => { const of = groups.filter((g) => g.caseId === id); return <button key={id} type="button" aria-current={id === current || undefined} onClick={() => go('round', round.id, id)}><State list={of.map((g) => g.progress)} />{of[0]!.trials[0]!.case.title}</button>; })}</nav>}
        {ofCase.length > 1 && <Segmented label="第几次" value={String(at)} options={ofCase.map((g) => ({ value: String(g.attempt), label: `第 ${g.attempt} 次${g.progress === 'voted' ? ' ✓' : g.progress === 'vote' ? ' •' : ''}` }))} onChange={(n) => go('round', round.id, current, n)} />}
        <span className={css.gap} />
        {running.length > 0 && <><span className={css.muted}><Spinner />还剩 {running.length} 次</span><Button size="s" variant="danger" onClick={() => void confirmDialog({ title: '停止这一轮', message: '正在剪的会停下，还没开始的不再运行。已经完成的保留。', danger: true, confirm: '停止' }).then((ok) => { if (ok) cancelRound(round.id); })}>全部停止</Button></>}
      </div>
      <Match key={`${round.id}/${current}/${at}`} trials={shown.trials} own={shown.trials.filter((t) => t.roundId === round.id)} blindable {...(next ? { onNext: () => go('round', round.id, next.caseId, next.attempt) } : {})} />
    </div>
  );
}
const roundTitle = (r: Round, trials: readonly Trial[]): string => {
  const mine = trials.filter((t) => t.roundId === r.id), cases = new Set(mine.map((t) => t.case.id)).size;
  return `${formatDay(r.createdAtMs)} · ${cases > 1 ? `${cases} 道题` : mine[0]!.case.title}`;
};
/** 一道题的几组里最需要留意的状态 */
function State({ list }: { list: Progress[] }) {
  if (list.includes('running')) return <Spinner />;
  if (list.includes('waiting')) return <i className={css.dot} />;
  if (list.includes('vote')) return <i className={css.dot} data-vote role="img" aria-label="还没投票" />;
  return list.includes('voted') ? <Check size={13} aria-label="已投票" /> : <CircleAlert size={13} aria-label="没有可以比的" />;
}

/** 从成绩单回看：可以再挑同一题的另一份成绩来比，不必重跑旧版本 */
export function PickedView({ ids }: { ids: string[] }) {
  const trials = arenaStore((s) => s.trials), shown = ids.flatMap((id) => trials.find((t) => t.id === id) ?? []), first = shown[0];
  if (!first) return <Nothing text="这份成绩已经删除" />;
  const options = trials.filter((t) => t.case.id === first.case.id && finished(t)).sort((a, b) => b.createdAtMs - a.createdAtMs).map((t) => ({ value: t.id, label: `${contenderLabel(t.contender)}${t.contender.name ? `（${t.contender.versionLabel}）` : ''} · ${formatDay(t.createdAtMs)}` }));
  const second = shown[1]?.id ?? '';
  return (
    <div className={css.compare}>
      <div className={css.roundBar}>
        <div className={css.pick}><Select label="左边的成绩" value={first.id} options={options.filter((o) => o.value !== second)} onChange={(id) => go('view', ...[id, second].filter(Boolean))} /></div>
        <span className={css.muted}>对比</span>
        <div className={css.pick}><Select label="右边的成绩" value={second} options={[{ value: '', label: '选一份同题的成绩来比' }, ...options.filter((o) => o.value !== first.id)]} onChange={(id) => go('view', ...[first.id, id].filter(Boolean))} /></div>
      </div>
      <Match key={groupKey(shown)} trials={shown} />
    </div>
  );
}

function Nothing({ text }: { text: string }) {
  return <div className={css.nothing}><Swords size={34} strokeWidth={1.2} /><h2>{text}</h2><p>选几道题目，再选两位选手，就能并排看它们剪得怎么样。</p><Button variant="primary" onClick={() => go()}>新建对比</Button></div>;
}

const peeked = new Set<string>();
/** 同一道题的几份成绩并排 */
function Match({ trials, own = trials, blindable, onNext }: { trials: Trial[]; /** 其中属于这一轮的；其余是拿来对照的旧成绩 */ own?: Trial[]; blindable?: boolean; /** 去下一组还没投票的 */ onNext?(): void }) {
  const votes = arenaStore((s) => s.votes), key = groupKey(trials), [blindOn, setBlindOn] = useState(!peeked.has(key)), [pair, setPair] = useState<[string, string] | null>(null);
  const [picture, setPicture] = useState(false), [original, setOriginal] = useState(false), [apis, setApis] = useState<Record<string, FrameApi>>({});
  const good = trials.filter(usable), pairs = pairsOf(good.map((t) => t.id)), pending = pairs.filter(([a, b]) => !voteOf(votes, a, b)), done = trials.every(finished);
  // 手动运行时要知道该运行谁；有人没剪完就没有悬念可留
  const canBlind = Boolean(blindable) && trials.length > 1 && !trials.some((t) => (t.mode === 'manual' && !finished(t)) || t.state === 'failed' || t.state === 'interrupted');
  const judged = done && pairs.length > 0 && !pending.length, blind = canBlind && blindOn && !judged;
  // 揭晓前后次序不变，免得左右互换
  const columns: Column[] = (canBlind ? shuffled(trials) : trials).map((trial, i) => ({ trial, name: NAMES[i] ?? String(i + 1) }));
  // 三位以上时两两看，先看还没投票的一组；三位都投完后一起看
  const order = pairsOf(columns.filter((c) => usable(c.trial)).map((c) => c.trial.id)), focus = pair ?? order.find(([a, b]) => !voteOf(votes, a, b)) ?? (good.length > 3 ? order[0] : undefined);
  const active = done && good.length > 2 && focus ? columns.filter((c) => focus.includes(c.trial.id)) : columns;
  // 画面很占资源，同时最多显示四个，正在剪的优先
  const started = active.filter((c) => c.trial.state !== 'waiting'), open = new Set([...started.filter((c) => !finished(c.trial)), ...started.filter((c) => finished(c.trial))].slice(0, original ? 3 : 4).map((c) => c.trial.id));
  const info = trials[0]!.case, frames = [...active.filter((c) => open.has(c.trial.id)).map((c) => c.trial.id), ...(original ? [trials[0]!.sourceDraftId] : [])];
  const ready = useCallback((id: string, api: FrameApi) => setApis((s) => (s[id] === api ? s : { ...s, [id]: api })), []);
  const shownIds = frames.join('+'), list = useMemo(() => shownIds.split('+').flatMap((id) => apis[id] ?? []), [shownIds, apis]);
  useEffect(() => { for (const api of list) api.setView(picture ? 'picture' : 'all'); }, [list, picture]);
  // 只列出已经能播放的，次序与画面一致
  const names = frames.flatMap((id) => (apis[id] ? [columns.find((c) => c.trial.id === id)?.name ?? '原片'] : []));
  const judge = active.filter((c) => usable(c.trial)), anyRunning = active.some((c) => !finished(c.trial)), manual = active.some((c) => c.trial.mode === 'manual' && !finished(c.trial));
  return (
    <>
      <section className={css.brief}>
        <div><h2>{info.title}</h2><p>{info.prompt}</p></div>
        {info.focus.length > 0 && <ul aria-label="看点">{info.focus.map((f) => <li key={f}>{f}</li>)}</ul>}
        {canBlind && !judged && <label className={css.blind} data-on={blindOn || undefined}><EyeOff size={15} /><span><b>盲评</b><small>{blindOn ? '投完票再揭晓谁是谁' : '名称和数据都已显示'}</small></span><Switch label="盲评" checked={blindOn} onChange={(on) => { if (!on) peeked.add(key); setBlindOn(on); }} /></label>}
      </section>
      {done && good.length > 2 && <Pairs columns={columns} active={active} votes={votes} onPick={setPair} />}
      <div className={css.columns} data-many={frames.length > 2 || undefined} data-manual={manual || undefined}>
        {active.map((c) => <TrialColumn key={c.trial.id} column={c} blind={blind} solo={trials.length < 2} open={open.has(c.trial.id)} onReady={ready} />)}
        {original && <article className={css.column} aria-label="原片"><header><i data-original><Film size={13} /></i><b>原片</b><small>剪之前的样子</small></header><div className={css.frame}><TrialFrame draftId={trials[0]!.sourceDraftId} title="原片" onReady={(api) => ready(trials[0]!.sourceDraftId, api)} /></div></article>}
      </div>
      {!manual && <PlayBar frames={list} names={trials.length < 2 ? names.map((n) => (n === 'A' ? '成片' : n)) : names} disabled={anyRunning} picture={picture} onPicture={setPicture} original={original} onOriginal={setOriginal} />}
      {done && judge.length === 2 && <VoteBar key={judge.map((c) => c.trial.id).join()} pair={[judge[0]!, judge[1]!]} blind={blind} left={pending.length} vote={voteOf(votes, judge[0]!.trial.id, judge[1]!.trial.id)} fair={blind && !peeked.has(key)} onVoted={() => setPair(null)} {...(onNext && !pending.length ? { onNext } : {})} />}
      {active.some((c) => finished(c.trial)) && (blind ? done && <p className={css.sealed}><EyeOff size={14} />用时、费用、核对结果和过程会在投票后显示</p> : <Metrics columns={active.filter((c) => finished(c.trial))} />)}
      {done && <Actions trials={own} columns={columns} blind={blind} />}
    </>
  );
}

/** 三位以上时两两比较 */
function Pairs({ columns, active, votes, onPick }: { columns: Column[]; active: Column[]; votes: readonly Vote[]; onPick(p: [string, string]): void }) {
  const all = pairsOf(columns.filter((c) => usable(c.trial)));
  return (
    <nav className={css.pairs} aria-label="两两比较"><span>两两比较</span>
      {all.map(([a, b]) => { const voted = voteOf(votes, a.trial.id, b.trial.id), on = active.length === 2 && active.includes(a) && active.includes(b); return <button key={a.name + b.name} type="button" aria-current={on || undefined} onClick={() => onPick([a.trial.id, b.trial.id])}>{a.name} 对 {b.name}{voted && <Check size={12} aria-label="已投票" />}</button>; })}
      <small>{all.filter(([a, b]) => voteOf(votes, a.trial.id, b.trial.id)).length} / {all.length} 已投票</small>
    </nav>
  );
}

function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { if (!on) return undefined; setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [on]);
  return now;
}
const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const STATES: Record<Trial['state'], string> = { waiting: '排队中', running: '正在剪', done: '剪完了', failed: '没有完成', interrupted: '中断了' };

function TrialColumn({ column: { trial: t, name }, blind, solo, open, onReady }: { column: Column; blind: boolean; solo: boolean; /** 是否显示画面 */ open: boolean; onReady(id: string, api: FrameApi): void }) {
  const running = t.state === 'running', now = useNow(running), label = contenderLabel(t.contender), last = t.log.at(-1), online = arenaStore((s) => s.service === 'ok'), versions = arenaStore((s) => s.versions), note = codeNote(t.contender, versions), title = blind ? `作品 ${name}` : label;
  // 排队时间不算
  const began = useRef(0);
  if (running) began.current ||= Date.now();
  const started = Math.min(t.log[0]?.atMs ?? Infinity, began.current);
  return (
    <article className={css.column} aria-label={title}>
      <header>
        {!solo && <i>{name}</i>}<b title={blind ? undefined : label}>{title}</b>{!blind && <small title={note}>{note}</small>}
        <span className={css.gap} />
        <span className={css.state} data-state={t.state}>{running && <Spinner />}{STATES[t.state]}{running && !blind && <time>{clock(now - started)}</time>}</span>
        {(t.state === 'failed' || t.state === 'interrupted') && <Button size="s" icon={RotateCw} disabled={!online} onClick={() => void rerunTrial(t.id).catch((e: unknown) => toast.error(problemText(e)))}>重跑</Button>}
        {!finished(t) && !blind && <Button size="s" variant="ghost" onClick={() => cancelTrial(t.id)}>停止</Button>}
      </header>
      {running && t.mode === 'manual' && <Launch trial={t} />}
      <div className={css.frame}>
        {!open ? <div className={css.waiting}>{t.state === 'waiting' ? '前面的剪完就轮到它' : '全部剪完后再一起看'}</div> : <TrialFrame draftId={t.id} title={solo ? '成片' : `作品 ${name}`} onReady={(api) => onReady(t.id, api)} />}
      </div>
      {running && !blind && <p className={css.now} aria-live="polite" title={last?.text}>{last ? <><span data-kind={last.kind}>{last.kind === 'error' ? '遇到问题' : last.kind === 'say' ? '它说' : '刚刚'}</span>{last.text}</> : t.mode === 'manual' ? '还没有收到操作' : '正在启动…'}</p>}
      {t.error && !blind && <p className={css.failure} role="alert"><CircleAlert size={13} />{t.error}</p>}
    </article>
  );
}

function Launch({ trial }: { trial: Trial }) {
  const [info, setInfo] = useState<LaunchInfo | null>(null), [problem, setProblem] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { let live = true; launchInfo(trial).then((i) => { if (live) setInfo(i); }, (e: unknown) => { if (live) setProblem(problemText(e)); }); return () => { live = false; }; }, [trial.id]);
  return (
    <div className={css.launch}>
      {problem ? <p className={css.failure} role="alert"><CircleAlert size={13} />{problem}</p> : !info ? <Spinner /> : info.command ? <><p>1. 在终端里粘贴运行：</p><CopyBox label="命令" text={info.command} /></>
        : <><p>1. 在你的 Agent 里接入这个 MCP 服务：</p><CopyBox label="接入配置" text={JSON.stringify({ mcpServers: { opencut: info.mcp } }, null, 2)} /><p>2. 把这段话发给它：</p><CopyBox label="提示词" text={info.prompt} /></>}
      <div><p>{info?.command ? '2.' : '3.'} 等它说做完了：</p><Button variant="primary" size="s" icon={Check} disabled={busy} onClick={() => { setBusy(true); finishManual(trial.id); }}>剪完了</Button></div>
    </div>
  );
}

function PlayBar({ frames, names, disabled, picture, onPicture, original, onOriginal }: { frames: FrameApi[]; names: string[]; disabled: boolean; picture: boolean; onPicture(v: boolean): void; original: boolean; onOriginal(v: boolean): void }) {
  const { playing, timeMs, durationMs, toggle, seek, listenTo, listening } = usePlaybackSync(frames), off = disabled || !frames.length;
  // 换了画面就停下来，新来的对齐到同一时刻
  useEffect(() => { for (const f of frames) { f.pause(); f.seek(Math.min(keys.current.timeMs, f.durationMs())); } }, [frames]);
  const keys = useRef({ toggle, seek, timeMs, durationMs, off });
  keys.current = { toggle, seek, timeMs, durationMs, off };
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const k = keys.current, target = e.target as HTMLElement;
      if (k.off || e.ctrlKey || e.metaKey || e.altKey || isTyping(target) || document.querySelector('dialog[open], .ui-popover')) return;
      if (e.code === 'Space' && !target.closest('button, input, summary, a')) { e.preventDefault(); k.toggle(); }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !target.closest('[role=slider]')) { e.preventDefault(); k.seek(Math.max(0, Math.min(k.durationMs, k.timeMs + (e.key === 'ArrowLeft' ? -1000 : 1000)))); }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, []);
  return (
    // 用鼠标点过控件后交还焦点，接着按空格是播放而不是再点一次
    <div className={css.playbar} role="group" aria-label="同步播放" onClick={(e) => { if (e.detail) setTimeout(() => (document.activeElement as HTMLElement | null)?.blur()); }}>
      <IconButton icon={playing ? Pause : Play} label={playing ? '暂停' : '一起播放'} keys="空格" disabled={off} onClick={toggle} />
      <span className={css.time}>{formatTimecode(timeMs, 30).slice(0, 8)} / {formatTimecode(durationMs, 30).slice(0, 8)}</span>
      <Slider label="播放进度" value={Math.min(timeMs, durationMs)} min={0} max={Math.max(1, durationMs)} step={1} disabled={off} onPreview={seek} onCommit={seek} />
      {disabled ? <small>都剪完后可以一起播放</small> : <span className={css.listen}><span>听</span><Segmented label="听哪一边" value={String(listening)} options={names.map((n, i) => ({ value: String(i), label: n }))} onChange={(v) => listenTo(Number(v))} /></span>}
      <Checkbox checked={!picture} onChange={(v) => onPicture(!v)}>显示时间线</Checkbox>
      <Checkbox checked={original} onChange={onOriginal}>对照原片</Checkbox>
    </div>
  );
}

function VoteBar({ pair: [a, b], blind, fair, left, vote, onVoted, onNext }: { pair: [Column, Column]; blind: boolean; /** 投票前确实没看过身份 */ fair: boolean; left: number; vote: Vote | undefined; onVoted(): void; onNext?(): void }) {
  const [note, setNote] = useState(vote?.note ?? ''), [again, setAgain] = useState(false);
  const cast = (winner: string) => {
    void addVote({ id: voteId(a.trial.id, b.trial.id), caseId: a.trial.case.id, trialIds: [a.trial.id, b.trial.id], winner, blind: vote ? vote.blind && !again : fair, note: note.trim(), createdAtMs: Date.now() });
    setAgain(false); onVoted();
  };
  const who = (c: Column) => (blind ? `${c.name}` : `${c.name}（${contenderLabel(c.trial.contender)}）`);
  if (vote && !again) return (
    <section className={css.vote} data-done aria-label="投票结果" aria-live="polite">
      {vote.winner === 'tie' ? <Equal size={17} /> : vote.winner === 'neither' ? <CircleSlash size={17} /> : <ThumbsUp size={17} />}
      <p><b>{vote.winner === 'tie' ? '你觉得差不多' : vote.winner === 'neither' ? '你觉得都不行' : `你选了 ${who(vote.winner === a.trial.id ? a : b)}`}</b>{vote.note && <span>「{vote.note}」</span>}{blind && left > 0 && <span>还有 {left} 组没投，全部投完后揭晓</span>}</p>
      <Button size="s" variant="ghost" onClick={() => setAgain(true)}>改投</Button>
      {onNext && <Button variant="primary" icon={ArrowRight} onClick={onNext}>下一组</Button>}
    </section>
  );
  return (
    <section className={css.vote} aria-label="投票">
      <p><b>哪个更好？</b><span>按你自己的感觉选</span></p>
      <Button size="l" icon={ThumbsUp} onClick={() => cast(a.trial.id)}>{a.name} 更好</Button>
      <Button size="l" icon={Equal} onClick={() => cast('tie')}>差不多</Button>
      <Button size="l" icon={ThumbsUp} onClick={() => cast(b.trial.id)}>{b.name} 更好</Button>
      <Button size="l" variant="ghost" icon={CircleSlash} onClick={() => cast('neither')}>都不行</Button>
      <Input value={note} maxLength={200} aria-label="备注" placeholder="备注（可不填）：好在哪、差在哪" onChange={(e) => setNote(e.target.value)} />
    </section>
  );
}

function Actions({ trials, columns, blind }: { trials: Trial[]; columns: Column[]; blind: boolean }) {
  const contenders = arenaStore((s) => s.contenders), cases = arenaStore((s) => s.cases), service = arenaStore((s) => s.service), [busy, setBusy] = useState(false);
  const ids = [...new Set(trials.map((t) => t.contender.id))], first = trials[0]!, possible = ids.every((id) => contenders.some((c) => c.id === id)) && cases.some((c) => c.id === first.case.id);
  const adopt = async ({ trial: t, name }: Column) => { try { const id = await adoptTrial(t.id, blind ? `作品 ${name}` : undefined); toast.success('已存成草稿，可以接着剪', { action: { label: '打开', run: () => void openProject(id) }, durationMs: 10_000 }); } catch (e) { toast.error(problemText(e)); } };
  const again = async () => {
    if (first.mode === 'auto' && !(await confirmDialog({ title: '再来一次', message: `同一道题再跑 ${ids.length} 次，会消耗你自己的账号额度。这次的成绩会保留。`, confirm: '开始' }))) return;
    setBusy(true);
    try { go('round', (await startRound({ caseIds: [first.case.id], contenderIds: ids, attempts: 1, mode: first.mode })).id); } catch (e) { toast.error(problemText(e)); setBusy(false); }
  };
  const remove = async () => { if (await confirmDialog({ title: '删除成绩', message: `删除这 ${trials.length} 份成绩和剪好的草稿？投票也会一起删除，不可恢复。`, danger: true, confirm: '删除' })) await removeTrials(trials.map((t) => t.id)).then(() => go('board'), (e: unknown) => toast.error(problemText(e))); };
  return (
    <footer className={css.actions}>
      {columns.filter((c) => usable(c.trial)).map((c) => <Button key={c.name} icon={FileCheck2} onClick={() => void adopt(c)}>{columns.length > 1 ? `采用 ${c.name}` : '采用这一版'}</Button>)}
      <small>采用后存成普通草稿，可以接着剪</small><span className={css.gap} />
      {ids.length > 0 && <Button icon={RotateCw} disabled={busy || !possible || service !== 'ok'} onClick={() => void again()}>再来一次</Button>}
      {!blind && <Button variant="ghost" icon={Trash2} onClick={() => void remove()}>删除</Button>}
    </footer>
  );
}
