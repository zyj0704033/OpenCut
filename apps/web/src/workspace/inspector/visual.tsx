import {
  BLEND_MODES, BLEND_MODE_LABELS, ChromaKeySchema, CutoutSchema, boxBounds, call, catalog, clipBox, evaluateClip, isPictureClip, isVisualClip,
  type Background, type BlendMode, type Clip, type CommandCall, type Cutout, type Mask, type PictureClip, type VisualClip,
} from '@opencut/core';
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical, Crop, Expand, FlipHorizontal2, FlipVertical2, ImagePlus, Maximize, Pipette, RotateCcwSquare, Shrink, type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { importFiles, pickFiles } from '@/app/import.ts';
import { cancelPreview, dispatch, dispatchAll, editorStore, preview, useEditor } from '@/store';
import { Button, ColorField, IconButton, NumberField, Section, Segmented, Select, Switch } from '@/ui';
import { alignDelta, tidyAll, type Align } from '../lib/gesture.ts';
import { openCrop } from '../player/crop-dialog.tsx';
import { fitClips, timeWithin } from '../player/actions.ts';
import { contentSize, isMainClip } from '../player/canvas-items.ts';
import { sessionStore, useSession, type VisualPage } from '../state.ts';
import { propertyCalls, resetProperties, setProperties, useLiveEdit } from './edit.ts';
import { AssetThumb } from '../media/asset-thumb.tsx';
import { KeyframeToggle, PropertyRow, Row, ValueRow, useProperty } from './rows.tsx';
import { ResourceGrid } from './resource-grid.tsx';
import css from './inspector.module.css';

type TabProps = { clips: readonly Clip[] };
const TRANSFORM = ['transform.x', 'transform.y', 'transform.scale', 'transform.rotation'] as const;

export function VisualTab({ clips }: TabProps) {
  const page = useSession((s) => s.visualPage), pictures = clips.every(isPictureClip) ? (clips as readonly PictureClip[]) : null;
  // 画布背景只对主轨片段有意义
  const onMain = useEditor((s) => s.sequenceId && Boolean(pictures) && clips.every((c) => isMainClip(c.id)));
  if (!pictures) return <BasicPage clips={clips as readonly VisualClip[]} />;
  const pages: { value: VisualPage; label: string }[] = [{ value: 'basic', label: '基础' }, { value: 'cutout', label: '抠像' }, { value: 'mask', label: '蒙版' }, ...(onMain ? [{ value: 'background' as const, label: '背景' }] : [])];
  const current = pages.some((p) => p.value === page) ? page : 'basic';
  return (
    <>
      <div className={css.pages}><Segmented label="画面分类" value={current} options={pages} onChange={(v) => sessionStore.setState({ visualPage: v })} /></div>
      {current === 'basic' && <BasicPage clips={pictures} />}
      {current === 'cutout' && <CutoutPage clips={pictures} />}
      {current === 'mask' && <MaskPage clips={pictures} />}
      {current === 'background' && <BackgroundPage clips={pictures} />}
    </>
  );
}

