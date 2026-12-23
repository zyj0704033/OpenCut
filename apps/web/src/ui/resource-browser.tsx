import { KIND_LABELS, catalog, type Resource, type ResourceKind } from '@opencut/core';
import { Plus, Star } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { beginDrag, insertItems, type InsertTarget } from '@/app/insert.ts';
import { services } from '@/app/services.ts';
import { toggleFavorite, useUi } from '@/store';
import { Empty, SearchInput } from './basic.tsx';

export interface ResourceBrowserProps {
  kinds: ResourceKind[];
  /** 额外筛选，如动画 slot */
  filter?: (r: Resource) => boolean;
  /** 自定义缩略图；缺省对渲染类资源用 RenderEngine.drawPreview，悬停播放动态效果 */
  thumbnail?: (r: Resource, state: { hovered: boolean }) => ReactNode;
  /** 点「+」或双击；缺省加到时间线 */
  onPick?: (r: Resource) => void;
  /** 当前已应用的资源 ID，高亮显示 */
  activeId?: string | null;
  /** 能否拖到时间线 */
  draggable?: boolean;
  minCardWidth?: number;
  /** 单击即应用（用于属性面板中的选择器） */
  pickOnClick?: boolean;
  /** 列表顶部的额外内容 */
  header?: ReactNode;
  target?: InsertTarget;
}
const FAVORITES = '收藏', RECENT = '最近', ALL = '全部';

/** 资源面板通用浏览器：分类、搜索、收藏、最近、悬停预览、拖放、点击添加 */
export function ResourceBrowser({ kinds, filter, thumbnail, onPick, activeId, draggable = true, minCardWidth = 76, pickOnClick, header, target }: ResourceBrowserProps) {
  const [text, setText] = useState('');
  const [category, setCategory] = useState(ALL);
  const search = useDeferredValue(text);
  const favorites = useUi((s) => s.favorites), recents = useUi((s) => s.recents);
  const key = kinds.join();
  const all = useMemo(() => catalog.search({ kind: key.split(',') as ResourceKind[], ...(filter ? { where: filter } : {}) }), [key, filter]);
  const groups = useMemo((): [string, Resource[]][] => {
    if (search.trim()) return [[`“${search.trim()}” 的结果`, catalog.search({ kind: key.split(',') as ResourceKind[], text: search, ...(filter ? { where: filter } : {}) })]];
    const byIds = (ids: string[]) => ids.map((id) => all.find((r) => r.id === id)).filter((r) => r !== undefined);
    if (category === FAVORITES) return [['', byIds(favorites)]];
    if (category === RECENT) return [['', byIds(recents)]];
    const categories = [...new Set(all.map((r) => r.category))];
    return categories.filter((c) => category === ALL || c === category).map((c) => [category === ALL ? c : '', all.filter((r) => r.category === c)]);
  }, [all, search, category, favorites, recents, key, filter]);
  const tabs = [ALL, ...(favorites.some((id) => all.some((r) => r.id === id)) ? [FAVORITES] : []), ...(recents.some((id) => all.some((r) => r.id === id)) ? [RECENT] : []), ...new Set(all.map((r) => r.category))];
  const pick = onPick ?? ((r: Resource) => { insertItems([{ kind: 'resource', resourceId: r.id }], target); });
  return (
    <div className="ui-resources">
      <div className="ui-resources-bar"><SearchInput value={text} onChange={setText} placeholder={`搜索${KIND_LABELS[kinds[0]!]}`} /></div>
      {header}
      <div className="ui-resources-main">
        {!search.trim() && tabs.length > 2 && <div className="ui-resources-cats" role="tablist">{tabs.map((t) => <button key={t} type="button" role="tab" aria-selected={t === category} onClick={() => setCategory(t)}>{t}</button>)}</div>}
        <div className="ui-resources-list">
          {groups.every(([, list]) => !list.length) && <Empty>没有找到相关内容</Empty>}
          {groups.map(([title, list]) => list.length > 0 && (
            <div key={title || 'only'}>
              {title && <h3>{title}</h3>}
              <div className="ui-resources-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${minCardWidth}px, 1fr))` }}>
                {list.map((r) => <Card key={r.id} resource={r} active={r.id === activeId} favorite={favorites.includes(r.id)} draggable={draggable} thumbnail={thumbnail} pickOnClick={pickOnClick} onPick={() => pick(r)} />)}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Card({ resource, active, favorite, draggable, thumbnail, pickOnClick, onPick }: { resource: Resource; active: boolean; favorite: boolean; draggable: boolean; thumbnail?: ResourceBrowserProps['thumbnail']; pickOnClick?: boolean; onPick(): void }) {
  const [hovered, setHovered] = useState(false);
  return (
    <div className="ui-card" data-active={active || undefined} data-resource={resource.id} title={resource.description} tabIndex={0} role="button" aria-label={resource.name}
      draggable={draggable} onDragStart={(e) => beginDrag(e, [{ kind: 'resource', resourceId: resource.id }], resource.name)}
      onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
      onClick={pickOnClick ? onPick : undefined} onDoubleClick={pickOnClick ? undefined : onPick} onKeyDown={(e) => { if (e.key === 'Enter') onPick(); }}>
      <div className="ui-card-thumb">
        {thumbnail?.(resource, { hovered }) ?? <RenderThumb resource={resource} hovered={hovered} />}
        <button type="button" className="ui-card-fav" data-on={favorite || undefined} aria-label={favorite ? '取消收藏' : '收藏'} onClick={(e) => { e.stopPropagation(); toggleFavorite(resource.id); }} onDoubleClick={(e) => e.stopPropagation()}><Star size={13} fill={favorite ? 'currentColor' : 'none'} /></button>
        {!pickOnClick && <button type="button" className="ui-card-add" aria-label={`添加${resource.name}`} onClick={(e) => { e.stopPropagation(); onPick(); }} onDoubleClick={(e) => e.stopPropagation()}><Plus size={14} strokeWidth={2.6} /></button>}
      </div>
      <div className="ui-card-name">{resource.name}</div>
    </div>
  );
}
/** 渲染类资源的缩略图：进入视口才画，悬停时循环播放 */
function RenderThumb({ resource, hovered }: { resource: Resource; hovered: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [supported, setSupported] = useState(true);
  useEffect(() => {
    const canvas = ref.current!;
    const draw = (p: number) => services().render.drawPreview(resource.id, {}, canvas, p);
    if (hovered) {
      const period = 'defaultDurationMs' in resource ? resource.defaultDurationMs + 500 : 2000, start = performance.now();
      let frame = requestAnimationFrame(function tick(now) { draw(Math.min(1, ((now - start) % period) / (period - 500 || period))); frame = requestAnimationFrame(tick); });
      return () => cancelAnimationFrame(frame);
    }
    const observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { observer.disconnect(); setSupported(draw(0.5)); } });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [resource, hovered]);
  return <>{<canvas ref={ref} width={160} height={160} style={{ visibility: supported ? 'visible' : 'hidden' }} />}</>;
}
