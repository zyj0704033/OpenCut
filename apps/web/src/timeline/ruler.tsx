import { alignToFrame, call, formatTimecode, type Marker } from '@opencut/core';
import { Flag, Palette, Trash2 } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { services } from '@/app/services.ts';
import { cancelPreview, commitPreview, currentSequence, dispatch, editorStore, playbackStore, preview, useEditor, useUi } from '@/store';
import { Button, Dialog, Field, Input, NumberField, TextArea, openContextMenu, openDialog } from '@/ui';
import { startScrub } from './controller.ts';
import { startDrag } from './drag.ts';
import { PAD, RULER_H, rulerScale, tickLabel, tickMs } from './geometry.ts';
import { pxPerMs, setBubble, setView, useViewWindow } from './view.ts';
import css from './timeline.module.css';

/** 刻度画在一张随窗口移动的画布上，无论多长的时间线都只画可见部分 */
const Ticks = memo(function Ticks({ px, fps, from, to }: { px: number; fps: number; from: number; to: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const left = Math.max(0, from), width = Math.max(1, to - left);
  useLayoutEffect(() => {
    const canvas = ref.current!, dpr = Math.min(3, window.devicePixelRatio || 1), styles = getComputedStyle(canvas);
    canvas.width = Math.round(width * dpr); canvas.height = RULER_H * dpr;
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.font = `10px ${styles.fontFamily}`; g.textBaseline = 'middle';
    const scale = rulerScale(px, fps), step = tickMs(scale, 1, fps) * px, text = styles.getPropertyValue('--text-3'), line = styles.getPropertyValue('--line-strong');
    for (let i = Math.max(0, Math.floor((left - PAD) / step) - 1); ; i++) {
      const x = PAD + tickMs(scale, i, fps) * px - left;
      if (x > width) break;
      g.fillStyle = line;
      g.fillRect(Math.round(x), RULER_H - 9, 1, 9);
      if (scale.parts > 1) for (let k = 1; k < scale.parts; k++) g.fillRect(Math.round(x + (k * step) / scale.parts), RULER_H - (k * 2 === scale.parts ? 6 : 4), 1, k * 2 === scale.parts ? 6 : 4);
      g.fillStyle = text;
      g.fillText(tickLabel(scale, i, fps), Math.round(x) + 5, 9);
    }
  }, [px, fps, left, width]);
  return <canvas ref={ref} className={css.ticks} style={{ left, width, height: RULER_H }} />;
});

export const Ruler = memo(function Ruler({ width }: { width: number }) {
  const px = useUi((s) => s.pxPerSecond) / 1000, fps = useEditor((s) => s.draft.canvas.fps), markers = useEditor((s) => currentSequence(s).markers);
  const { from, to } = useViewWindow();
  return (
    <div className={css.ruler} style={{ width }} data-testid="timeline-ruler" onPointerDown={startScrub}>
      <Ticks px={px} fps={fps} from={from} to={to} />
      {markers.map((m) => { const x = PAD + m.timeMs * px, w = m.durationMs * px; return x + w > from && x < to ? <MarkerFlag key={m.id} marker={m} x={x} width={w} /> : null; })}
    </div>
  );
});

function MarkerFlag({ marker, x, width }: { marker: Marker; x: number; width: number }) {
  const start = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    startDrag(e, {
      cursor: 'grabbing', autoScroll: 'x',
      onMove(p) {
        const timeMs = alignToFrame(Math.max(0, marker.timeMs + p.dx / pxPerMs()), editorStore.getState().draft.canvas.fps);
        preview([call('update_marker', { markerId: marker.id, timeMs })]);
        setView({ snapMs: timeMs });
        setBubble({ kind: 'info', clientX: p.clientX, title: `标记 ${formatTimecode(timeMs, editorStore.getState().draft.canvas.fps)}` });
      },
      onEnd() { commitPreview({ label: '移动标记' }); setView({ snapMs: null }); setBubble(null); },
      onCancel() { cancelPreview(); setView({ snapMs: null }); setBubble(null); },
      onClick: () => void services().media.player.seek(marker.timeMs),
    });
  };
  return (
    <div className={css.marker} data-marker={marker.id} role="button" aria-label={`标记 ${marker.name || formatTimecode(marker.timeMs, editorStore.getState().draft.canvas.fps)}`} title={[marker.name, marker.note].filter(Boolean).join('\n') || undefined}
      style={{ left: x, color: marker.color.slice(0, 7) }} onPointerDown={start} onDoubleClick={(e) => { e.stopPropagation(); editMarker(marker.id); }}
      onContextMenu={(e) => {
        e.stopPropagation();
        openContextMenu(e, [
          { label: '编辑标记…', icon: Palette, onSelect: () => editMarker(marker.id) },
          { label: '删除标记', icon: Trash2, danger: true, onSelect: () => { dispatch('remove_markers', { markerIds: [marker.id], sequenceId: editorStore.getState().sequenceId }); } },
          { label: '清空全部标记', onSelect: () => { dispatch('remove_markers', { sequenceId: editorStore.getState().sequenceId }); } },
        ]);
      }}>
      {width > 2 && <span className={css.markerRange} style={{ width }} />}
      <svg width="11" height="13" viewBox="0 0 11 13" aria-hidden><path d="M1 1.5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v6.6a1 1 0 0 1-.4.8L5.5 12.2 1.4 8.9a1 1 0 0 1-.4-.8z" fill="currentColor" stroke="rgb(0 0 0 / .5)" /></svg>
      {marker.name && <b>{marker.name}</b>}
    </div>
  );
}