function PositionField({ clips, axis }: { clips: readonly Clip[]; axis: 'x' | 'y' }) {
  const path = `transform.${axis}`, { value, mixed } = useProperty(clips, path), size = useEditor((s) => (axis === 'x' ? s.draft.canvas.width : s.draft.canvas.height));
  const live = useLiveEdit<number>((v) => propertyCalls(clips, { [path]: v / size }), '移动位置');
  return <NumberField prefix={axis.toUpperCase()} label={`位置 ${axis.toUpperCase()}`} value={(value as number) * size} mixed={mixed} min={-10 * size} max={10 * size} step={1} digits={0} width={84} {...live} />;
}
function BasicPage({ clips }: { clips: readonly VisualClip[] }) {
  const first = clips[0]!, freeScale = useSession((s) => s.freeScale), pictures = clips.filter(isPictureClip);
  const stretched = clips.some((c) => Math.abs(c.transform.stretchX - 1) > 1e-6 || Math.abs(c.transform.stretchY - 1) > 1e-6 || c.keyframes['transform.stretchX'] || c.keyframes['transform.stretchY']);
  const free = freeScale || stretched, blend = useProperty(clips, 'blendMode');
  const align = (to: Align) => {
    const { draft } = editorStore.getState();
    dispatchAll(clips.map((clip) => {
      const at = timeWithin(clip), now = evaluateClip(clip, at - clip.startMs), d = alignDelta(boxBounds(clipBox(now, draft.canvas, contentSize(draft, now))), draft.canvas, to);
      return call('set_properties', { clipIds: [clip.id], atMs: at, properties: tidyAll({ 'transform.x': now.transform.x + d.x / draft.canvas.width, 'transform.y': now.transform.y + d.y / draft.canvas.height }) });
    }), { label: '对齐' });
  };
  const turn = () => dispatchAll(clips.map((clip) => { const at = timeWithin(clip); return call('set_properties', { clipIds: [clip.id], atMs: at, properties: { 'transform.rotation': evaluateClip(clip, at - clip.startMs).transform.rotation - 90 } }); }), { label: '旋转 90°' });
  const flip = (axis: 'horizontal' | 'vertical') => setProperties(clips, { [`flip.${axis}`]: !('flip' in first && first.flip[axis]) }, axis === 'horizontal' ? '水平翻转' : '垂直翻转');
  const tools: ([LucideIcon, string, () => void, boolean?] | null)[] = [
    ...(clips.every((c) => 'flip' in c) ? [[FlipHorizontal2, '水平翻转', () => flip('horizontal'), 'flip' in first && first.flip.horizontal], [FlipVertical2, '垂直翻转', () => flip('vertical'), 'flip' in first && first.flip.vertical]] as [LucideIcon, string, () => void, boolean][] : []),
    [RotateCcwSquare, '向左旋转 90°', turn],
    ...(pictures.length === clips.length ? [null, [Shrink, '适应画布', () => fitClips(clips, 'contain')], [Expand, '填满画布', () => fitClips(clips, 'cover')]] as (typeof tools) : []),
  ];
  const aligns: [LucideIcon, string, Align][] = [[AlignStartVertical, '左对齐', 'left'], [AlignCenterVertical, '水平居中', 'centerX'], [AlignEndVertical, '右对齐', 'right'], [AlignStartHorizontal, '顶对齐', 'top'], [AlignCenterHorizontal, '垂直居中', 'centerY'], [AlignEndHorizontal, '底对齐', 'bottom']];
  return (
    <>
      <Section title="位置大小" actions={<><button type="button" className={css.textAction} onClick={() => { resetProperties(clips, [...TRANSFORM, 'transform.stretchX', 'transform.stretchY'], '重置位置大小'); sessionStore.setState({ freeScale: false }); }}>重置</button><KeyframeToggle clips={clips} paths={TRANSFORM} label="位置大小" /></>}>
        <PropertyRow clips={clips} path="transform.scale" range={[0.01, 4]} />
        {free && <><PropertyRow clips={clips} path="transform.stretchX" label="宽度" range={[0.01, 4]} /><PropertyRow clips={clips} path="transform.stretchY" label="高度" range={[0.01, 4]} /></>}
        <Row label="位置" onReset={() => resetProperties(clips, ['transform.x', 'transform.y'], '重置位置')} dirty={clips.some((c) => c.transform.x !== 0 || c.transform.y !== 0 || Boolean(c.keyframes['transform.x'] ?? c.keyframes['transform.y']))} keyframe={<KeyframeToggle clips={clips} paths={['transform.x', 'transform.y']} label="位置" />}>
          <PositionField clips={clips} axis="x" /><PositionField clips={clips} axis="y" />
        </Row>
        <PropertyRow clips={clips} path="transform.rotation" range={[-180, 180]} />
        <Row label="快捷操作"><div className={css.icons}>{tools.map((t, i) => (t ? <IconButton key={t[1]} size="s" icon={t[0]} label={t[1]} active={t[3]} onClick={t[2]} /> : <i key={i} />))}</div></Row>
        <Row label="对齐"><div className={css.icons}>{aligns.map(([icon, label, to], i) => <span key={to} style={{ display: 'contents' }}>{i === 3 && <i />}<IconButton size="s" icon={icon} label={label} onClick={() => align(to)} /></span>)}</div></Row>
        <Row label="等比缩放"><span className={css.spacer} /><Switch label="等比缩放" checked={!free} onChange={(v) => { sessionStore.setState({ freeScale: !v }); if (v && stretched) resetProperties(clips, ['transform.stretchX', 'transform.stretchY'], '恢复等比'); }} /></Row>
      </Section>
      <Section title="混合">
        <Row label="混合模式"><Select label="混合模式" value={blend.mixed ? null : (blend.value as BlendMode)} placeholder="多个值" options={BLEND_MODES.map((value) => ({ value, label: BLEND_MODE_LABELS[value] }))} onChange={(v) => setProperties(clips, { blendMode: v }, '混合模式')} /><span className={css.gap} /></Row>
        <PropertyRow clips={clips} path="opacity" />
      </Section>
      {pictures.length === clips.length && (
        <Section title="裁剪" actions={<CropSummary clip={pictures[0]!} />}>
          <Button block icon={Crop} disabled={clips.length > 1} onClick={() => openCrop(first.id)}>裁剪画面</Button>
        </Section>
      )}
    </>
  );
}
function CropSummary({ clip }: { clip: PictureClip }) {
  const { left, right, top, bottom, angle } = clip.crop;
  if (!left && !right && !top && !bottom && !angle) return null;
  return <><span className={css.note}>{Math.round((1 - left - right) * 100)}% × {Math.round((1 - top - bottom) * 100)}%</span><button type="button" className={css.textAction} onClick={() => dispatch('reset_properties', { clipIds: [clip.id], groups: ['crop'] }, { label: '重置裁剪' })}>重置</button></>;
}

