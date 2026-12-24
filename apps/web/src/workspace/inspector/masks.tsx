import { MASK_MODES, MASK_MODE_LABELS, MAX_MASKS, call, catalog, type Mask, type MaskMode, type PictureClip } from '@opencut/core';
import { ArrowDown, ArrowUp, Copy, Ellipsis, Eye, EyeOff, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect } from 'react';
import { dispatch, dispatchAll, useEditor } from '@/store';
import { Button, IconButton, MenuButton, PopoverButton, Section, Segmented, openContextMenu, promptDialog, toast, type MenuItem } from '@/ui';
import { currentMask } from '../player/mask-handles.tsx';
import { sessionStore, useSession } from '../state.ts';
import { FollowSection } from './motion.tsx';
import { KeyframeToggle, PropertyRow, Row } from './rows.tsx';
import { ResourceGrid, ResourceThumb } from './resource-grid.tsx';
import css from './inspector.module.css';

const KEYS = ['x', 'y', 'width', 'height', 'rotation', 'feather'] as const;
const nameOf = (id: string) => catalog.get(id)?.name ?? '蒙版';
export const maskTitle = (m: Mask, i: number): string => m.name || `${nameOf(m.resourceId)} ${i + 1}`;
const choose = (maskId: string | null) => sessionStore.setState({ maskId });

export function MaskPage({ clips }: { clips: readonly PictureClip[] }) {
  const clip = clips[0]!, ids = clips.map((c) => c.id), chosen = useSession((s) => s.maskId), mask = currentMask(clip.masks, chosen), single = clips.length === 1, masked = clips.filter((c) => c.masks.length);
  useEffect(() => () => choose(null), []);
  const pick = (resourceId: string) => {
    const label = `蒙版：${nameOf(resourceId)}`;
    // 单选时只改当前这一个，保留其余蒙版；多选时统一成同一个
    if (single && mask) dispatch('update_mask', { clipId: clip.id, maskId: mask.id, mask: { resourceId } }, { label }); else dispatch('set_mask', { clipIds: ids, mask: { resourceId } }, { label });
  };
  const add = (resourceId: string) => { const r = dispatch('add_mask', { clipIds: [clip.id], mask: { resourceId } }, { label: `添加${nameOf(resourceId)}蒙版` }); if (r.ok) choose(r.result.maskIds[0]!); };
  const path = (key: string) => `masks.${single && mask ? mask.id : 0}.${key}`;
  return (
    <>
      <div className={css.block}><ResourceGrid resources={catalog.list('mask')} activeId={mask?.resourceId ?? null} onPick={pick} onNone={() => mask && dispatch('set_mask', { clipIds: ids, mask: null }, { label: '移除全部蒙版' })} /></div>
      {single && mask && (
        <Section title="蒙版列表" actions={<PopoverButton placement="left-start" button={({ ref, toggle }) => <span ref={ref as React.RefObject<never>}><Button size="s" icon={Plus} disabled={clip.masks.length >= MAX_MASKS} onClick={toggle}>添加</Button></span>}>
          {(close) => <div className={css.maskPicker}><ResourceGrid resources={catalog.list('mask')} activeId="" onPick={(id) => { close(); add(id); }} /></div>}</PopoverButton>}>
          <div role="listbox" aria-label="蒙版列表" className={css.masks}>{clip.masks.map((m, i) => <MaskItem key={m.id} clip={clip} mask={m} index={i} active={m.id === mask.id} />)}</div>
          {clip.masks.length === 1 && <p className={css.tip}>可以再添加几个形状，用相加、相减、相交拼出想要的区域。</p>}
        </Section>
      )}
      {mask && <MaskParams clips={masked} mask={mask} index={clip.masks.indexOf(mask)} path={path} />}
      {single && mask && <FollowSection key={mask.id} clip={clip} mask={mask} />}
    </>
  );
}

