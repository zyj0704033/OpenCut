import { ArrowLeft, Check, Eye, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { findClip, clipEnd } from '@opencut/core';
import { seekTimeline } from '@/app/seek.ts';
import { cancelPreview, dispatchAll, editorStore, playbackStore, preview, useEditor } from '@/store';
import { Button, Checkbox, Empty, IconButton, toast } from '@/ui';
import { Notice, soundSegments, toTimeline, type FeatureContext } from '../features/common.ts';
import { speechCuts, speechTokens } from '../features/speech.ts';
import { runJob, type JobContext } from '../jobs.ts';
import type { MarkKind, SpeechToken } from '../lib/speech-edit.ts';
import { aiSettings } from '../settings.ts';
import { InlineJob } from './job-indicator.tsx';
import { openPanel, panelStore } from './panel-store.ts';
import css from './ai.module.css';

export function openSpeechEditor(clipId: string): void { panelStore.setState({ speechClip: clipId }); openPanel('tools'); }
const MARKS: { kind: MarkKind; label: string }[] = [{ kind: 'filler', label: '语气词' }, { kind: 'repeat', label: '重复' }, { kind: 'pause', label: '停顿' }];
const TITLE = '识别文稿';

/** 文稿剪辑：在文字上划掉不要的部分，对应的声音和画面一起剪掉 */
export function SpeechEditor({ clipId }: { clipId: string }) {
  const draft = useEditor((s) => s.committed), sequenceId = useEditor((s) => s.sequenceId), previewing = useEditor((s) => s.previewing);
  const found = findClip(draft, clipId), clip = found?.clip;
  const [tokens, setTokens] = useState<SpeechToken[] | null>(null), [removed, setRemoved] = useState<ReadonlySet<number>>(new Set()), [heard, setHeard] = useState(''), [problem, setProblem] = useState<string | null>(null), [reused, setReused] = useState(false), [listen, setListen] = useState(0);
  const [current, setCurrent] = useState(-1), drag = useRef<{ from: number; to: number } | null>(null), [range, setRange] = useState<{ from: number; to: number } | null>(null);
  const context = useMemo((): FeatureContext => ({ draft, sequenceId, job: { signal: new AbortController().signal, update: () => undefined, worker: () => () => undefined } satisfies JobContext }), [draft, sequenceId]);

  useEffect(() => {
    const abort = new AbortController();
    setTokens(null); setProblem(null); setHeard(''); setReused(false);
    const { committed, sequenceId: id } = editorStore.getState();
    void runJob(TITLE, async (job) => {
      try { return await speechTokens({ draft: committed, sequenceId: id, job }, clipId, { model: aiSettings.getState().asrModel, language: null, reuse: listen === 0, onReused: () => setReused(true), onPartial: setHeard }); } catch (e) { if (e instanceof Notice) { setProblem(e.message); return null; } throw e; }
    }, { signal: abort.signal }).then((t) => { if (abort.signal.aborted) return; if (t) { setTokens(t); setRemoved(new Set()); } else setProblem((p) => p ?? '没有完成识别'); });
    return () => { abort.abort(); if (editorStore.getState().previewing) cancelPreview(); };
  }, [clipId, listen]);

  const segment = useMemo(() => (clip ? soundSegments(context, [clipId])[0] : undefined), [clip, clipId, context]);
  useEffect(() => {
    if (!tokens || !segment) return undefined;
    const starts = tokens.map((t) => toTimeline(segment, t.startMs));
    return playbackStore.subscribe(({ timeMs }) => { if (editorStore.getState().previewing) return; let i = -1; for (let k = 0; k < starts.length && starts[k]! <= timeMs + 1; k++) i = k; setCurrent(timeMs > clipEnd(clip!) ? -1 : i); });
  }, [tokens, segment, clip]);

  const cuts = useMemo(() => (tokens && clip && segment ? speechCuts(context, clipId, tokens, removed) : null), [tokens, removed, context, clip, clipId, segment]);
  const back = () => panelStore.setState({ speechClip: null });
  if (!clip) return <div className={css.speech}><Head back={back} /><Empty>片段已不存在</Empty></div>;

  const toggle = (ids: number[], on: boolean) => { if (previewing) cancelPreview(); const next = new Set(removed); for (const i of ids) if (on) next.add(i); else next.delete(i); setRemoved(next); };
  const finish = () => {
    const d = drag.current;
    drag.current = null; setRange(null);
    if (!d || !tokens) return;
    const [a, b] = [Math.min(d.from, d.to), Math.max(d.from, d.to)], ids = Array.from({ length: b - a + 1 }, (_, i) => a + i);
    toggle(ids, !ids.every((i) => removed.has(i)));
    if (segment) void seekTimeline(Math.round(toTimeline(segment, tokens[a]!.startMs)));
  };
  const inRange = (i: number) => range && i >= Math.min(range.from, range.to) && i <= Math.max(range.from, range.to);
  const total = cuts?.ranges.reduce((n, r) => n + r.endMs - r.startMs, 0) ?? 0;
  const apply = () => {
    if (!cuts) return;
    const r = dispatchAll([cuts.call], { label: '文稿剪辑' });
    if (r.ok) { toast.success(`已剪掉 ${cuts.ranges.length} 处，共 ${(total / 1000).toFixed(1)} 秒`); back(); }
  };
  return (
    <div className={css.speech}>
      <Head back={back} />
      {!tokens && (problem ? <Empty>{problem}</Empty> : <div className={css.speechWait}><InlineJob titles={[TITLE]} /><p>{heard || '正在听写，完成后点击或划过文字即可剪掉对应的画面'}</p></div>)}
      {tokens && !tokens.length && <Empty>没有听到说话内容</Empty>}
      {tokens && tokens.length > 0 && <>
        <div className={css.marks}>{MARKS.map(({ kind, label }) => {
          const ids = tokens.flatMap((t, i) => (t.mark === kind ? [i] : []));
          return <Checkbox key={kind} checked={ids.length > 0 && ids.every((i) => removed.has(i))} onChange={(on) => toggle(ids, on)}>{label} {ids.length}</Checkbox>;
        })}</div>
        <div className={css.script} role="group" aria-label="文稿" onPointerUp={finish} onPointerLeave={finish}
          onPointerDown={(e) => { const i = Number((e.target as HTMLElement).dataset.token ?? -1); if (i >= 0 && e.button === 0) { e.preventDefault(); drag.current = { from: i, to: i }; setRange(drag.current); } }}
          onPointerMove={(e) => { const i = Number((e.target as HTMLElement).dataset.token ?? -1); if (drag.current && i >= 0 && i !== drag.current.to) { drag.current = { ...drag.current, to: i }; setRange(drag.current); } }}>
          {tokens.map((t, i) => <span key={i} data-token={i} data-kind={t.kind} data-mark={t.mark ?? undefined} data-removed={removed.has(i) || undefined} data-current={i === current || undefined} data-range={inRange(i) || undefined}>{t.text}{t.kind === 'word' && /[A-Za-z0-9,.!?]$/.test(t.text) ? ' ' : ''}</span>)}
        </div>
        {reused && <p className={css.speechNote}>用的是已有的字幕文稿，嗯、啊这类语气词可能没有列出 <button type="button" onClick={() => setListen((n) => n + 1)}>重新听写</button></p>}
        <footer className={css.speechFoot}>
          <span>{cuts ? `将剪掉 ${cuts.ranges.length} 处，共 ${(total / 1000).toFixed(1)} 秒` : '点击或划过文字来删除，再点一次恢复'}</span>
          <div>
            <IconButton icon={RotateCcw} size="s" label="全部恢复" disabled={!removed.size} onClick={() => { if (previewing) cancelPreview(); setRemoved(new Set()); }} />
            <Button size="s" icon={Eye} disabled={!cuts} aria-pressed={previewing} onClick={() => { if (previewing) cancelPreview(); else if (cuts) preview([cuts.call]); }}>{previewing ? '看原片' : '预览'}</Button>
            <Button size="s" variant="primary" icon={Check} disabled={!cuts} onClick={apply}>剪掉</Button>
          </div>
        </footer>
      </>}
    </div>
  );
}
const Head = ({ back }: { back(): void }) => <header className={css.speechHead}><IconButton icon={ArrowLeft} size="s" label="返回" onClick={back} /><h3>文稿剪辑</h3></header>;
