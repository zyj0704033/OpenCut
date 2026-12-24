import { call, isPictureClip, snapBox, type CommandCall, type Guide, type Point, type Size, type Transform, type VisualClip } from '@opencut/core';
import { RotateCw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { actionsFor } from '@/app/registry.ts';
import { services } from '@/app/services.ts';
import { isMac } from '@/app/shortcuts.ts';
import { clearSelection, editorStore, enterCompound, playbackStore, selectClips, shownTime, uiStore, useEditor, usePlayback, useUi } from '@/store';
import { actionItems, openContextMenu } from '@/ui';
import { startDrag } from '../lib/drag.ts';
import { normalizeDegrees, rotateTo, scaleFactor, sideFactor, tidy, type Side } from '../lib/gesture.ts';
import { captionPeers, transformCalls } from '../lib/place.ts';
import { sessionStore, useSession } from '../state.ts';
import { canvasItems, hitItem, type CanvasItem } from './canvas-items.ts';
import { ColorPickLayer } from './color-pick.tsx';
import { MaskLayer } from './mask-handles.tsx';
import { FollowMark, TargetLayer } from './target-layer.tsx';
import { TextEditor } from './text-editor.tsx';
import css from './player.module.css';

const SNAP_PX = 6;
/** 屏幕上某方向的缩放光标 */
export const resizeCursor = (degrees: number): string => ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][((Math.round(degrees / 45) % 4) + 4) % 4]!;
const clampTo = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const signed = (n: number) => `${n > 0 ? '+' : ''}${Math.round(n)}`;

export interface Feedback { guides: Guide[]; text: string; at: Point }

/** 文字可直接在画布上改；模板、弯曲、竖排文字到右侧面板改，版式才准确 */
export const canEditInline = (clip: VisualClip): boolean => clip.type === 'text' && !clip.text.template && !clip.text.style.curve && clip.text.style.direction === 'horizontal';
export function editText(clip: VisualClip): void {
  if (clip.type !== 'text') return;
  selectClips([clip.id]);
  if (canEditInline(clip)) { sessionStore.setState({ editingTextId: clip.id }); return; }
  uiStore.getState().set({ inspectorTab: 'text' });
  setTimeout(() => { const el = document.querySelector<HTMLTextAreaElement>('[aria-label="属性面板"] textarea'); el?.focus(); el?.select(); }, 60);
}

