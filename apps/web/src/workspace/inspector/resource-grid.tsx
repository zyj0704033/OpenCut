import { catalog, createDraft, defaultParams, layerForClip, makeClip, resolveParams, type Draft, type Resource, type SceneLayer, type TextClip } from '@opencut/core';
import { Ban, Check } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { services } from '@/app/services.ts';
import css from './inspector.module.css';

const SIZE = 144;
let textDraft: Draft | null = null;
/** 文字动画缩略图：用真实的文字渲染器画一小段示例文字 */
function drawText(resource: Extract<Resource, { kind: 'animation' }>, target: HTMLCanvasElement, progress: number): boolean {
  const { content } = services(), size = 480;
  textDraft ??= { ...createDraft({ id: 'thumb' }), canvas: { ...createDraft({ id: 'thumb' }).canvas, width: size, height: size } };
  const durationMs = resource.slot === 'loop' ? resource.defaultDurationMs : resource.defaultDurationMs + 400;
  const at = resource.slot === 'loop' ? progress * durationMs : resource.slot === 'in' ? progress * resource.defaultDurationMs : 400 + progress * resource.defaultDurationMs;
  const clip = makeClip({ id: `thumb_${resource.id}`, type: 'text', startMs: 0, durationMs: Math.max(1, Math.round(durationMs)), text: { content: '文字', style: { fontSize: 34, bold: true } }, animations: { [resource.slot]: { resourceId: resource.id, durationMs: resource.defaultDurationMs, params: defaultParams(resource) } } });
  const layer = layerForClip(textDraft, clip, Math.min(durationMs - 1, at)) as SceneLayer<TextClip>;
  const raster = content.render(textDraft, layer, { width: target.width, height: target.height });
  const g = target.getContext('2d')!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, target.width, target.height);
  if (!raster) { void content.prepare(textDraft, [layer]); return false; }
  const k = target.width / size / raster.resolution;
  g.setTransform(k, 0, 0, k, target.width / 2 - raster.originX * k, target.height / 2 - raster.originY * k);
  g.drawImage(raster.source, 0, 0);
  g.setTransform(1, 0, 0, 1, 0, 0);
  return true;
}
const draw = (r: Resource, target: HTMLCanvasElement, progress: number): boolean =>
  r.kind === 'animation' && r.target === 'text' ? drawText(r, target, progress) : services().render.drawPreview(r.id, resolveParams(r, {}), target, progress);

/** 资源示意图：进入视口才画，悬停时循环播放 */
export function ResourceThumb({ resource, play }: { resource: Resource; play?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null), [drawn, setDrawn] = useState(true);
  useEffect(() => {
    const canvas = ref.current!;
    if (play) {
      const length = 'defaultDurationMs' in resource ? Math.max(400, resource.defaultDurationMs) : 2000, period = length + 450, start = performance.now();
      let frame = requestAnimationFrame(function tick(now) { draw(resource, canvas, Math.min(1, ((now - start) % period) / length)); frame = requestAnimationFrame(tick); });
      return () => cancelAnimationFrame(frame);
    }
    let retry = 0;
    const still = resource.kind === 'animation' && resource.slot !== 'loop' ? (resource.slot === 'in' ? 0.6 : 0.4) : 0.5;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      const ok = draw(resource, canvas, still);
      setDrawn(ok);
      // 文字缩略图首次需等字体就绪
      if (!ok) retry = window.setTimeout(() => setDrawn(draw(resource, canvas, still)), 300);
    });
    observer.observe(canvas);
    return () => { observer.disconnect(); clearTimeout(retry); };
  }, [resource, play]);
  return <canvas ref={ref} width={SIZE} height={SIZE} style={{ visibility: drawn ? 'visible' : 'hidden' }} />;
}

export interface Tile { id: string; name: string; hint?: string; thumb: (hovered: boolean) => ReactNode }
export function TileGrid({ tiles, activeId, onPick, onNone, noneLabel = '无', columns = 4 }: { tiles: readonly Tile[]; activeId: string | null; onPick(id: string): void; onNone?: () => void; noneLabel?: string; columns?: number }) {
  return (
    <div className={css.tiles} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${Math.floor(272 / columns)}px, 1fr))` }}>
      {onNone && <button type="button" className={css.tile} data-active={activeId === null || undefined} onClick={onNone}><span className={css.tileThumb}><Ban size={18} strokeWidth={1.5} /></span><span className={css.tileName}>{noneLabel}</span></button>}
      {tiles.map((t) => <TileButton key={t.id} tile={t} active={t.id === activeId} onPick={() => onPick(t.id)} />)}
    </div>
  );
}
function TileButton({ tile, active, onPick }: { tile: Tile; active: boolean; onPick(): void }) {
  const [hovered, setHovered] = useState(false);
  return (
    <button type="button" className={css.tile} data-tile={tile.id} data-active={active || undefined} title={tile.hint} aria-pressed={active} onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)} onClick={onPick}>
      <span className={css.tileThumb}>{tile.thumb(hovered)}{active && <i className={css.tileCheck}><Check size={10} strokeWidth={3.5} /></i>}</span><span className={css.tileName}>{tile.name}</span>
    </button>
  );
}
/** 资源选择网格，分类多于一个时显示分类条 */
export function ResourceGrid({ resources, activeId, onPick, onNone, columns }: { resources: readonly Resource[]; activeId: string | null; onPick(id: string): void; onNone?: () => void; columns?: number }) {
  const categories = useMemo(() => [...new Set(resources.map((r) => r.category))], [resources]);
  const [category, setCategory] = useState<string | null>(null), current = category && categories.includes(category) ? category : null;
  const shown = current ? resources.filter((r) => r.category === current) : resources;
  return (
    <>
      {categories.length > 1 && resources.length > 8 && <div className={css.chips} role="tablist">{[null, ...categories].map((c) => <button key={c ?? ''} type="button" role="tab" aria-selected={c === current} onClick={() => setCategory(c)}>{c ?? '全部'}</button>)}</div>}
      <TileGrid tiles={shown.map((r) => ({ id: r.id, name: r.name, hint: r.description, thumb: (h) => <ResourceThumb resource={r} play={h} /> }))} activeId={activeId} onPick={onPick} onNone={onNone} columns={columns} />
    </>
  );
}
export const resourceName = (id: string): string => catalog.get(id)?.name ?? id;