// ---------- 抠像 ----------

function CutoutPage({ clips }: { clips: readonly PictureClip[] }) {
  const clip = clips[0]!, ids = clips.map((c) => c.id), key = clip.chromaKey, cutout = clip.cutout;
  const chromaClips = clips.filter((c) => c.chromaKey), cutoutClips = clips.filter((c) => c.cutout);
  /** 取色时先临时关闭抠图，取到的才是原始颜色 */
  const pick = () => {
    if (editorStore.getState().monitor.kind !== 'timeline') return;
    preview([call('set_chroma_key', { clipIds: ids, chromaKey: null })]);
    sessionStore.setState({ colorPick: { onCancel: cancelPreview, onPick: (color) => dispatch('set_chroma_key', { clipIds: ids, chromaKey: { ...(key ?? ChromaKeySchema.parse({})), color } }, { label: '取色抠图' }) } });
  };
  const patch = (value: Partial<Cutout>, label: string) => dispatchAll(cutoutClips.map((c) => call('set_cutout', { clipIds: [c.id], cutout: { ...c.cutout!, ...value } })), { label });
  const outline = cutout?.outline ?? null;
  const outlineLive = useLiveEdit<NonNullable<Cutout['outline']>>((o) => cutoutClips.map((c) => call('set_cutout', { clipIds: [c.id], cutout: { ...c.cutout!, outline: o } })), '抠像描边');
  return (
    <>
      <Section title="智能抠像" enabled={cutout !== null} onToggle={(on) => dispatch('set_cutout', { clipIds: ids, cutout: on ? CutoutSchema.parse({}) : null }, { label: on ? '开启智能抠像' : '关闭智能抠像' })}>
        {cutout && (
          <>
            <Row label="抠像对象"><Segmented label="抠像对象" value={cutout.target} options={[{ value: 'person', label: '人像' }, { value: 'foreground', label: '主体' }]} onChange={(target) => patch({ target }, '抠像对象')} /></Row>
            <PropertyRow clips={cutoutClips} path="cutout.feather" />
            <PropertyRow clips={cutoutClips} path="cutout.expand" />
            <PropertyRow clips={cutoutClips} path="cutout.invert" label="反选" />
            <Row label="描边"><Select label="描边样式" value={outline?.style ?? 'none'} options={[{ value: 'none', label: '无描边' }, { value: 'solid', label: '实线' }, { value: 'dashed', label: '虚线' }, { value: 'glow', label: '发光' }]}
              onChange={(v) => patch({ outline: v === 'none' ? null : { ...(outline ?? { color: '#ffffff', width: 0.015 }), style: v as 'solid' } }, '抠像描边')} />
              {outline && <ColorField label="描边颜色" value={outline.color} onPreview={(color) => outlineLive.onPreview({ ...outline, color })} onCommit={(color) => outlineLive.onCommit({ ...outline, color })} />}</Row>
            {outline && <ValueRow label="描边粗细" value={outline.width} min={0} max={0.1} step={0.001} origin={0.015} display="percent" calls={(width) => cutoutClips.map((c) => call('set_cutout', { clipIds: [c.id], cutout: { ...c.cutout!, outline: { ...outline, width } } }))} />}
          </>
        )}
      </Section>
      <Section title="色度抠图" enabled={key !== null} onToggle={(on) => dispatch('set_chroma_key', { clipIds: ids, chromaKey: on ? ChromaKeySchema.parse({}) : null }, { label: on ? '开启色度抠图' : '关闭色度抠图' })}>
        {key && (
          <>
            <Row label="抠除颜色"><ChromaColor clips={chromaClips} value={key.color} /><Button size="s" icon={Pipette} onClick={pick}>从画面取色</Button></Row>
            <PropertyRow clips={chromaClips} path="chromaKey.similarity" />
            <PropertyRow clips={chromaClips} path="chromaKey.smoothness" />
            <PropertyRow clips={chromaClips} path="chromaKey.spill" />
          </>
        )}
      </Section>
    </>
  );
}
function ChromaColor({ clips, value }: { clips: readonly Clip[]; value: string }) {
  const live = useLiveEdit<string>((v) => propertyCalls(clips, { 'chromaKey.color': v }), '抠除颜色');
  return <ColorField label="抠除颜色" value={value} {...live} />;
}

