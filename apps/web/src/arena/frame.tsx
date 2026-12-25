import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createFrame, frameReady, movable, placeFrame, poolStore, type FrameWindow } from './pool.ts';
import { groupState, planSync, type SyncState } from './sync.ts';

export interface FrameApi {
  seek(ms: number): void;
  play(): void; pause(): void;
  setMuted(muted: boolean): void;
  /** all 为画面加时间线，picture 只有画面 */
  setView(view: 'all' | 'picture'): void;
  timeMs(): number; durationMs(): number; playing(): boolean;
  /** 时间、时长或播放状态变化时调用，播放中每帧一次 */
  subscribe(listener: () => void): () => void;
}
function apiOf(w: FrameWindow): FrameApi {
  const { stores: { playback, app }, services } = w.opencut, player = services().media.player;
  return {
    seek: (ms) => { void player.seek(ms); }, play: () => player.play(), pause: () => player.pause(),
    setMuted: (muted) => playback.setState({ muted }), setView: (view) => app.setState({ pictureOnly: view === 'picture' }),
    timeMs: () => playback.getState().timeMs, durationMs: () => playback.getState().durationMs, playing: () => playback.getState().playing,
    subscribe: (listener) => playback.subscribe(listener),
  };
}

/**
 * 一份评测草稿的画面与时间线。正在比赛的显示实时情况，其余只供回看；都不接受手动编辑。
 * 每个都占用一套解码与渲染资源，不看时要卸载，同时最多约 4 个。默认静音。
 * onReady 在可以播放时调用；比赛结束后会换成回看用的画面，届时再调用一次。
 */
export function TrialFrame({ draftId, title, onReady }: { draftId: string; title: string; onReady?(api: FrameApi): void }) {
  const host = useRef<HTMLDivElement>(null), live = poolStore((s) => s.frames[draftId]), fixed = Boolean(live) && !movable, ready = useRef(onReady);
  const [problem, setProblem] = useState<string | null>(null);
  ready.current = onReady;
  // 用布局阶段的清理：此时容器还在页面里，正在比赛的 iframe 才能原样挪走
  useLayoutEffect(() => {
    if (fixed) return undefined;
    const box = host.current!, el = live ?? createFrame(draftId, 'view');
    let current = true;
    el.title = title;
    const leave = live ? placeFrame(live, box) : (box.append(el), () => el.remove());
    setProblem(null);
    frameReady(el, draftId, Boolean(live)).then((w) => {
      if (!current) return;
      const api = apiOf(w);
      api.setMuted(true);
      ready.current?.(api);
    }, (e: Error) => { if (current) setProblem(e.message); });
    return () => { current = false; leave(); };
  }, [draftId, live, title]);
  if (fixed) return <div className="ui-empty" style={{ height: '100%' }}>正在后台剪，剪完就能看</div>;
  return <div style={{ position: 'relative', width: '100%', height: '100%' }}><div ref={host} style={{ height: '100%' }} />{problem && <div className="ui-empty" role="alert" style={{ position: 'absolute', inset: 0, background: 'var(--bg-panel)' }}>{problem}</div>}</div>;
}

const CHECK_MS = 250;
/** 几个画面一起播放：时间以正在听的那个为准，它播完后跟随还在播的；短的停在末帧。frames 按显示顺序给出已就绪的画面 */
export function usePlaybackSync(frames: readonly FrameApi[]) {
  const [listening, setListening] = useState(0), [state, setState] = useState<SyncState>({ playing: false, timeMs: 0, durationMs: 0 });
  const index = Math.min(listening, Math.max(0, frames.length - 1));
  // 调用方每次渲染都可能给新数组，内容没变就沿用
  const kept = useRef(frames);
  if (kept.current.length !== frames.length || kept.current.some((f, i) => f !== frames[i])) kept.current = frames;
  const list = kept.current;

  useEffect(() => { list.forEach((f, i) => f.setMuted(i !== index)); }, [list, index]);
  useEffect(() => {
    const read = () => list.map((f) => ({ timeMs: f.timeMs(), durationMs: f.durationMs(), playing: f.playing() }));
    const show = () => setState((old) => { const next = groupState(read(), index); return old.playing === next.playing && old.timeMs === next.timeMs && old.durationMs === next.durationMs ? old : next; });
    let frame = 0;
    // 几个画面各自更新，合并成每帧一次
    const later = () => { frame ||= requestAnimationFrame(() => { frame = 0; show(); }); };
    show();
    const stops = list.map((f) => f.subscribe(later)), corrected = new Map<number, number>();
    const timer = setInterval(() => { for (const { index: i, timeMs } of planSync(read(), index, corrected, performance.now())) list[i]!.seek(timeMs); }, CHECK_MS);
    return () => { cancelAnimationFrame(frame); clearInterval(timer); stops.forEach((s) => s()); };
  }, [list, index]);

  const seek = useCallback((ms: number) => { for (const f of list) f.seek(Math.min(ms, f.durationMs())); }, [list]);
  const toggle = useCallback(() => {
    const read = (playing: (f: FrameApi) => boolean) => groupState(list.map((f) => ({ timeMs: f.timeMs(), durationMs: f.durationMs(), playing: playing(f) })), index);
    if (list.some((f) => f.playing())) {
      // 各自停下会差一点，再对齐到正在听的那一刻，看到的才是同一处
      const at = read((f) => f.playing()).timeMs;
      for (const f of list) { f.pause(); f.seek(Math.min(at, f.durationMs())); }
      return;
    }
    const { timeMs, durationMs } = read(() => false), from = timeMs >= durationMs - 50 ? 0 : timeMs;
    for (const f of list) { f.seek(Math.min(from, f.durationMs())); if (from < f.durationMs()) f.play(); }
  }, [list, index]);
  return useMemo(() => ({ ...state, listening: index, toggle, seek, listenTo: setListening }), [state, index, toggle, seek]);
}