const COLORS = ['#22d3ee', '#4cd98a', '#ffd84d', '#ff9f43', '#ff5d64', '#f472b6', '#a78bfa', '#dfe3ea'];
export function editMarker(id: string): void {
  const marker = currentSequence().markers.find((m) => m.id === id);
  if (marker) openDialog((close) => <MarkerDialog marker={marker} close={close} />);
}
function MarkerDialog({ marker, close }: { marker: Marker; close(): void }) {
  const [draft, setDraft] = useState({ name: marker.name, note: marker.note, color: marker.color, durationMs: marker.durationMs });
  const save = () => { dispatch('update_marker', { markerId: marker.id, ...draft }); close(); };
  return (
    <Dialog title="编辑标记" width={360} onClose={close} footer={<><Button onClick={close}>取消</Button><Button variant="primary" icon={Flag} onClick={save}>保存</Button></>}>
      <div className={css.markerForm}>
        <Field label="名称"><Input autoFocus value={draft.name} aria-label="标记名称" maxLength={60} onChange={(e) => setDraft({ ...draft, name: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) save(); }} /></Field>
        <Field label="颜色"><div className={css.swatches}>{COLORS.map((c) => <button key={c} type="button" aria-label={`颜色 ${c}`} aria-pressed={draft.color === c} style={{ background: c }} onClick={() => setDraft({ ...draft, color: c })} />)}</div></Field>
        <Field label="时长"><NumberField label="标记时长" display="ms" min={0} max={3_600_000} step={100} value={draft.durationMs} onCommit={(durationMs) => setDraft({ ...draft, durationMs })} /></Field>
        <TextArea value={draft.note} aria-label="标记备注" placeholder="备注" onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
      </div>
    </Dialog>
  );
}

/** 播放头：直接改样式，播放时不触发 React 渲染 */
export function usePlayheadPosition(ref: React.RefObject<HTMLElement | null>): void {
  const px = useUi((s) => s.pxPerSecond) / 1000;
  useLayoutEffect(() => {
    const paint = () => { if (ref.current) ref.current.style.transform = `translateX(${PAD + playbackStore.getState().timeMs * px}px)`; };
    paint();
    return playbackStore.subscribe(paint);
  }, [px, ref]);
}
export function PlayheadHandle() {
  const ref = useRef<HTMLDivElement>(null);
  usePlayheadPosition(ref);
  const fps = useEditor((s) => s.draft.canvas.fps);
  useEffect(() => { const paint = () => ref.current?.setAttribute('aria-valuetext', formatTimecode(playbackStore.getState().timeMs, fps)); paint(); return playbackStore.subscribe((s, p) => { if (!s.playing || !p.playing) paint(); }); }, [fps]);
  return <div ref={ref} className={css.headHandle} role="slider" aria-label="播放头" aria-valuenow={0} data-testid="playhead"><svg width="13" height="16" viewBox="0 0 13 16" aria-hidden><path d="M1 2a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 12 2v7.2a1.5 1.5 0 0 1-.5 1.1l-4 3.9a1.5 1.5 0 0 1-2 0l-4-3.9A1.5 1.5 0 0 1 1 9.200z" fill="#fff" /></svg></div>;
}
