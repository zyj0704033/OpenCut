import { sequenceDuration } from '@opencut/core';
import { ChevronRight, CornerUpLeft, Flag, FoldHorizontal } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type DragEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { dragStore, insertItems } from '@/app/insert.ts';
import { embed } from '@/app/embed.ts';
import { importFiles } from '@/app/import.ts';
import { actionsFor } from '@/app/registry.ts';
import { services } from '@/app/services.ts';
import { headTime, currentSequence, dispatch, editorStore, leaveCompound, playbackStore, selectClips, selectTransition, uiStore, useEditor, usePlayback, useUi, timelineDuration } from '@/store';
import { actionItems, openContextMenu, type MenuItem } from '@/ui';
import { bladeTime, dragFiles, dragItems, dropItems, interacting, keysAt, leaveItems, onTracksDoubleClick, onTracksPointerDown, onVolumeLine } from './controller.ts';
import { scrollAtEdge } from './drag.ts';
import { closeGap, gapAt, isMagneticTrack } from './edits.ts';
import { ClipView } from './clip-view.tsx';
import { HEAD_W, PAD, fitZoom, rowAt } from './geometry.ts';
import { keyframeMenu, transitionMenu } from './menus.ts';
import { markZooming } from './media.ts';
import { PlayheadHandle, Ruler, usePlayheadPosition } from './ruler.tsx';
import { ScrubBubble } from './scrub.tsx';
import { Toolbar } from './toolbar.tsx';
import { TrackRow } from './track-row.tsx';
import { displayTracks, dom, ghost, heightOf, isVisible, pending, prefs, reveal, rowsOf, setBubble, setView, syncWindow, timeAt, timeToX, useViewWindow, view, yAt, zoomTo } from './view.ts';
import css from './timeline.module.css';

export function Timeline() {
  return (
    <div className={css.root}>
      {!embed && <Toolbar />}
      <Breadcrumb />
      <Tracks />
      <ScrubBubble />
    </div>
  );
}

function Breadcrumb() {
  const path = useEditor((s) => s.sequencePath), compounds = useEditor((s) => s.draft.compounds);
  if (path.length < 2) return null;
  return (
    <nav className={css.crumbs} aria-label="复合片段层级">
      <button type="button" aria-label="返回上一层" onClick={() => leaveCompound()}><CornerUpLeft size={13} />返回</button>
      {path.map((id, i) => <span key={id}>{i > 0 && <ChevronRight size={12} />}<button type="button" disabled={i === path.length - 1} onClick={() => leaveCompound(i + 1)}>{i ? compounds[id]?.name ?? '复合片段' : '主时间线'}</button></span>)}
    </nav>
  );
}