function MaskItem({ clip, mask, index, active }: { clip: PictureClip; mask: Mask; index: number; active: boolean }) {
  const resource = catalog.getOf('mask', mask.resourceId), title = maskTitle(mask, index), update = (patch: Partial<Mask>, label: string) => dispatch('update_mask', { clipId: clip.id, maskId: mask.id, mask: patch }, { label });
  const move = (to: number) => dispatch('update_mask', { clipId: clip.id, maskId: mask.id, index: to }, { label: '调整蒙版顺序' });
  const copy = () => {
    if (clip.masks.length >= MAX_MASKS) { toast.info(`每个片段最多 ${MAX_MASKS} 个蒙版`); return; }
    const { id: _id, follow: _follow, name: _name, ...rest } = mask, r = dispatch('add_mask', { clipIds: [clip.id], mask: { ...rest, x: Math.min(5, mask.x + 0.05), y: Math.min(5, mask.y + 0.05) }, index: index + 1 }, { label: '复制蒙版' });
    if (r.ok) choose(r.result.maskIds[0]!);
  };
  const menu = (): MenuItem[] => [
    { label: '重命名…', icon: Pencil, onSelect: () => void promptDialog('重命名蒙版', title).then((name) => { if (name) update({ name }, '重命名蒙版'); }) },
    { label: '复制蒙版', icon: Copy, onSelect: copy },
    { label: '上移', icon: ArrowUp, disabled: index === 0, onSelect: () => { move(index - 1); } },
    { label: '下移', icon: ArrowDown, disabled: index === clip.masks.length - 1, onSelect: () => { move(index + 1); } },
    { type: 'separator' },
    { label: '删除蒙版', icon: Trash2, danger: true, onSelect: () => { dispatch('remove_mask', { clipId: clip.id, maskId: mask.id }); } },
  ];
  return (
    <div className={css.maskItem} role="option" aria-selected={active} data-mask={mask.id} data-active={active || undefined} data-off={!mask.enabled || undefined} onClick={() => choose(mask.id)} onContextMenu={(e) => { choose(mask.id); openContextMenu(e, menu()); }}>
      <span className={css.maskThumb}>{resource && <ResourceThumb resource={resource} />}</span>
      <b title={title}>{title}</b>
      {index > 0 && <small>{MASK_MODE_LABELS[mask.mode]}</small>}
      <IconButton size="s" icon={mask.enabled ? Eye : EyeOff} label={mask.enabled ? '停用蒙版' : '启用蒙版'} onClick={(e) => { e.stopPropagation(); update({ enabled: !mask.enabled }, mask.enabled ? '停用蒙版' : '启用蒙版'); }} />
      <span onClick={(e) => e.stopPropagation()}><MenuButton placement="bottom-end" items={menu}>{({ ref, toggle }) => <span ref={ref as React.RefObject<never>}><IconButton size="s" icon={Ellipsis} label="更多蒙版操作" onClick={toggle} /></span>}</MenuButton></span>
    </div>
  );
}

function MaskParams({ clips, mask, index, path }: { clips: readonly PictureClip[]; mask: Mask; index: number; path(key: string): string }) {
  const canvas = useEditor((s) => s.draft.canvas), resource = catalog.getOf('mask', mask.resourceId), linear = mask.resourceId === 'mask_linear', band = mask.resourceId === 'mask_mirror', many = clips.length === 1 && clips[0]!.masks.length > 1;
  const reset = () => dispatchAll(clips.map((c) => { const m = c.masks.find((x) => x.id === mask.id) ?? c.masks[0]!; return call('update_mask', { clipId: c.id, maskId: m.id, mask: { x: 0, y: 0, width: 0.5, height: 0.5, rotation: 0, feather: 0, roundness: 0, invert: false, opacity: 1, ...resource?.defaults } }); }), { label: '重置蒙版' });
  return (
    <Section title={many ? maskTitle(mask, index) : `${resource?.name ?? ''}蒙版`} actions={<><button type="button" className={css.textAction} onClick={reset}>重置</button><KeyframeToggle clips={clips} paths={KEYS.map(path)} label="蒙版" /></>}>
      {many && index > 0 && <Row label="合并方式"><Segmented<MaskMode> label="合并方式" value={mask.mode} options={MASK_MODES.map((value) => ({ value, label: MASK_MODE_LABELS[value] }))} onChange={(mode) => dispatch('update_mask', { clipId: clips[0]!.id, maskId: mask.id, mask: { mode } }, { label: `蒙版${MASK_MODE_LABELS[mode]}` })} /></Row>}
      <PropertyRow clips={clips} path={path('x')} label="位置 X" range={[-0.5, 0.5]} unit={{ factor: canvas.width, digits: 0 }} />
      <PropertyRow clips={clips} path={path('y')} label="位置 Y" range={[-0.5, 0.5]} unit={{ factor: canvas.height, digits: 0 }} />
      <PropertyRow clips={clips} path={path('rotation')} label="旋转" range={[-180, 180]} />
      {!linear && !band && <PropertyRow clips={clips} path={path('width')} label="宽度" range={[0, 1.5]} />}
      {!linear && <PropertyRow clips={clips} path={path('height')} label={band ? '间距' : '高度'} range={[0, 1.5]} />}
      <PropertyRow clips={clips} path={path('feather')} />
      {resource?.supportsRoundness && <PropertyRow clips={clips} path={path('roundness')} />}
      <PropertyRow clips={clips} path={path('opacity')} label="强度" />
      <PropertyRow clips={clips} path={path('invert')} label="反转" />
      <p className={css.tip}>也可以直接在画面上拖动蒙版、改大小、旋转和羽化。</p>
    </Section>
  );
}
