import { CLIP_LABELS, call, catalog, clipEnd, collectSnapPoints, formatTimecode, nearestSnap, snapRange, type Clip } from '@opencut/core';
import { useEffect, useRef, useState } from 'react';
import { dragStore, insertItems } from '@/app/insert.ts';
import { importFiles } from '@/app/import.ts';
import { actionsFor } from '@/app/registry.ts';
import { services } from '@/app/services.ts';
import { formatKeys } from '@/app/shortcuts.ts';
import { cancelPreview, clearSelection, commitPreview, currentSequence, editorStore, playbackStore, preview, selectClips, uiStore, useEditor, usePlayback, useUi } from '@/store';
import { IconButton, actionItems, openContextMenu } from '@/ui';
import css from './timeline.module.css';

const PAD = 60, HEIGHT: Record<string, number> = { video: 62, audio: 46 };

function clipTitle(clip: Clip): string {
  if (clip.name) return clip.name;
  if (clip.type === 'text') return clip.text.content;
  if ('assetId' in clip) return editorStore.getState().draft.assets[clip.assetId]?.name ?? '素材丢失';
  if ('resourceId' in clip) return catalog.get(clip.resourceId)?.name ?? clip.resourceId;
  return CLIP_LABELS[clip.type];
}
function Waveform({ clip }: { clip: Extract<Clip, { type: 'audio' }> }) {
  const ref = useRef<HTMLCanvasElement>(null), asset = useEditor((s) => s.draft.assets[clip.assetId]);
  useEffect(() => {
    const draw = () => {
      const canvas = ref.current, wave = asset && services().media.peekWaveform(asset);
      if (!canvas || !wave) return;
      const w = (canvas.width = Math.min(4000, canvas.clientWidth)), h = (canvas.height = canvas.clientHeight), g = canvas.getContext('2d')!;
      g.fillStyle = '#9fd0ff';
      for (let x = 0; x < w; x++) { const v = wave.peaks[Math.floor(((clip.source.startMs + (x / w) * clip.source.durationMs) / 1000) * wave.rate)] ?? 0; g.fillRect(x, h - v * h, 1, v * h); }
    };
    draw();
    return services().media.onUpdate(draw);
  });
  return <canvas ref={ref} />;
}

