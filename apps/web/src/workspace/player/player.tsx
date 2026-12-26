import { formatTimecode, type Asset } from '@opencut/core';
import { ArrowRightToLine, ArrowLeftToLine, Camera, Check, Eye, Maximize, Minimize, Pause, Play, Plus, Settings2, StepBack, StepForward, Volume1, Volume2, VolumeX, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { dragStore, insertCalls, insertItems, presentText } from '@/app/insert.ts';
import { embed } from '@/app/embed.ts';
import { importFiles } from '@/app/import.ts';
import { actionsFor } from '@/app/registry.ts';
import { services } from '@/app/services.ts';
import { dispatchAll, dispatch, editorStore, playbackStore, selectClips, setMonitor, useEditor, usePlayback } from '@/store';
import { IconButton, MenuButton, PopoverButton, Slider, Spinner, actionItems, toast, type MenuItem } from '@/ui';
import { RATIO_HINTS, RATIO_LABELS, RATIO_LIST, applyRatio } from '../lib/ratios.tsx';
import { parseTimecode } from '../lib/timecode.ts';
import { sessionStore, usePrefs, useSession } from '../state.ts';
import { saveFrame, setZoom, toggleFullscreen } from './actions.ts';
import { markIn, markOut, rangeOf, setRange } from './asset-range.ts';
import { canvasItems, hitItem } from './canvas-items.ts';
import { CanvasOverlay } from './overlay.tsx';
import { patchRenderOptions } from '@/app/render-options.ts';
import { StillBadge } from '@/graphics/still-badge.tsx';
import { RecorderHost } from './record.tsx';
import { stopShuttle } from './shuttle.ts';
import css from './player.module.css';

const PADDING = { x: 18, y: 26 };
const controller = () => services().media.player;

/** 当前时间：直接改文本，播放时不触发重绘；点击后可输入时间跳转 */
function CurrentTime({ fps }: { fps: number }) {
  const ref = useRef<HTMLButtonElement>(null), [editing, setEditing] = useState(false);
  useLayoutEffect(() => {
    const show = () => { if (ref.current) ref.current.textContent = formatTimecode(playbackStore.getState().timeMs, fps); };
    show();
    return playbackStore.subscribe(show);
  }, [fps, editing]);
  if (!editing) return <button ref={ref} type="button" className={css.now} data-testid="current-time" aria-label="当前时间，点击输入时间跳转" onClick={() => { controller().pause(); setEditing(true); }} />;
  const submit = (text: string) => { const ms = parseTimecode(text, fps); setEditing(false); if (ms === null) toast.info('请输入时间：12.5（秒）、19:23（秒:帧）或 01:30:00（分:秒:帧）'); else void controller().seek(ms); };
  return <input className={css.nowInput} autoFocus aria-label="跳转到" defaultValue={formatTimecode(playbackStore.getState().timeMs, fps)} onFocus={(e) => e.target.select()} onBlur={() => setEditing(false)}
    onKeyDown={(e) => { if (e.key === 'Enter') submit(e.currentTarget.value); if (e.key === 'Escape') setEditing(false); }} />;
}

/** 音量表：仅播放时刷新 */
function Meter() {
  const ref = useRef<HTMLSpanElement>(null), playing = usePlayback((s) => s.playing);
  useEffect(() => {
    const bars = [...ref.current!.children] as HTMLElement[];
    if (!playing) { bars.forEach((b) => b.style.setProperty('--level', '0')); return undefined; }
    const hold = [0, 0];
    let frame = requestAnimationFrame(function tick() {
      const { left, right } = controller().getLevels();
      [left, right].forEach((v, i) => {
        const db = v > 0.001 ? 20 * Math.log10(v) : -60, level = Math.min(1, Math.max(0, (db + 60) / 60));
        hold[i] = Math.max(level, hold[i]! - 0.025);
        bars[i]!.style.setProperty('--level', hold[i]!.toFixed(3));
      });
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  return <span ref={ref} className={css.meter} aria-hidden><i /><i /></span>;
}
function VolumeButton() {
  const volume = usePlayback((s) => s.volume), muted = usePlayback((s) => s.muted), silent = muted || volume === 0;
  return (
    <PopoverButton placement="top" button={({ ref, toggle }) => <span ref={ref as React.RefObject<never>}><IconButton icon={silent ? VolumeX : volume < 0.5 ? Volume1 : Volume2} label="预览音量" onClick={toggle} /></span>}>
      {() => (
        <div className={css.volume}>
          <IconButton size="s" icon={silent ? VolumeX : Volume2} label={muted ? '取消静音' : '静音'} onClick={() => playbackStore.setState({ muted: !muted })} />
          <Slider label="预览音量" value={muted ? 0 : volume} min={0} max={1} step={0.01} origin={1} onPreview={(v) => playbackStore.setState({ volume: v, muted: false })} onCommit={(v) => playbackStore.setState({ volume: v, muted: false })} />
          <span>{Math.round((muted ? 0 : volume) * 100)}</span>
        </div>
      )}
    </PopoverButton>
  );
}
const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 4];
const ZOOMS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4];
function TextMenu({ label, text, items, className }: { label: string; text: string; items(): MenuItem[]; className?: string }) {
  return <MenuButton placement="bottom-end" items={items}>{({ ref, open, toggle }) => <button ref={ref} type="button" className={`${css.textButton} ${className ?? ''}`} aria-label={label} title={label} data-open={open || undefined} onClick={toggle}>{text}</button>}</MenuButton>;
}

/** 监看单个素材时：选取入点出点，把这一段加到时间线 */
function AssetBar({ asset, fps }: { asset: Asset; fps: number }) {
  const { inMs, outMs } = rangeOf(asset, useSession((s) => s.range)), track = useRef<HTMLDivElement>(null), head = useRef<HTMLSpanElement>(null), total = asset.durationMs;
  useEffect(() => {
    if (!total) return undefined;
    const show = () => { if (head.current) head.current.style.left = `${Math.min(100, (playbackStore.getState().timeMs / total) * 100)}%`; };
    show();
    return playbackStore.subscribe(show);
  }, [total]);
  const at = (clientX: number) => { const b = track.current!.getBoundingClientRect(); return Math.min(1, Math.max(0, (clientX - b.left) / b.width)) * total; };
  const drag = (e: React.PointerEvent, apply: (ms: number) => void) => {
    e.stopPropagation(); e.preventDefault();
    const move = (ev: PointerEvent) => apply(at(ev.clientX));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    apply(at(e.clientX));
  };
  const add = () => {
    const { sequenceId } = editorStore.getState();
    if (!total) { insertItems([{ kind: 'asset', assetId: asset.id }]); return; }
    const r = dispatch('add_clip', { assetId: asset.id, sequenceId, sourceStartMs: Math.round(inMs), sourceEndMs: Math.round(outMs) });
    if (r.ok) { selectClips([r.result.clipId]); toast.success('已添加到时间线'); }
  };
  return (
    <div className={css.assetBar} data-testid="asset-bar">
      {total > 0 && (
        <>
          <IconButton size="s" icon={ArrowLeftToLine} label="设为入点" keys="I" onClick={markIn} />
          <div ref={track} className={css.rangeTrack} onPointerDown={(e) => drag(e, (ms) => void controller().seek(ms))}>
            <span className={css.rangeFill} style={{ left: `${(inMs / total) * 100}%`, right: `${100 - (outMs / total) * 100}%` }} />
            <span className={css.rangeEdge} aria-label="入点" style={{ left: `${(inMs / total) * 100}%` }} onPointerDown={(e) => drag(e, (ms) => { const at = Math.min(ms, outMs - 1000 / fps); setRange(asset, { inMs: at }); void controller().seek(at); })} />
            <span className={css.rangeEdge} data-end aria-label="出点" style={{ left: `${(outMs / total) * 100}%` }} onPointerDown={(e) => drag(e, (ms) => { const at = Math.max(ms, inMs + 1000 / fps); setRange(asset, { outMs: at }); void controller().seek(at); })} />
            <span ref={head} className={css.rangeHead} />
          </div>
          <IconButton size="s" icon={ArrowRightToLine} label="设为出点" keys="O" onClick={markOut} />
          <span className={css.rangeText}>{((outMs - inMs) / 1000).toFixed(1)}s</span>
        </>
      )}
      <button type="button" className={css.assetAdd} onClick={add}><Plus size={13} strokeWidth={2.5} />添加到时间线</button>
    </div>
  );
}

const GUIDE = [['导入素材', '视频、照片、音乐都可以'], ['放到时间线', '点素材上的 +，或拖到下方'], ['剪辑并导出', '分割、删减，再加文字和音乐']] as const;
/** 空草稿时的三步说明，标出现在该做哪一步 */
function Guide() {
  const step = useEditor((s) => (Object.values(s.draft.assets).some((a) => ['video', 'image', 'audio'].includes(a.type)) ? 1 : 0));
  return <ol className={css.guideSteps} data-testid="guide" aria-label="开始剪辑的步骤">{GUIDE.map(([title, text], i) => <li key={title} data-now={i === step || undefined} data-done={i < step || undefined}><i>{i < step ? <Check size={13} strokeWidth={3} /> : i + 1}</i><b>{title}</b><span>{text}</span></li>)}</ol>;
}

export function Player() {
  const stage = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 }), [fullscreen, setFullscreen] = useState(false), [idle, setIdle] = useState(false), [dropping, setDropping] = useState(false);
  const canvas = useEditor((s) => s.draft.canvas), monitor = useEditor((s) => s.monitor), asset = useEditor((s) => (s.monitor.kind === 'asset' ? s.draft.assets[s.monitor.assetId] : undefined));
  const empty = useEditor((s) => s.monitor.kind === 'timeline' && s.draft.tracks.every((t) => !t.clips.length));
  const playing = usePlayback((s) => s.playing), durationMs = usePlayback((s) => s.durationMs), rate = usePlayback((s) => s.rate), buffering = usePlayback((s) => s.buffering), scrubbing = usePlayback((s) => s.scrubMs !== null);
  const zoom = useSession((s) => s.zoom), pan = useSession((s) => s.pan), grid = usePrefs((s) => s.guideGrid), safe = usePrefs((s) => s.safeArea), smooth = usePrefs((s) => s.smoothPreview), targeting = useSession((s) => s.targeting !== null);

  useEffect(() => {
    const observer = new ResizeObserver(([e]) => setArea({ width: e!.contentRect.width, height: e!.contentRect.height }));
    observer.observe(stage.current!);
    // 画布只能取一次 WebGL 上下文，因此每次挂载都新建
    const el = document.createElement('canvas');
    el.dataset.testid = 'preview-canvas';
    host.current!.append(el);
    controller().attach(el);
    const onFullscreen = () => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => { observer.disconnect(); document.removeEventListener('fullscreenchange', onFullscreen); controller().attach(null); el.remove(); };
  }, []);
  // 全屏播放时，指针静止片刻后隐藏控制条
  useEffect(() => {
    if (!fullscreen) { setIdle(false); return undefined; }
    let timer = 0;
    const wake = () => { setIdle(false); clearTimeout(timer); timer = window.setTimeout(() => setIdle(playbackStore.getState().playing), 2200); };
    wake();
    window.addEventListener('pointermove', wake); window.addEventListener('keydown', wake);
    return () => { clearTimeout(timer); window.removeEventListener('pointermove', wake); window.removeEventListener('keydown', wake); };
  }, [fullscreen, playing]);

  const pad = fullscreen ? { x: 0, y: 0 } : PADDING;
  const fit = Math.max(0.01, Math.min((area.width - pad.x * 2) / canvas.width, (area.height - pad.y * 2) / canvas.height)), scale = fullscreen ? fit : zoom ?? fit;
  const width = canvas.width * scale, height = canvas.height * scale;
  // 画面不超出舞台时居中；超出时可平移，但至少留一部分在视野内
  const limitX = Math.max(0, (width - area.width) / 2 + 40), limitY = Math.max(0, (height - area.height) / 2 + 40);
  const offset = zoom === null || fullscreen ? { x: 0, y: 0 } : { x: Math.min(limitX, Math.max(-limitX, pan.x)), y: Math.min(limitY, Math.max(-limitY, pan.y)) };
  const origin = { x: Math.round((area.width - width) / 2 + offset.x), y: Math.round((area.height - height) / 2 + offset.y) };
  useEffect(() => {
    if (!area.width) return;
    // 预览像素不必超过画布本身
    const d = Math.min(devicePixelRatio, 2), k = Math.min(1, canvas.width / (width * d)) * (smooth ? 0.5 : 1);
    controller().setViewport({ width: Math.max(2, Math.round(width * d * k)), height: Math.max(2, Math.round(height * d * k)) });
  }, [width, height, area.width, canvas.width, smooth]);
  const view = useRef({ scale, origin, area, fit });
  view.current = { scale, origin, area, fit };
  useEffect(() => {
    const el = stage.current!;
    const onWheel = (e: WheelEvent) => {
      const { scale: s, origin: o, area: a, fit: f } = view.current, session = sessionStore.getState();
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        // 以指针为中心缩放
        const next = Math.min(8, Math.max(f / 4, s * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.004))));
        const b = el.getBoundingClientRect(), px = e.clientX - b.left, py = e.clientY - b.top, cx = (px - o.x) / s, cy = (py - o.y) / s, c = editorStore.getState().draft.canvas;
        sessionStore.setState({ zoom: next, pan: { x: px - cx * next - (a.width - c.width * next) / 2, y: py - cy * next - (a.height - c.height * next) / 2 } });
      } else if (session.zoom !== null) sessionStore.setState({ pan: { x: session.pan.x - (e.shiftKey ? e.deltaY : e.deltaX), y: session.pan.y - (e.shiftKey ? 0 : e.deltaY) } });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  const panWithMiddle = (e: React.PointerEvent) => {
    if (e.button !== 1 || zoom === null) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY }, from = offset;
    const move = (ev: PointerEvent) => sessionStore.setState({ pan: { x: from.x + ev.clientX - start.x, y: from.y + ev.clientY - start.y } });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };

  /** 拖入画布：滤镜特效动画作用于指针下的元素；文字贴纸放在落点；素材按常规加入时间线 */
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); e.stopPropagation(); setDropping(false);
    const { items } = dragStore.getState();
    if (!items) { const files = [...e.dataTransfer.files]; if (files.length) void importFiles(files).then((ids) => { if (ids.length) insertItems(ids.map((assetId) => ({ kind: 'asset', assetId }))); }); return; }
    const b = stage.current!.getBoundingClientRect(), p = { x: (e.clientX - b.left - origin.x) / scale, y: (e.clientY - b.top - origin.y) / scale };
    if (editorStore.getState().monitor.kind !== 'timeline') setMonitor({ kind: 'timeline' });
    const hit = hitItem(canvasItems(playbackStore.getState().timeMs), p), calls = insertCalls(items);
    if (typeof calls !== 'string' && calls.length && calls.every((c) => c.name === 'add_sticker' || c.name === 'add_text')) {
      const x = Math.max(-0.5, Math.min(0.5, p.x / canvas.width - 0.5)), y = Math.max(-0.5, Math.min(0.5, p.y / canvas.height - 0.5));
      const r = dispatchAll(calls.map((c) => ({ ...c, params: { ...(c.params as object), x, y } })));
      if (r.ok) { const ids = r.results.map((v) => (v as { clipId: string }).clipId); selectClips(ids); if (ids.length === 1 && calls[0]!.name === 'add_text') presentText(ids[0]!); }
      return;
    }
    insertItems(items, hit && items.every((i) => i.kind === 'resource') ? { clipId: hit.clip.id } : {});
  };
  const compare = (on: boolean) => patchRenderOptions({ bypassLooks: on || undefined });
  const zoomText = zoom === null ? '适应' : `${Math.round(zoom * 100)}%`;
  return (
    <div className={css.player} data-fullscreen={fullscreen || undefined} data-idle={idle || undefined}>
      {!embed && <div className={css.header}>
        {asset ? <><span className={css.source}>素材预览</span><span className={css.sourceName} title={asset.name}>{asset.name}</span><IconButton size="s" icon={X} label="返回时间线画面" onClick={() => setMonitor({ kind: 'timeline' })} /></> : <span>播放器</span>}
        <span className={css.spacer} />
        <IconButton size="s" icon={Eye} label="按住对比原图（不含滤镜、特效、调色）" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); compare(true); }} onPointerUp={() => compare(false)} onPointerCancel={() => compare(false)} />
        <IconButton size="s" icon={Camera} label="导出静帧画面" disabled={!durationMs || monitor.kind === 'asset'} onClick={() => void saveFrame()} />
        <MenuButton placement="bottom-end" items={() => actionItems(actionsFor('playerMenu'))}>{({ ref, toggle }) => <span ref={ref as React.RefObject<never>}><IconButton size="s" icon={Settings2} label="预览设置" onClick={toggle} /></span>}</MenuButton>
      </div>}
      <div ref={stage} className={css.stage} data-dropping={dropping || undefined} onPointerDown={panWithMiddle}
        onDragOver={(e) => { e.preventDefault(); setDropping(true); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }} onDrop={onDrop}>
        <div ref={host} className={css.canvas} style={{ left: origin.x, top: origin.y, width, height }} />
        {grid && !fullscreen && <div className={css.grid} style={{ left: origin.x, top: origin.y, width, height }} />}
        {safe && !fullscreen && <div className={css.safe} style={{ left: origin.x, top: origin.y, width, height }}><i /><i /></div>}
        {area.width > 0 && !fullscreen && <div style={scrubbing && !targeting ? { visibility: 'hidden' } : undefined}><CanvasOverlay origin={origin} scale={scale} area={area} /></div>}
        {fullscreen && <div className={css.fullHit} onClick={() => controller().toggle()} onDoubleClick={toggleFullscreen} />}
        {empty && !embed && !dropping && !fullscreen && <Guide />}
        {!asset && !fullscreen && <RecorderHost />}
        {!asset && <StillBadge />}
        {dropping && <div className={css.hint} data-drop>松开添加到时间线</div>}
        {playing && buffering && <span className={css.buffering}><Spinner /></span>}
      </div>
      {asset && <AssetBar asset={asset} fps={canvas.fps} />}
      {!embed && <div className={css.controls}>
        <div className={css.time}><CurrentTime fps={canvas.fps} /><i>/</i><span data-testid="total-time">{formatTimecode(durationMs, canvas.fps)}</span></div>
        <div className={css.transport}>
          <IconButton icon={StepBack} label="上一帧" keys="←" onClick={() => controller().step(-1)} />
          <IconButton icon={playing ? Pause : Play} iconSize={20} className={css.play} label={playing ? '暂停' : '播放'} keys="空格" disabled={!durationMs} onClick={() => { stopShuttle(); controller().toggle(); }} />
          <IconButton icon={StepForward} label="下一帧" keys="→" onClick={() => controller().step(1)} />
        </div>
        <div className={css.tools}>
          <Meter /><VolumeButton />
          <TextMenu className={css.optional} label="预览倍速" text={`${rate}x`} items={() => RATES.map((r) => ({ label: `${r}x`, checked: r === rate, onSelect: () => playbackStore.setState({ rate: r }) }))} />
          {!fullscreen && <TextMenu className={css.optional} label="预览缩放" text={zoomText} items={() => [{ label: '适应窗口', checked: zoom === null, onSelect: () => setZoom(null) }, { type: 'separator' }, ...ZOOMS.map((z): MenuItem => ({ label: `${z * 100}%`, checked: zoom === z, onSelect: () => setZoom(z) }))]} />}
          {!fullscreen && <TextMenu label="画布比例" text={canvas.ratio === 'original' ? '比例' : RATIO_LABELS[canvas.ratio]} items={() => RATIO_LIST.map((r): MenuItem => ({ label: RATIO_HINTS[r] ? `${RATIO_LABELS[r]}  ${RATIO_HINTS[r]}` : RATIO_LABELS[r], checked: r === canvas.ratio, onSelect: () => void applyRatio(r) }))} />}
          <IconButton icon={fullscreen ? Minimize : Maximize} label={fullscreen ? '退出全屏' : '全屏预览'} onClick={toggleFullscreen} />
        </div>
      </div>}
    </div>
  );
}
