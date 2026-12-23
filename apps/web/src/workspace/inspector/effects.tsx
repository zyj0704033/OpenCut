import { call, catalog, isPictureClip, type Clip, type Effect, type EffectClip, type FilterClip, type PictureClip, type ResourceKind, type StickerClip } from '@opencut/core';
import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, Replace, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { dispatch, dispatchAll, markRecent } from '@/store';
import { Button, Empty, IconButton, PopoverButton, ResourceBrowser, Section } from '@/ui';
import { PropertyRow } from './rows.tsx';
import { ResourceThumb } from './resource-grid.tsx';
import css from './inspector.module.css';

/** 弹出资源浏览器选择一个资源 */
export function ResourcePicker({ kind, activeId, onPick, block, children }: { kind: ResourceKind; activeId?: string | null; block?: boolean; onPick(id: string): void; children(open: () => void): ReactNode }) {
  return (
    <PopoverButton placement="left-start" button={({ ref, toggle }) => <span ref={ref as React.RefObject<never>} style={{ display: block ? 'flex' : 'inline-flex' }}>{children(toggle)}</span>}>
      {() => <div className={css.browser}><ResourceBrowser kinds={[kind]} pickOnClick draggable={false} activeId={activeId ?? null} onPick={(r) => { markRecent(r.id); onPick(r.id); }} /></div>}
    </PopoverButton>
  );
}
function Card({ resourceId, note, children }: { resourceId: string; note?: string; children?: ReactNode }) {
  const resource = catalog.get(resourceId);
  return (
    <div className={css.card}>
      <span className={css.cardThumb}>{resource && <ResourceThumb resource={resource} />}</span>
      <span className={css.cardText}><b>{resource?.name ?? '未知资源'}</b><small title={resource?.description}>{note ?? resource?.description}</small></span>
      {children}
    </div>
  );
}
const paramPaths = (resourceId: string, prefix: string) => (catalog.get(resourceId)?.params ?? []).map((p) => `${prefix}.${p.key}`);

/** 特效：特效轨片段的参数，或画面片段上挂的特效列表 */
export function EffectsTab({ clips }: { clips: readonly Clip[] }) {
  const first = clips[0]!;
  if (first.type === 'effect') {
    const same = (clips as readonly EffectClip[]).filter((c) => c.resourceId === first.resourceId), paths = paramPaths(first.resourceId, 'params');
    return (
      <Section title="特效参数">
        <Card resourceId={first.resourceId}><ResourcePicker kind="effect" activeId={first.resourceId} onPick={(resourceId) => dispatchAll(clips.map((c) => call('update_effect', { clipId: c.id, resourceId })), { label: '替换特效' })}>{(open) => <IconButton icon={Replace} label="替换特效" onClick={open} />}</ResourcePicker></Card>
        {paths.map((p) => <PropertyRow key={p} clips={same} path={p} />)}
        <p className={css.tip}>作用于下方所有画面；拖到某个片段上则只影响该片段。</p>
      </Section>
    );
  }
  const clip = first as PictureClip;
  if (clips.length > 1) return <Empty>多选时不能逐项调整特效参数<br />请单独选中一个片段</Empty>;
  const move = (fx: Effect, index: number) => dispatch('update_effect', { clipId: clip.id, effectId: fx.id, index }, { label: '调整特效顺序' });
  return (
    <>
      {clip.effects.map((fx, i) => (
        <div key={fx.id} className={css.effect} data-off={!fx.enabled || undefined} data-effect={fx.id}>
          <Card resourceId={fx.resourceId}>
            {clip.effects.length > 1 && <><IconButton size="s" icon={ArrowUp} label="提前作用" disabled={i === 0} onClick={() => move(fx, i - 1)} /><IconButton size="s" icon={ArrowDown} label="推后作用" disabled={i === clip.effects.length - 1} onClick={() => move(fx, i + 1)} /></>}
            <IconButton size="s" icon={fx.enabled ? Eye : EyeOff} label={fx.enabled ? '停用' : '启用'} onClick={() => dispatch('update_effect', { clipId: clip.id, effectId: fx.id, enabled: !fx.enabled }, { label: fx.enabled ? '停用特效' : '启用特效' })} />
            <IconButton size="s" icon={Trash2} label="移除特效" onClick={() => dispatch('remove_effect', { clipId: clip.id, effectId: fx.id })} />
          </Card>
          {fx.enabled && paramPaths(fx.resourceId, `effects.${fx.id}.params`).map((p) => <PropertyRow key={p} clips={clips} path={p} />)}
        </div>
      ))}
      <div style={{ padding: 14 }}><ResourcePicker block kind="effect" onPick={(resourceId) => dispatch('add_effect', { clipIds: [clip.id], resourceId })}>{(open) => <Button block icon={Plus} onClick={open}>添加特效</Button>}</ResourcePicker></div>
    </>
  );
}

/** 滤镜：滤镜轨片段，或画面片段自带的滤镜 */
export function FilterTab({ clips }: { clips: readonly Clip[] }) {
  const first = clips[0]!, resourceId = first.type === 'filter' ? first.resourceId : isPictureClip(first) ? first.filter?.resourceId : undefined, ids = clips.map((c) => c.id);
  const own = clips.filter((c): c is PictureClip | FilterClip => c.type === 'filter' || (isPictureClip(c) && c.filter !== null));
  if (!resourceId) return null;
  return (
    <Section title="滤镜">
      <Card resourceId={resourceId}>
        <ResourcePicker kind="filter" activeId={resourceId} onPick={(id) => dispatch('set_filter', { clipIds: ids, resourceId: id }, { label: `滤镜：${catalog.get(id)!.name}` })}>{(open) => <IconButton icon={Replace} label="替换滤镜" onClick={open} />}</ResourcePicker>
        {first.type !== 'filter' && <IconButton icon={Trash2} label="移除滤镜" onClick={() => dispatch('set_filter', { clipIds: ids, resourceId: null }, { label: '移除滤镜' })} />}
      </Card>
      <PropertyRow clips={own} path={first.type === 'filter' ? 'intensity' : 'filter.intensity'} label="强度" />
    </Section>
  );
}

export function StickerTab({ clips }: { clips: readonly Clip[] }) {
  const first = clips[0] as StickerClip, same = (clips as readonly StickerClip[]).filter((c) => c.resourceId === first.resourceId);
  return <Section title="贴纸参数">{paramPaths(first.resourceId, 'params').map((p) => <PropertyRow key={p} clips={same} path={p} />)}</Section>;
}