// ---------- 蒙版 ----------

const MASK_KEYS = ['x', 'y', 'width', 'height', 'rotation', 'feather'] as const;
function MaskPage({ clips }: { clips: readonly PictureClip[] }) {
  const clip = clips[0]!, ids = clips.map((c) => c.id), mask: Mask | null = clip.masks[0] ?? null, masked = clips.filter((c) => c.masks.length), resource = mask ? catalog.getOf('mask', mask.resourceId) : undefined;
  const canvas = useEditor((s) => s.draft.canvas), linear = mask?.resourceId === 'mask_linear', band = mask?.resourceId === 'mask_mirror';
  return (
    <>
      <div className={css.block}><ResourceGrid resources={catalog.list('mask')} activeId={mask?.resourceId ?? null} onPick={(resourceId) => dispatch('set_mask', { clipIds: ids, mask: { resourceId } }, { label: `蒙版：${catalog.get(resourceId)!.name}` })} onNone={() => mask && dispatch('set_mask', { clipIds: ids, mask: null }, { label: '移除蒙版' })} /></div>
      {mask && (
        <Section title={`${resource?.name ?? ''}蒙版`} actions={<><button type="button" className={css.textAction} onClick={() => dispatchAll([call('set_mask', { clipIds: masked.map((c) => c.id), mask: null }), call('set_mask', { clipIds: masked.map((c) => c.id), mask: { resourceId: mask.resourceId } })], { label: '重置蒙版' })}>重置</button><KeyframeToggle clips={masked} paths={MASK_KEYS.map((k) => `masks.0.${k}`)} label="蒙版" /></>}>
          <PropertyRow clips={masked} path="masks.0.x" label="位置 X" range={[-0.5, 0.5]} unit={{ factor: canvas.width, digits: 0 }} />
          <PropertyRow clips={masked} path="masks.0.y" label="位置 Y" range={[-0.5, 0.5]} unit={{ factor: canvas.height, digits: 0 }} />
          <PropertyRow clips={masked} path="masks.0.rotation" label="旋转" range={[-180, 180]} />
          {!linear && !band && <PropertyRow clips={masked} path="masks.0.width" label="宽度" range={[0, 1.5]} />}
          {!linear && <PropertyRow clips={masked} path="masks.0.height" label={band ? '间距' : '高度'} range={[0, 1.5]} />}
          <PropertyRow clips={masked} path="masks.0.feather" />
          {resource?.supportsRoundness && <PropertyRow clips={masked} path="masks.0.roundness" />}
          <PropertyRow clips={masked} path="masks.0.invert" label="反转" />
          <p className={css.tip}>也可以直接在画面上拖动蒙版、改大小、旋转和羽化。</p>
        </Section>
      )}
    </>
  );
}

// ---------- 背景 ----------

