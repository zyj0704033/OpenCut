import { call, clipBox, clipEnd, evaluateClip, formatTimecode, isVisualClip, snapBox, type VisualClip } from '@opencut/core';
import { Pause, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { services } from '@/app/services.ts';
import { commitPreview, editorStore, preview, usePlayback, useEditor, useSelectedClips } from '@/store';
import { IconButton } from '@/ui';
import css from './workspace.module.css';

function SelectionBox({ clip, scale }: { clip: VisualClip; scale: number }) {
  const timeMs = usePlayback((s) => s.timeMs), draft = useEditor((s) => s.draft);
  if (timeMs < clip.startMs || timeMs >= clipEnd(clip)) return null;
  const now = evaluateClip(clip, timeMs - clip.startMs), asset = 'assetId' in now ? draft.assets[now.assetId] : null;
  const size = now.type === 'text' || now.type === 'sticker' ? services().content.measure(draft, now) : asset ? { width: asset.width, height: asset.height } : draft.canvas;
  const box = clipBox(now, draft.canvas, size);
  const down = (e: React.PointerEvent) => {
    const x = e.clientX, y = e.clientY;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x) / scale, dy = (ev.clientY - y) / scale, snap = snapBox({ ...box, cx: box.cx + dx, cy: box.cy + dy }, draft.canvas, [], 8 / scale);
      preview([call('set_properties', { clipIds: [clip.id], atMs: timeMs, properties: { 'transform.x': now.transform.x + (dx + snap.dx) / draft.canvas.width, 'transform.y': now.transform.y + (dy + snap.dy) / draft.canvas.height } })]);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); if (editorStore.getState().previewing) commitPreview({ label: '移动位置' }); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  return <div className={css.box} onPointerDown={down} style={{ left: (box.cx - box.width / 2) * scale, top: (box.cy - box.height / 2) * scale, width: box.width * scale, height: box.height * scale, rotate: `${box.rotation}deg` }} />;
}
export function Player() {
  const stage = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const ratio = useEditor((s) => s.draft.canvas), playing = usePlayback((s) => s.playing), timeMs = usePlayback((s) => s.timeMs), durationMs = usePlayback((s) => s.durationMs);
  const [clip] = useSelectedClips();
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setArea({ width: e!.contentRect.width, height: e!.contentRect.height }));
    o.observe(stage.current!);
    // 画布只能取一次 WebGL 上下文：每次挂载都新建
    const el = document.createElement('canvas');
    el.dataset.testid = 'preview-canvas';
    canvas.current!.replaceWith(el);
    services().media.player.attach(el);
    return () => { o.disconnect(); services().media.player.attach(null); el.replaceWith(canvas.current!); };
  }, []);
  const scale = Math.max(0.01, Math.min((area.width - 16) / ratio.width, (area.height - 16) / ratio.height)), width = ratio.width * scale, height = ratio.height * scale;
  useEffect(() => { if (area.width) { const d = Math.min(2, devicePixelRatio); services().media.player.setViewport({ width: Math.max(2, Math.round(width * d)), height: Math.max(2, Math.round(height * d)) }); } }, [width, height, area.width]);
  return (
    <div className={css.player}>
      <div ref={stage} className={css.stage}><div style={{ width, height, left: (area.width - width) / 2, top: (area.height - height) / 2 }}><canvas ref={canvas} />{clip && isVisualClip(clip) && !playing && <SelectionBox clip={clip} scale={scale} />}</div></div>
      <div className={css.controls}><span>{formatTimecode(timeMs, ratio.fps)}</span><span className={css.spacer} /><IconButton icon={playing ? Pause : Play} label={playing ? '暂停' : '播放'} onClick={() => services().media.player.toggle()} /><span className={css.spacer} /><span>{formatTimecode(durationMs, ratio.fps)}</span></div>
    </div>
  );
}