/** 画布上的选择、移动、缩放、旋转。origin 为画布左上角在舞台中的位置，scale 为画布像素到屏幕像素 */
export function CanvasOverlay({ origin, scale, area }: { origin: Point; scale: number; area: Size }) {
  const root = useRef<HTMLDivElement>(null);
  const playing = usePlayback((s) => s.playing), timeMs = usePlayback((s) => (s.playing ? 0 : shownTime(s.timeMs, s.durationMs)));
  const draft = useEditor((s) => s.draft), sequenceId = useEditor((s) => s.sequenceId), monitor = useEditor((s) => s.monitor), selectedIds = useEditor((s) => s.selectedClipIds);
  const freeScale = useSession((s) => s.freeScale), editingId = useSession((s) => s.editingTextId), pick = useSession((s) => s.colorPick), targeting = useSession((s) => s.targeting);
  const maskPage = useSession((s) => s.visualPage === 'mask'), tab = useUi((s) => s.inspectorTab);
  const [hover, setHover] = useState<string | null>(null), [feedback, setFeedback] = useState<Feedback | null>(null);
  const [fonts, setFonts] = useState(0);
  // 字体加载完成后文字尺寸会变
  useEffect(() => { const on = () => setFonts((n) => n + 1); document.fonts.addEventListener('loadingdone', on); return () => document.fonts.removeEventListener('loadingdone', on); }, []);
  const items = useMemo(() => (playing ? [] : canvasItems(timeMs)), [playing, timeMs, draft, sequenceId, monitor, fonts]);
  const { canvas } = draft;
  const toCanvas = (e: { clientX: number; clientY: number }): Point => { const b = root.current!.getBoundingClientRect(); return { x: (e.clientX - b.left - origin.x) / scale, y: (e.clientY - b.top - origin.y) / scale }; };
  const selected = items.filter((i) => selectedIds.includes(i.clip.id));
  const single = selectedIds.length === 1 && selected[0] && !selected[0].locked ? selected[0] : null;
  const maskItem = maskPage && (tab === 'visual' || (tab === null && single?.clip.type !== 'text')) && single && isPictureClip(single.now) && single.now.masks[0] ? single : null;

  const set = (clip: VisualClip, patch: Partial<Transform>): CommandCall[] => transformCalls(clip, patch, timeMs);
  const clearFeedback = () => setFeedback(null);

  const beginMove = (e: React.PointerEvent, group: CanvasItem[], primary: CanvasItem, click?: () => void) => {
    const others = items.filter((i) => !group.includes(i)).map((i) => i.box), start = toCanvas(e);
    startDrag(e, {
      label: '移动位置', ...(click ? { click } : {}), end: clearFeedback,
      move(m) {
        let dx = m.x / scale, dy = m.y / scale;
        if (m.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
        const snap = m.metaKey ? { dx: 0, dy: 0, guides: [] } : snapBox({ ...primary.box, cx: primary.box.cx + dx, cy: primary.box.cy + dy }, canvas, others, SNAP_PX / scale);
        if (!(m.shiftKey && dx === 0)) dx += snap.dx;
        if (!(m.shiftKey && dy === 0)) dy += snap.dy;
        const x = primary.now.transform.x * canvas.width + dx, y = primary.now.transform.y * canvas.height + dy;
        setFeedback({ guides: snap.guides, text: `X ${signed(x)}  Y ${signed(y)}`, at: { x: start.x + m.x / scale, y: start.y + m.y / scale } });
        return group.flatMap((i) => set(i.clip, { x: clampTo(i.now.transform.x + dx / canvas.width, -10, 10), y: clampTo(i.now.transform.y + dy / canvas.height, -10, 10) }));
      },
    });
  };
  const beginScale = (e: React.PointerEvent, item: CanvasItem) => {
    e.stopPropagation();
    const from = toCanvas(e);
    startDrag(e, {
      label: '缩放', end: clearFeedback, threshold: 1,
      move(m) {
        const to = { x: from.x + m.x / scale, y: from.y + m.y / scale }, r = scaleFactor(item.box, from, to, canvas, m.metaKey ? 0 : SNAP_PX / scale);
        const next = clampTo(item.now.transform.scale * r.factor, 0.01, 50);
        setFeedback({ guides: r.guides, text: `${Math.round(next * 100)}%`, at: to });
        return set(item.clip, { scale: next });
      },
    });
  };
  const beginSide = (e: React.PointerEvent, item: CanvasItem, side: Side) => {
    e.stopPropagation();
    const from = toCanvas(e), horizontal = side === 'left' || side === 'right';
    startDrag(e, {
      label: item.now.type === 'text' ? '调整换行宽度' : '拉伸', end: clearFeedback, threshold: 1,
      move(m) {
        const to = { x: from.x + m.x / scale, y: from.y + m.y / scale }, k = sideFactor(item.box, side, from, to), t = item.now.transform;
        if (item.now.type === 'text') {
          const extent = horizontal ? item.box.width / t.stretchX / canvas.width : item.box.height / t.stretchY / canvas.height, width = clampTo((extent * k) / t.scale, 0.05, 2);
          setFeedback({ guides: [], text: `${horizontal ? '宽' : '高'} ${Math.round(width * 100)}%`, at: to });
          return [call('set_text_style', { clipIds: [item.clip, ...captionPeers(item.clip)].map((c) => c.id), style: { maxWidth: tidy(width) } })];
        }
        const key = horizontal ? 'stretchX' : 'stretchY', next = clampTo(t[key] * k, 0.01, 50);
        setFeedback({ guides: [], text: `${horizontal ? '宽' : '高'} ${Math.round(next * t.scale * 100)}%`, at: to });
        return set(item.clip, { [key]: next });
      },
    });
  };
  const beginRotate = (e: React.PointerEvent, item: CanvasItem) => {
    e.stopPropagation();
    const from = toCanvas(e), center = { x: item.box.cx, y: item.box.cy };
    startDrag(e, {
      label: '旋转', end: clearFeedback, threshold: 1,
      move(m) {
        const to = { x: from.x + m.x / scale, y: from.y + m.y / scale }, next = rotateTo(item.now.transform.rotation, center, from, to, m.shiftKey);
        setFeedback({ guides: [], text: `${normalizeDegrees(next)}°`, at: to });
        return set(item.clip, { rotation: next });
      },
    });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    // Mac 上 Ctrl+点按等于右键
    if (e.button !== 0 || (isMac && e.ctrlKey)) return;
    if (playbackStore.getState().playing) { services().media.player.pause(); return; }
    if (editorStore.getState().monitor.kind !== 'timeline') return;
    const p = toCanvas(e), top = hitItem(items, p), multi = e.shiftKey || e.metaKey || e.ctrlKey;
    if (multi) { if (top) selectClips([top.clip.id], 'toggle'); return; }
    // 在已选元素范围内按下：拖动它；若只是点一下，则改选最上层元素
    const held = hitItem(selected, p, 4 / scale);
    if (held) { const group = selected.filter((i) => !i.locked); beginMove(e, group, held, () => { if (top && (top.clip.id !== held.clip.id || group.length > 1)) selectClips([top.clip.id]); }); return; }
    if (!top) { clearSelection(); return; }
    selectClips([top.clip.id]);
    const groupIds = editorStore.getState().selectedClipIds;
    beginMove(e, items.filter((i) => groupIds.includes(i.clip.id) && !i.locked), top);
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    const p = toCanvas(e), hit = hitItem(selected, p) ?? hitItem(items, p);
    if (!hit) return;
    if (hit.clip.type === 'text') editText(hit.clip);
    else if (hit.clip.type === 'compound') enterCompound(hit.clip.compoundId);
  };
  const onContextMenu = (e: React.MouseEvent) => {
    const hit = hitItem(items, toCanvas(e));
    if (hit && !selectedIds.includes(hit.clip.id)) selectClips([hit.clip.id]);
    openContextMenu(e, actionItems(actionsFor(hit ? 'clipMenu' : 'playerMenu')));
  };

  const place = (i: CanvasItem) => ({ left: origin.x + (i.box.cx - i.box.width / 2) * scale, top: origin.y + (i.box.cy - i.box.height / 2) * scale, width: i.box.width * scale, height: i.box.height * scale, rotate: `${i.box.rotation}deg` });
  const hovered = hover && !selectedIds.includes(hover) ? items.find((i) => i.clip.id === hover) : undefined;
  const editing = editingId ? items.find((i) => i.clip.id === editingId) : undefined;
  useEffect(() => { if (editingId && !editing) sessionStore.setState({ editingTextId: null }); }, [editingId, editing]);

  /** 旋转手柄默认在元素下方；超出舞台时依次改放上方、元素内侧 */
  const rotateAt = (i: CanvasItem): number => {
    const half = (i.box.height * scale) / 2, r = (i.box.rotation * Math.PI) / 180, cx = origin.x + i.box.cx * scale, cy = origin.y + i.box.cy * scale;
    const seen = (d: number) => { const x = cx - Math.sin(r) * d, y = cy + Math.cos(r) * d; return x > 14 && y > 14 && x < area.width - 14 && y < area.height - 14; };
    return ([half + 22, -half - 22, half - 22, 22 - half].find(seen) ?? half + 22) + half;
  };
  if (targeting) return <TargetLayer origin={origin} scale={scale} area={area} targeting={targeting} timeMs={timeMs} />;
  if (pick) return <ColorPickLayer origin={origin} width={canvas.width * scale} height={canvas.height * scale} pick={pick} />;
  const text = single?.now.type === 'text' ? single.now : null;
  const sides: Side[] = single ? (text ? (text.text.template ? [] : text.text.style.direction === 'vertical' ? ['top', 'bottom'] : ['left', 'right']) : freeScale || Math.abs(single.now.transform.stretchX - single.now.transform.stretchY) > 1e-6 ? ['left', 'right', 'top', 'bottom'] : []) : [];
  return (
    <div ref={root} className={css.overlay} data-testid="canvas-overlay" onPointerDown={onPointerDown} onDoubleClick={onDoubleClick} onContextMenu={onContextMenu}
      onPointerMove={(e) => { if (!e.buttons) { const id = hitItem(items, toCanvas(e))?.clip.id ?? null; if (id !== hover) setHover(id); } }} onPointerLeave={() => setHover(null)}
      style={{ cursor: hover ? 'move' : undefined }}>
      {hovered && <div className={css.hoverBox} style={place(hovered)} />}
      {selected.filter((i) => i !== editing).map((i) => <div key={i.clip.id} className={css.selectBox} data-testid="selection-box" data-dim={maskItem ? true : undefined} data-locked={i.locked || undefined} style={place(i)} />)}
      {single?.clip.follow && !editing && <FollowMark item={single} origin={origin} scale={scale} timeMs={timeMs} />}
      {single && !maskItem && !editing && (
        <div className={css.handles} style={place(single)} data-small={Math.min(single.box.width, single.box.height) * scale < 28 || undefined}>
          {([['nw', 45], ['ne', 135], ['se', 45], ['sw', 135]] as const).map(([corner, angle]) => <span key={corner} className={css.corner} data-corner={corner} style={{ cursor: resizeCursor(angle + single.box.rotation) }} onPointerDown={(e) => beginScale(e, single)} />)}
          {sides.map((side) => <span key={side} className={css.side} data-side={side} style={{ cursor: resizeCursor((side === 'left' || side === 'right' ? 0 : 90) + single.box.rotation) }} onPointerDown={(e) => beginSide(e, single, side)} />)}
          <span className={css.rotate} style={{ top: rotateAt(single) }} data-testid="rotate-handle" onPointerDown={(e) => beginRotate(e, single)} onDoubleClick={(e) => { e.stopPropagation(); }}><RotateCw size={12} strokeWidth={2.4} /></span>
        </div>
      )}
      {maskItem && <MaskLayer item={maskItem} origin={origin} scale={scale} toCanvas={toCanvas} timeMs={timeMs} onFeedback={setFeedback} />}
      {editing && editing.now.type === 'text' && <TextEditor key={editing.clip.id} item={editing} origin={origin} scale={scale} />}
      {feedback && (
        <>
          {feedback.guides.map((g, i) => <span key={i} className={css.guide} data-axis={g.axis} style={g.axis === 'x' ? { left: origin.x + g.at * scale, top: origin.y, height: canvas.height * scale } : { top: origin.y + g.at * scale, left: origin.x, width: canvas.width * scale }} />)}
          <span className={css.badge} style={{ left: origin.x + feedback.at.x * scale, top: origin.y + feedback.at.y * scale }}>{feedback.text}</span>
        </>
      )}
    </div>
  );
}