export function Timeline() {
  const draft = useEditor((s) => s.draft), sequenceId = useEditor((s) => s.sequenceId), selected = useEditor((s) => s.selectedClipIds);
  const px = useUi((s) => s.pxPerSecond) / 1000, snapping = useUi((s) => s.snapping);
  useEditor((s) => s.history);
  usePlayback((s) => s.playing);
  const durationMs = usePlayback((s) => s.durationMs);
  const canvas = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null), time = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(false);
  useEffect(() => {
    const paint = () => { const { timeMs } = playbackStore.getState(); if (head.current) head.current.style.left = `${PAD + timeMs * px}px`; if (time.current) time.current.textContent = `${formatTimecode(timeMs, draft.canvas.fps)} / ${formatTimecode(durationMs, draft.canvas.fps)}`; };
    paint();
    return playbackStore.subscribe(paint);
  }, [px, durationMs, draft.canvas.fps]);
  const timeAt = (e: { clientX: number }) => Math.max(0, (e.clientX - canvas.current!.getBoundingClientRect().left - PAD) / px);
  const drag = (e: React.PointerEvent, move: (deltaMs: number, e: PointerEvent) => void) => {
    const x = e.clientX; let moved = false;
    const onMove = (ev: PointerEvent) => { if (!moved && Math.abs(ev.clientX - x) < 3) return; moved = true; move((ev.clientX - x) / px, ev); };
    const end = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); if (moved) commitPreview(); else cancelPreview(); };
    window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  };
  const points = (ids: string[]) => (snapping ? collectSnapPoints(editorStore.getState().committed, { sequenceId, excludeClipIds: ids, playheadMs: playbackStore.getState().timeMs }) : []);
  const startMove = (e: React.PointerEvent, clip: Clip) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (!selected.includes(clip.id)) selectClips([clip.id], e.shiftKey || e.metaKey || e.ctrlKey ? 'toggle' : 'replace');
    const ids = editorStore.getState().selectedClipIds, origin = new Map(currentSequence().tracks.flatMap((t) => t.clips).filter((c) => ids.includes(c.id)).map((c) => [c.id, c.startMs])), snaps = points(ids);
    drag(e, (delta, ev) => {
      const snapped = snapRange(Math.max(0, clip.startMs + delta), clip.durationMs, snaps, 8 / px).startMs - clip.startMs;
      const row = document.elementsFromPoint(ev.clientX, ev.clientY).find((el) => el instanceof HTMLElement && el.dataset.track) as HTMLElement | undefined;
      const target = ids.length === 1 && row?.dataset.type === currentSequence().tracks.find((t) => t.clips.some((c) => c.id === clip.id))?.type ? { trackId: row!.dataset.track! } : {};
      preview([call('move_clips', { moves: [...origin].map(([clipId, start]) => ({ clipId, startMs: Math.max(0, Math.round(start + snapped)), ...target })) })]);
    });
  };
  const startTrim = (e: React.PointerEvent, clip: Clip, edge: 'startMs' | 'endMs') => {
    e.stopPropagation();
    const from = edge === 'startMs' ? clip.startMs : clipEnd(clip), snaps = points([clip.id]);
    drag(e, (delta) => { const at = from + delta; preview([call('trim_clip', { clipId: clip.id, [edge]: Math.round(nearestSnap(at, snaps, 8 / px)?.ms ?? at) })]); });
  };
  const step = [100, 200, 500, 1000, 2000, 5000, 10000, 30000, 60000, 300000, 600000].find((s) => s * px >= 70) ?? 1800000;
  const width = PAD * 2 + (durationMs + 5000) * px;
  return (
    <div className={css.root}>
      <div className={css.toolbar}>
        {actionsFor('timelineToolbar').map((a, i, all) => <span key={a.id} style={{ display: 'contents' }}>{i > 0 && all[i - 1]!.group !== a.group && <span className={css.gap} />}<IconButton icon={a.icon!} label={a.title} keys={a.keys?.[0] && formatKeys(a.keys[0])} active={a.checked?.()} onClick={() => { if (a.enabled?.() !== false) void a.run(); }} /></span>)}
        <span ref={time} className={css.time} />
      </div>
      <div className={css.scroll} data-testid="timeline" onContextMenu={(e) => openContextMenu(e, actionItems(actionsFor('timelineMenu')))}
        onWheel={(e) => { if (e.ctrlKey || e.metaKey) uiStore.getState().set({ pxPerSecond: Math.min(2000, Math.max(0.5, px * 1000 * Math.exp(-e.deltaY / 300))) }); }}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); const { items } = dragStore.getState(), atMs = Math.round(timeAt(e)); if (items) insertItems(items, { atMs }); else if (e.dataTransfer.files.length) void importFiles([...e.dataTransfer.files]).then((ids) => insertItems(ids.map((assetId) => ({ kind: 'asset', assetId })), { atMs })); }}>
        <div ref={canvas} className={`${css.canvas} ${over ? css.drop : ''}`} style={{ width }} onPointerDown={(e) => { if (e.button === 0) { clearSelection(); void services().media.player.seek(timeAt(e)); } }}>
          <div className={css.ruler}>{Array.from({ length: Math.min(400, Math.ceil((width - PAD) / (step * px))) }, (_, i) => <span key={i} style={{ left: PAD + i * step * px }}>{formatTimecode(i * step, draft.canvas.fps).slice(3, step < 1000 ? 11 : 8)}</span>)}</div>
          <div ref={head} className={css.playhead} />
          {[...currentSequence().tracks].reverse().map((track) => (
            <div key={track.id} className={css.track} data-track={track.id} data-type={track.type} style={{ height: HEIGHT[track.type] ?? 28 }}>
              {track.clips.map((clip) => (
                <div key={clip.id} className={css.clip} data-clip={clip.id} data-selected={selected.includes(clip.id) || undefined} style={{ left: PAD + clip.startMs * px, width: Math.max(2, clip.durationMs * px - 1), background: `var(--clip-${clip.type})` }}
                  onPointerDown={(e) => startMove(e, clip)} onContextMenu={(e) => { e.stopPropagation(); if (!selected.includes(clip.id)) selectClips([clip.id]); openContextMenu(e, actionItems(actionsFor('clipMenu'))); }}>
                  {clipTitle(clip)}{clip.type === 'audio' && <Waveform clip={clip} />}
                  {selected.includes(clip.id) && <><i className={css.handle} style={{ left: 0 }} onPointerDown={(e) => startTrim(e, clip, 'startMs')} /><i className={css.handle} style={{ right: 0 }} onPointerDown={(e) => startTrim(e, clip, 'endMs')} /></>}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
