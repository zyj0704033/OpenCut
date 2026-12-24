import { call, catalog, isPictureClip, type CommandCall, type Mask, type Point } from '@opencut/core';
import { RotateCw } from 'lucide-react';
import { useEditor } from '@/store';
import { startDrag } from '../lib/drag.ts';
import { canvasToMask, canvasToPicture, maskToCanvas, normalizeDegrees, rotateTo, tidy } from '../lib/gesture.ts';
import { maskFrame, type CanvasItem } from './canvas-items.ts';
import { resizeCursor, type Feedback } from './overlay.tsx';
import css from './player.module.css';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** 轮廓，局部坐标 ±0.5；心形、星形画外接框，形状本身由画面体现 */
function outline(kind: string): Point[] {
  const n = 64;
  if (kind === 'mask_circle') return Array.from({ length: n }, (_, i) => ({ x: Math.cos((i / n) * 2 * Math.PI) / 2, y: Math.sin((i / n) * 2 * Math.PI) / 2 }));
  return [{ x: -0.5, y: -0.5 }, { x: 0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: -0.5, y: 0.5 }];
}

/** 蒙版在画布上的手柄：移动、旋转、大小、羽化、圆角 */
export function MaskHandles({ item, origin, scale, toCanvas, timeMs, onFeedback }: { item: CanvasItem; origin: Point; scale: number; toCanvas(e: { clientX: number; clientY: number }): Point; timeMs: number; onFeedback(f: Feedback | null): void }) {
  const draft = useEditor((s) => s.draft);
  const mask = isPictureClip(item.now) ? item.now.masks[0] : undefined;
  if (!mask) return null;
  const frame = maskFrame(draft, item), kind = mask.resourceId;
  const line = kind === 'mask_linear', band = kind === 'mask_mirror', short = Math.min(frame.width, frame.height);
  // 屏幕像素换算成蒙版局部像素，保证手柄间距与缩放无关
  const unit = frame.width / Math.max(1e-6, frame.box.width) / scale;
  const W = mask.width * frame.width, H = mask.height * frame.height;
  const screen = (p: Point) => { const c = maskToCanvas(frame, mask, p); return { x: origin.x + c.x * scale, y: origin.y + c.y * scale }; };
  const angle = mask.rotation + item.box.rotation;

  const drag = (e: React.PointerEvent, label: string, move: (from: Point, to: Point, m: { shiftKey: boolean }) => { patch: Partial<Record<keyof Mask, number>>; text: string }) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const from = toCanvas(e);
    startDrag(e, {
      label, threshold: 1, end: () => onFeedback(null),
      move(m): CommandCall[] {
        const to = { x: from.x + m.x / scale, y: from.y + m.y / scale }, r = move(from, to, m);
        onFeedback({ guides: [], text: r.text, at: to });
        return [call('set_properties', { clipIds: [item.clip.id], atMs: timeMs, properties: Object.fromEntries(Object.entries(r.patch).map(([k, v]) => [`masks.${mask.id}.${k}`, tidy(v)])) })];
      },
    });
  };
  const beginMove = (e: React.PointerEvent) => drag(e, '移动蒙版', (from, to) => {
    const a = canvasToPicture(frame, from), b = canvasToPicture(frame, to);
    let x = mask.x + (b.x - a.x) / frame.width, y = mask.y + (b.y - a.y) / frame.height;
    if (Math.abs(x) * frame.width < 6 * unit) x = 0;
    if (Math.abs(y) * frame.height < 6 * unit) y = 0;
    return { patch: { x: clamp(x, -5, 5), y: clamp(y, -5, 5) }, text: `X ${Math.round(x * frame.width)}  Y ${Math.round(y * frame.height)}` };
  });
  const beginRotate = (e: React.PointerEvent) => drag(e, '旋转蒙版', (from, to, m) => {
    const a = canvasToPicture(frame, from), b = canvasToPicture(frame, to), c = { x: mask.x * frame.width, y: mask.y * frame.height };
    const rotation = rotateTo(mask.rotation, c, a, b, m.shiftKey);
    return { patch: { rotation }, text: `${normalizeDegrees(rotation)}°` };
  });
  const beginSize = (e: React.PointerEvent, hx: number, hy: number) => drag(e, '调整蒙版大小', (from, to, m) => {
    const a = canvasToMask(frame, mask, from), b = canvasToMask(frame, mask, to);
    let w = hx ? Math.max(0.01, (W + 2 * hx * (b.x - a.x)) / frame.width) : mask.width, h = hy ? Math.max(0.01, (H + 2 * hy * (b.y - a.y)) / frame.height) : mask.height;
    // 角点默认等比，按住 Shift 自由
    if (hx && hy && !m.shiftKey) { const k = Math.max(w / Math.max(0.01, mask.width), h / Math.max(0.01, mask.height)); w = mask.width * k; h = mask.height * k; }
    return { patch: { ...(hx ? { width: clamp(w, 0, 10) } : {}), ...(hy ? { height: clamp(h, 0, 10) } : {}) }, text: hx && hy ? `${Math.round(w * 100)}% × ${Math.round(h * 100)}%` : `${Math.round((hx ? w : h) * 100)}%` };
  });
  const beginFeather = (e: React.PointerEvent) => drag(e, '羽化', (from, to) => {
    const a = canvasToMask(frame, mask, from), b = canvasToMask(frame, mask, to);
    const feather = clamp(mask.feather + (b.y - a.y) / (short / 2), 0, 1);
    return { patch: { feather }, text: `羽化 ${Math.round(feather * 100)}%` };
  });
  const roundable = catalog.getOf('mask', kind)?.supportsRoundness;
  const beginRound = (e: React.PointerEvent) => drag(e, '圆角', (from, to) => {
    const a = canvasToMask(frame, mask, from), b = canvasToMask(frame, mask, to);
    const roundness = clamp(mask.roundness + (b.x - a.x) / Math.max(1, Math.min(W, H) / 2), 0, 1);
    return { patch: { roundness }, text: `圆角 ${Math.round(roundness * 100)}%` };
  });

  const far = Math.hypot(frame.width, frame.height) * 1.5;
  const path = (points: Point[], close = true) => points.map((p, i) => { const s = screen(p); return `${i ? 'L' : 'M'}${s.x.toFixed(1)} ${s.y.toFixed(1)}`; }).join('') + (close ? 'Z' : '');
  const shape = line ? path([{ x: -far, y: 0 }, { x: far, y: 0 }], false)
    : band ? path([{ x: -far, y: -H / 2 }, { x: far, y: -H / 2 }], false) + path([{ x: -far, y: H / 2 }, { x: far, y: H / 2 }], false)
      : path(outline(kind).map((p) => ({ x: p.x * W, y: p.y * H })));
  const area = line ? path([{ x: -far, y: -14 * unit }, { x: far, y: -14 * unit }, { x: far, y: 14 * unit }, { x: -far, y: 14 * unit }])
    : band ? path([{ x: -far, y: -H / 2 }, { x: far, y: -H / 2 }, { x: far, y: H / 2 }, { x: -far, y: H / 2 }]) : shape;
  const halfH = line ? 0 : H / 2, featherAt = mask.feather * (short / 2);
  const Handle = ({ at, className, label, cursor, onDown, children }: { at: Point; className?: string; label: string; cursor: string; onDown(e: React.PointerEvent): void; children?: React.ReactNode }) => {
    const p = screen(at);
    return <span className={`${css.maskHandle} ${className ?? ''}`} aria-label={label} data-mask-handle={label} style={{ left: p.x, top: p.y, cursor, rotate: `${angle}deg` }} onPointerDown={onDown}>{children}</span>;
  };
  const center = screen({ x: 0, y: 0 });
  return (
    <>
      <svg className={css.maskSvg}>
        <path d={area} className={css.maskArea} data-testid="mask-area" onPointerDown={beginMove} />
        <path d={shape} className={css.maskLine} />
        <circle cx={center.x} cy={center.y} r={3} className={css.maskCenter} />
      </svg>
      {!line && !band && ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([hx, hy]) => <Handle key={`${hx}${hy}`} label={`大小${hx}${hy}`} at={{ x: (hx * W) / 2, y: (hy * H) / 2 }} cursor={resizeCursor((hx * hy > 0 ? 45 : 135) + angle)} onDown={(e) => beginSize(e, hx, hy)} />)}
      {!line && !band && ([-1, 1] as const).map((hx) => <Handle key={`x${hx}`} className={css.maskEdge} label={hx > 0 ? '右边' : '左边'} at={{ x: (hx * W) / 2, y: 0 }} cursor={resizeCursor(angle)} onDown={(e) => beginSize(e, hx, 0)} />)}
      {!line && ([-1, 1] as const).map((hy) => <Handle key={`y${hy}`} className={css.maskEdgeY} label={hy > 0 ? '下边' : '上边'} at={{ x: 0, y: (hy * H) / 2 }} cursor={resizeCursor(90 + angle)} onDown={(e) => beginSize(e, 0, hy)} />)}
      <Handle className={css.maskRound} label="旋转蒙版" at={{ x: 0, y: -halfH - 26 * unit }} cursor="grab" onDown={beginRotate}><RotateCw size={11} strokeWidth={2.4} /></Handle>
      <Handle className={css.maskRound} label="羽化" at={{ x: 0, y: halfH + 26 * unit + featherAt }} cursor={resizeCursor(90 + angle)} onDown={beginFeather}><svg width="11" height="11" viewBox="0 0 11 11"><path d="M1 3l4.5 3L10 3M1 6.5l4.5 3 4.5-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg></Handle>
      {roundable && <Handle className={css.maskRound} label="圆角" at={{ x: -W / 2 - 22 * unit, y: -H / 2 - 22 * unit }} cursor="ew-resize" onDown={beginRound}><svg width="11" height="11" viewBox="0 0 11 11"><path d="M1.5 10V6.5a5 5 0 0 1 5-5H10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></Handle>}
    </>
  );
}