const COLORS = ['#000000', '#ffffff', '#1f2329', '#5b6470', '#c9ccd1', '#f3e9dc', '#ffd7d7', '#ff6b6b', '#ff9f43', '#ffd93d', '#6bcb77', '#1dd1a1', '#48dbfb', '#2e86de', '#5f27cd', '#c56cf0', '#ff7eb6', '#3d2b1f'];
const BLURS = [{ amount: 0.2, name: '轻微' }, { amount: 0.4, name: '柔和' }, { amount: 0.65, name: '明显' }, { amount: 0.9, name: '强烈' }];
/** build 给出设置背景的命令，由使用方决定作用于片段还是整个草稿 */
export function BackgroundEditor({ value, onChange, allowNone, build }: { value: Background | null; onChange(b: Background | null): void; allowNone?: string; build(b: Background): CommandCall[] }) {
  const live = useLiveEdit<Background>(build, '画布背景');
  const assets = useEditor((s) => s.draft.assets), images = Object.values(assets).filter((a) => a.type === 'image');
  const [kind, setKind] = useState<Background['type']>(value?.type ?? 'color');
  const upload = async () => { const [id] = await importFiles(await pickFiles({ accept: 'image/*', multiple: false })); if (id) onChange({ type: 'image', assetId: id }); };
  return (
    <>
      <Row label="填充方式"><Segmented label="填充方式" value={kind} options={[{ value: 'color', label: '颜色' }, { value: 'blur', label: '模糊' }, { value: 'image', label: '图片' }]} onChange={(v) => setKind(v)} /></Row>
      {allowNone && <button type="button" className={css.choice} data-active={value === null || undefined} onClick={() => onChange(null)}>{allowNone}</button>}
      {kind === 'color' && <div className={css.swatches}>{COLORS.map((c) => <button key={c} type="button" aria-label={`背景色 ${c}`} data-active={(value?.type === 'color' && value.color === c) || undefined} style={{ background: c }} onClick={() => onChange({ type: 'color', color: c })} />)}<ColorField label="自定义背景色" value={value?.type === 'color' ? value.color : '#000000'} onPreview={(color) => live.onPreview({ type: 'color', color })} onCommit={(color) => live.onCommit({ type: 'color', color })} /></div>}
      {kind === 'blur' && <div className={css.blurs}>{BLURS.map((b) => <button key={b.amount} type="button" data-active={(value?.type === 'blur' && Math.abs(value.amount - b.amount) < 0.01) || undefined} onClick={() => onChange({ type: 'blur', amount: b.amount })}><i style={{ filter: `blur(${b.amount * 5}px)` }} /><span>{b.name}</span></button>)}</div>}
      {kind === 'blur' && value?.type === 'blur' && <ValueRow label="模糊程度" value={value.amount} min={0} max={1} step={0.01} origin={0.5} display="percent" calls={(amount) => build({ type: 'blur', amount })} />}
      {kind === 'image' && <div className={css.images}><button type="button" onClick={() => void upload()} aria-label="上传背景图片"><ImagePlus size={18} strokeWidth={1.5} /></button>{images.map((a) => <button key={a.id} type="button" title={a.name} data-active={(value?.type === 'image' && value.assetId === a.id) || undefined} onClick={() => onChange({ type: 'image', assetId: a.id })}><AssetThumb asset={a} /></button>)}</div>}
    </>
  );
}
function BackgroundPage({ clips }: { clips: readonly PictureClip[] }) {
  const ids = clips.map((c) => c.id), value = clips[0]!.background;
  const applyAll = () => dispatchAll([call('set_background', { background: value }), ...clearOverrides()], { label: '背景应用到全部' });
  return (
    <Section title="画布背景">
      <BackgroundEditor value={value} build={(background) => [call('set_background', { clipIds: ids, background })]} allowNone="跟随草稿默认背景" onChange={(background) => dispatch('set_background', { clipIds: ids, background }, { label: '画布背景' })} />
      <Button block icon={Maximize} disabled={!value} onClick={applyAll}>应用到全部片段</Button>
    </Section>
  );
}
function clearOverrides() {
  const all = editorStore.getState().draft.tracks.filter((t) => t.main && !t.locked).flatMap((t) => t.clips.filter((c) => isVisualClip(c) && 'background' in c && c.background).map((c) => c.id));
  return all.length ? [call('set_background', { clipIds: all, background: null })] : [];
}
