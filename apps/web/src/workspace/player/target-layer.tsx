import { targetOnCanvas, type Point, type Size, type VideoClip } from '@opencut/core';
import { Crosshair, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { services } from '@/app/services.ts';
import { currentSequence, useEditor } from '@/store';
import { Button, Progress } from '@/ui';
import { clipToTimeline, hostAt, runTracking, sourceToCorners, stopTargeting } from '../lib/targets.ts';
import type { Targeting } from '../state.ts';
import type { CanvasItem } from './canvas-items.ts';
import css from './player.module.css';

interface Rect { x: number; y: number; width: number; height: number }
const span = (a: Point, b: Point): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });

/** 在画面上框选要跟踪的目标，并实时显示跟踪进度。坐标为画布像素 */
export function TargetLayer({ origin, scale, area, targeting, timeMs }: { origin: Point; scale: number; area: Size; targeting: Targeting; timeMs: number }) {
  const root = useRef<HTMLDivElement>(null), [rect, setRect] = useState<Rect | null>(null), [drawing, setDrawing] = useState(false);
  const canvas = useEditor((s) => s.draft.canvas), running = targeting.progress !== null, { live } = targeting;
  const host = live ? currentSequence().tracks.flatMap((t) => t.clips).find((c): c is VideoClip => c.id === live.hostId && c.type === 'video') : undefined;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopTargeting(); }
      if (e.key === 'Enter' && rect && !running) { e.preventDefault(); e.stopPropagation(); void runTracking(rect); }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [rect, running]);
  // 跟踪时画面跟着走到正在分析的那一刻，框才对得上
  const at = host && live ? clipToTimeline(host, live.sourceMs) : null;
  useEffect(() => { if (at !== null) services().media.player.scrub(at); }, [at]);
  const toCanvas = (e: { clientX: number; clientY: number }): Point => { const b = root.current!.getBoundingClientRect(); return { x: (e.clientX - b.left - origin.x) / scale, y: (e.clientY - b.top - origin.y) / scale }; };
  const inside = (p: Point): Point => ({ x: Math.min(canvas.width, Math.max(0, p.x)), y: Math.min(canvas.height, Math.max(0, p.y)) });
  const drag = (e: React.PointerEvent, update: (p: Point, from: Point) => Rect, fresh = false) => {
    if (e.button !== 0 || running) return;
    e.preventDefault(); e.stopPropagation();
    const from = inside(toCanvas(e));
    setDrawing(true);
    if (fresh) setRect(null);
    const move = (ev: PointerEvent) => { const next = update(inside(toCanvas(ev)), from); if (next.width * scale > 3 || next.height * scale > 3) setRect(next); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); setDrawing(false); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  };
  const usable = rect !== null && rect.width * scale >= 10 && rect.height * scale >= 10, found = usable && hostAt({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, timeMs, targeting) !== null;
  const corners = host && live ? sourceToCorners(live.box, host, at ?? timeMs, live.sourceMs).map((p) => ({ x: origin.x + p.x * scale, y: origin.y + p.y * scale })) : null;
  const screen = rect && { left: origin.x + rect.x * scale, top: origin.y + rect.y * scale, width: rect.width * scale, height: rect.height * scale };
  // 操作条放在框的下方，放不下就放上方，再不行放在框内底部
  const bar = screen && { left: Math.min(area.width - 98, Math.max(98, screen.left + screen.width / 2)), top: screen.top + screen.height + 44 < area.height ? screen.top + screen.height + 10 : screen.top > 44 ? screen.top - 38 : screen.top + screen.height - 38 };
  return (
    <div ref={root} className={css.targetLayer} data-testid="target-layer" data-running={running || undefined} onPointerDown={(e) => drag(e, (p, from) => span(from, p), true)} onContextMenu={(e) => { e.preventDefault(); if (!running) stopTargeting(); }}>
      {running ? (
        <>
          {corners && <svg className={css.targetSvg}><polygon points={corners.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')} data-testid="target-live" /></svg>}
          <div className={css.targetStatus} role="status"><span>正在跟踪目标</span><div><Progress value={targeting.progress!} /></div><b>{Math.round(targeting.progress! * 100)}%</b><button type="button" aria-label="停止跟踪" onPointerDown={(e) => e.stopPropagation()} onClick={stopTargeting}><X size={14} /></button></div>
        </>
      ) : (
        <>
          {screen && (
            <div className={css.targetBox} data-testid="target-box" style={screen} onPointerDown={(e) => { const start = rect; drag(e, (p, from) => ({ ...start, x: Math.min(canvas.width - start.width, Math.max(0, start.x + p.x - from.x)), y: Math.min(canvas.height - start.height, Math.max(0, start.y + p.y - from.y)) })); }}>
              {([['nw', 1, 1], ['ne', 0, 1], ['se', 0, 0], ['sw', 1, 0]] as const).map(([corner, fx, fy]) => <span key={corner} data-corner={corner} onPointerDown={(e) => { const fixed = { x: rect.x + rect.width * fx, y: rect.y + rect.height * fy }; drag(e, (p) => span(fixed, p)); }} />)}
            </div>
          )}
          {!usable && <div className={css.targetHint}><Crosshair size={14} />在画面上框住要跟踪的人或物，Esc 取消</div>}
          {usable && !drawing && (
            <div className={css.targetBar} style={bar!} onPointerDown={(e) => e.stopPropagation()}>
              <Button size="s" onClick={stopTargeting}>取消</Button><Button size="s" variant="primary" icon={Crosshair} disabled={!found} onClick={() => void runTracking(rect)}>{found ? '开始跟踪' : '这里没有视频'}</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** 选中跟随中的片段时，标出它跟着的目标 */
export function FollowMark({ item, origin, scale, timeMs }: { item: CanvasItem; origin: Point; scale: number; timeMs: number }) {
  const draft = useEditor((s) => s.draft), sequenceId = useEditor((s) => s.sequenceId), { follow, id } = item.clip;
  const at = follow && targetOnCanvas(draft, sequenceId, follow, timeMs, id);
  if (!at) return null;
  const x = origin.x + (at.x + 0.5) * draft.canvas.width * scale, y = origin.y + (at.y + 0.5) * draft.canvas.height * scale;
  return (
    <svg className={css.targetSvg} data-mark data-testid="follow-mark">
      <line x1={x} y1={y} x2={origin.x + item.box.cx * scale} y2={origin.y + item.box.cy * scale} />
      <g transform={`translate(${x} ${y})`}><circle r="7" /><path d="M0-11V-4M0 11V4M-11 0H-4M11 0H4" /></g>
    </svg>
  );
}