function Tracks() {
  const live = useEditor((s) => currentSequence(s).tracks), sequenceId = useEditor((s) => s.sequenceId), selectedIds = useEditor((s) => s.selectedClipIds), transition = useEditor((s) => s.selectedTransition);
  const projectId = useEditor((s) => s.projectId);
  const px = useUi((s) => s.pxPerSecond) / 1000, durationMs = useEditor(timelineDuration), playing = usePlayback((s) => s.playing);
  const { from, to } = useViewWindow(), viewWidth = view((s) => s.viewWidth), drag = view((s) => s.drag), animate = view((s) => s.animate), tool = view((s) => s.tool), trackDrag = view((s) => s.trackDrag);
  // 高度改变后重新排布
  prefs((s) => s.heights); prefs((s) => s.density);
  const scroll = useRef<HTMLDivElement>(null), tracksRef = useRef<HTMLDivElement>(null);
  const tracks = useMemo(() => displayTracks(live, drag), [live, drag]), selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const total = Math.max(durationMs, useMemo(() => sequenceDuration({ tracks: tracks as typeof live }), [tracks]));
  const laneWidth = Math.ceil(Math.max(viewWidth - HEAD_W, PAD + total * px + Math.max(240, viewWidth * 0.5)));

  // ---------- 尺寸、滚动、缩放 ----------
  useLayoutEffect(() => {
    dom.scroll = scroll.current; dom.tracks = tracksRef.current;
    const el = scroll.current!, measure = () => { setView({ viewWidth: el.clientWidth }); dom.area = el.getBoundingClientRect(); syncWindow(); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); dom.scroll = dom.tracks = null; };
  }, []);
  const previousPx = useRef(px);
  useLayoutEffect(() => {
    if (previousPx.current === px) return;
    const el = scroll.current!, old = previousPx.current, timeMs = headTime();
    previousPx.current = px;
    markZooming();
    if (pending.scrollLeft !== null) el.scrollLeft = pending.scrollLeft;
    // 其他地方直接改了缩放值：以播放头为锚
    else el.scrollLeft += timeMs * (px - old);
    pending.scrollLeft = null;
    syncWindow();
  }, [px, laneWidth]);
  useEffect(() => {
    const el = scroll.current!;
    let frame = 0, factor = 1, at = 0;
    // 需要阻止浏览器默认的页面缩放，因此用非被动监听
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        factor *= Math.exp(-Math.max(-60, Math.min(60, e.deltaMode ? e.deltaY * 30 : e.deltaY)) / (e.ctrlKey && Math.abs(e.deltaY) < 30 ? 90 : 240)); at = e.clientX;
        frame ||= requestAnimationFrame(() => { frame = 0; const f = factor; factor = 1; zoomTo(uiStore.getState().pxPerSecond * f, { timeMs: timeAt(at), clientX: at }); });
        return;
      }
      // 鼠标滚轮：轨道放得下时改为左右滚动；按住 Alt 也横向滚动
      if (e.deltaX || e.shiftKey) return;
      if (e.altKey || el.scrollHeight <= el.clientHeight + 1) { e.preventDefault(); el.scrollLeft += e.deltaMode ? e.deltaY * 30 : e.deltaY; }
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { el.removeEventListener('wheel', wheel); cancelAnimationFrame(frame); };
  }, []);

  // 每条时间线各自记住滚动位置
  const positions = useRef(new Map<string, { left: number; px: number }>()), shown = useRef('');
  useLayoutEffect(() => {
    const key = `${projectId}/${sequenceId}`, el = scroll.current!;
    if (shown.current !== key) {
      const saved = positions.current.get(key), ms = timelineDuration(), lane = el.clientWidth - HEAD_W;
      if (saved) { pending.scrollLeft = saved.left; syncWindow(saved.left); if (saved.px === uiStore.getState().pxPerSecond) { el.scrollLeft = saved.left; pending.scrollLeft = null; } else uiStore.getState().set({ pxPerSecond: saved.px }); }
      // 初次显示：太长就缩到能看全
      else if (ms && lane > 0 && (ms * uiStore.getState().pxPerSecond) / 1000 > lane * 1.5) uiStore.getState().set({ pxPerSecond: fitZoom(ms, lane) });
      else el.scrollLeft = 0;
    }
    shown.current = key;
    return () => { positions.current.set(key, { left: el.scrollLeft, px: uiStore.getState().pxPerSecond }); };
  }, [projectId, sequenceId]);
  // 首次放入内容：过长时自动缩到能看全
  const had = useRef(total > 0);
  useEffect(() => {
    // 精简布局不能手动缩放，始终看全
    if (embed) { if (total > 0 && viewWidth > HEAD_W) uiStore.getState().set({ pxPerSecond: fitZoom(total, viewWidth - HEAD_W) }); return; }
    if (!had.current && total > 0 && !interacting() && !editorStore.getState().previewing && total * px > (viewWidth - HEAD_W) * 1.6) uiStore.getState().set({ pxPerSecond: fitZoom(total, viewWidth - HEAD_W) });
    if (!editorStore.getState().previewing) had.current = total > 0;
  }, [total, px, viewWidth]);

  // 监看素材时时间线不动。播放时翻页跟随：播放头刚从可见区走出去才翻页，用户主动滚走后不再抢夺。暂停状态下定位到屏幕外则滚过去
  useEffect(() => playbackStore.subscribe((s, p) => {
    if (s.timeMs === p.timeMs || s.parkedMs !== null || interacting() || isVisible(s.timeMs)) return;
    if (!s.playing) reveal(s.timeMs); else if (isVisible(p.timeMs)) reveal(s.timeMs, 'start');
  }), []);
  useLayoutEffect(() => { const el = scroll.current!; const main = el.querySelector<HTMLElement>('[data-main]'); if (main && el.scrollHeight > el.clientHeight) main.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [tracks.length, sequenceId]);

  // ---------- 悬停：预览轴、分割线、音量线光标 ----------
  const hover = useRef<HTMLDivElement>(null), blade = useRef<HTMLDivElement>(null);
  const hideHover = useCallback(() => { if (hover.current) hover.current.style.display = 'none'; if (blade.current) blade.current.style.display = 'none'; services().media.player.scrub(null); if (!interacting()) setBubble(null); }, []);
  // 缩放或滚动可能移除指针下的片段，此时浏览器不发离开事件，因此在窗口层面判断指针是否已移出
  useEffect(() => {
    const away = (e: Event) => { if (hover.current?.style.display !== 'none' && !(e.target instanceof Node && scroll.current?.contains(e.target))) hideHover(); };
    window.addEventListener('pointermove', away); document.documentElement.addEventListener('pointerleave', hideHover); window.addEventListener('blur', hideHover);
    return () => { window.removeEventListener('pointermove', away); document.documentElement.removeEventListener('pointerleave', hideHover); window.removeEventListener('blur', hideHover); };
  }, [hideHover]);
  useLayoutEffect(hideHover, [px, playing, hideHover]);
  const onMove = (e: ReactPointerEvent) => {
    if (e.buttons || interacting() || e.pointerType === 'touch') { hideHover(); return; }
    const box = scroll.current!.getBoundingClientRect();
    if (e.clientX < box.left + HEAD_W || e.clientX > box.left + scroll.current!.clientWidth) { hideHover(); return; }
    const el = e.target as HTMLElement, id = el.closest<HTMLElement>('[data-clip]')?.dataset.clip, y = yAt(e.clientY), ms = timeAt(e.clientX);
    const row = rowAt(rowsOf(tracks), y), clip = id ? row?.track.clips.find((c) => c.id === id) : undefined;
    const cutting = tool === 'blade' && clip && !row!.track.locked;
    blade.current!.style.display = cutting ? 'block' : 'none';
    if (cutting) Object.assign(blade.current!.style, { transform: `translateX(${timeToX(bladeTime(e.clientX, e.ctrlKey || e.metaKey))}px)`, top: `${row!.top}px`, height: `${row!.height}px` });
    const node = el.closest<HTMLElement>('[data-clip]');
    if (node && (node.dataset.type === 'audio' || node.dataset.type === 'video')) node.style.cursor = tool === 'select' && clip && !el.dataset.part && onVolumeLine(clip, e) ? 'ns-resize' : '';
    if (prefs.getState().previewAxis && ms >= 0 && ms <= timelineDuration() && !playbackStore.getState().playing) {
      Object.assign(hover.current!.style, { display: 'block', transform: `translateX(${timeToX(ms)}px)` });
      setBubble({ kind: 'scrub', clientX: e.clientX, timeMs: ms });
      services().media.player.scrub(ms);
    } else { hover.current!.style.display = 'none'; setBubble(null); services().media.player.scrub(null); }
  };

  // ---------- 右键菜单 ----------
  const onContextMenu = (e: MouseEvent) => {
    hideHover();
    const el = e.target as HTMLElement, transitionId = el.closest<HTMLElement>('[data-transition]')?.dataset.transition, id = el.closest<HTMLElement>('[data-clip]')?.dataset.clip;
    if (transitionId) { selectTransition(transitionId); openContextMenu(e, transitionMenu(transitionId)); return; }
    // 画布以外的说明、按钮等不弹时间线菜单
    if (el.closest('[data-no-menu]')) { e.preventDefault(); return; }
    const row = rowAt(rowsOf(live), yAt(e.clientY)), ms = Math.max(0, timeAt(e.clientX));
    if (id) {
      const clip = row?.track.clips.find((c) => c.id === id), key = el.closest<HTMLElement>('[data-part="key"]');
      if (clip && key && !row!.track.locked) { const keys = keysAt(clip, Number(key.dataset.ms)); openContextMenu(e, keyframeMenu(clip, keys)); return; }
      if (!editorStore.getState().selectedClipIds.includes(id)) selectClips([id]);
      openContextMenu(e, actionItems(actionsFor('clipMenu')));
      return;
    }
    const gap = row && !row.track.locked && !isMagneticTrack(row.track) ? gapAt(row.track, ms) : null;
    const items: MenuItem[] = [
      ...(gap ? [{ label: '删除此处间隙', icon: FoldHorizontal, onSelect: () => closeGap(row!.track, gap) }] : []),
      { label: '在此处添加标记', icon: Flag, onSelect: () => { dispatch('add_marker', { timeMs: Math.round(ms), sequenceId }); } },
      { type: 'separator' },
      ...actionItems(actionsFor('timelineMenu')),
    ];
    openContextMenu(e, items);
  };

  // ---------- 拖入 ----------
  const over = useRef<{ x: number; y: number; ctrlKey: boolean; metaKey: boolean; altKey: boolean } | null>(null), ticking = useRef(0);
  const stop = () => { cancelAnimationFrame(ticking.current); ticking.current = 0; over.current = null; };
  useEffect(() => dragStore.subscribe((s) => { if (!s.items && over.current) { stop(); leaveItems(); } }), []);
  const onDragOver = (e: DragEvent) => {
    const { items } = dragStore.getState();
    if (!items?.length && !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault(); e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    const before = over.current;
    over.current = { x: e.clientX, y: e.clientY, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey };
    if (before && before.x === e.clientX && before.y === e.clientY && before.altKey === e.altKey && ticking.current) return;
    if (ticking.current) return;
    let last = '';
    const tick = () => {
      const o = over.current;
      if (!o) { ticking.current = 0; return; }
      ticking.current = requestAnimationFrame(tick);
      const moved = scrollAtEdge(o.x, o.y, true), key = `${o.x},${o.y},${o.ctrlKey},${o.altKey}`;
      if (!moved && key === last) return;
      last = key;
      const point = { clientX: o.x, clientY: o.y, ctrlKey: o.ctrlKey, metaKey: o.metaKey, altKey: o.altKey }, now = dragStore.getState().items;
      if (now?.length) dragItems(now, point); else dragFiles(point);
    };
    tick();
  };
  const onDrop = (e: DragEvent) => {
    const { items } = dragStore.getState(), files = [...e.dataTransfer.files];
    if (!items?.length && !files.length) return;
    e.preventDefault(); e.stopPropagation(); stop();
    if (items?.length) { dropItems(items, e); return; }
    leaveItems();
    const atMs = Math.max(0, Math.round(timeAt(e.clientX)));
    void importFiles(files).then((ids) => { if (ids.length) insertItems(ids.map((assetId) => ({ kind: 'asset', assetId })), { atMs }); });
  };

  const empty = tracks.every((t) => !t.clips.length);
  return (
    <div ref={scroll} className={css.scroll} data-testid="timeline" data-tool={tool} data-animate={animate || undefined}
      onScroll={() => { syncWindow(); hideHover(); }} onPointerMove={onMove} onPointerLeave={hideHover} onContextMenu={onContextMenu}
      onDragEnter={onDragOver} onDragOver={onDragOver} onDragLeave={(e) => { if (over.current && !e.currentTarget.contains(e.relatedTarget as Node | null)) { stop(); leaveItems(); } }} onDrop={onDrop}>
      <div className={css.canvas} style={{ width: HEAD_W + laneWidth }}>
        <div className={css.top}><div className={css.corner} /><Ruler width={laneWidth} /><div className={css.headLayer}><PlayheadHandle /></div></div>
        <div className={css.body} onPointerDown={(e) => { hideHover(); if (!(e.target as HTMLElement).closest('[data-head]')) onTracksPointerDown(e); }} onDoubleClick={onTracksDoubleClick}>
          <div ref={tracksRef} className={css.tracks} data-sorting={trackDrag !== null || undefined}>
            {[...tracks].reverse().map((t) => <TrackRow key={t.id} track={t} height={heightOf(t)} lifted={trackDrag?.id === t.id} shift={trackDrag ? (trackDrag.id === t.id ? trackDrag.dy : trackDrag.offsets.get(t.id) ?? 0) : 0} px={px} from={from} to={to} laneWidth={laneWidth} selected={selected} transition={transition} drag={drag} empty={empty} />)}
            <div className={css.layer}>
              {drag?.insertY != null && <div className={css.insert} data-testid="insert-line" style={{ top: drag.insertY }} />}
              <div ref={blade} className={css.blade} />
              <Marquee />
              <Ghost px={px} />
            </div>
          </div>
          <div className={css.layer}>
            <SnapLine px={px} />
            <div ref={hover} className={css.hoverLine} />
            <PlayheadLine />
          </div>
        </div>
      </div>
    </div>
  );
}

const PlayheadLine = memo(function PlayheadLine() {
  const ref = useRef<HTMLDivElement>(null);
  usePlayheadPosition(ref);
  return <div ref={ref} className={css.playhead} />;
});
function SnapLine({ px }: { px: number }) {
  const ms = view((s) => s.snapMs);
  return ms === null ? null : <div className={css.snap} data-testid="snap-line" style={{ left: PAD + ms * px }} />;
}
function Marquee() {
  const box = view((s) => s.marquee);
  return box && <div className={css.marquee} data-testid="marquee" style={box} />;
}
/** 跟手的浮动片段 */
function Ghost({ px }: { px: number }) {
  const { items, x, y } = ghost(), { from, to } = useViewWindow();
  if (!items.length) return null;
  return (
    <div className={css.ghost} data-testid="drag-ghost" style={{ transform: `translate(${x}px, ${y}px)` }}>
      {items.map(({ clip, height, dx, dy }) => {
        const width = Math.max(2, clip.durationMs * px), left = x + dx;
        return <div key={clip.id} style={{ position: 'absolute', left: dx, top: dy }}><ClipView clip={clip} px={px} height={height} selected floating from={0} to={Math.min(width, Math.max(1, to - from), 4000 + Math.max(0, -left))} /></div>;
      })}
    </div>
  );
}
