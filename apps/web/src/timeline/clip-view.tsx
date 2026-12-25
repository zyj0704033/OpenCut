import { CLIP_LABELS, averageRate, catalog, graphicOf, isPictureClip, isTimedClip, isVisualClip, realignGraphic, type Asset, type AudioClip, type Clip, type Draft } from '@opencut/core';
import { Blend, CircleAlert, EyeOff, Layers, Link2, Rewind, Rotate3d, Shapes, SlidersHorizontal, Smile, Snowflake, Sparkles, SunMedium, Type, VolumeX, type LucideIcon } from 'lucide-react';
import { memo, useCallback, useLayoutEffect, useRef } from 'react';
import { editorStore, useEditor } from '@/store';
import { LABEL_H, PAD, shortDuration } from './geometry.ts';
import { awaitMedia, drawSoon, forget, zooming } from './media.ts';
import { paintClip, volumeArea, volumeLineY } from './paint.ts';
import { Beats, beatsOf } from './beats-view.tsx';
import css from './clip.module.css';

const ICONS: Partial<Record<Clip['type'], LucideIcon>> = { text: Type, sticker: Smile, effect: Sparkles, filter: SunMedium, adjustment: SlidersHorizontal, compound: Layers };

export function clipTitle(clip: Clip, draft: Draft = editorStore.getState().draft): string {
  if (clip.type === 'text') return (clip.text.template?.slots.join(' ') ?? clip.text.content).replace(/\s+/g, ' ').trim() || '空文本';
  if (clip.name) return clip.name;
  if ('assetId' in clip) return draft.assets[clip.assetId]?.name ?? '素材丢失';
  if ('resourceId' in clip) return catalog.get(clip.resourceId)?.name ?? CLIP_LABELS[clip.type];
  if (clip.type === 'compound') return draft.compounds[clip.compoundId]?.name ?? '复合片段';
  return CLIP_LABELS[clip.type];
}
/** 片段上所有关键帧时刻（相对开头，去重，去掉片段外的） */
export function keyTimes(clip: Clip): number[] {
  const times = new Set<number>();
  for (const path in clip.keyframes) for (const k of clip.keyframes[path]!) if (k.timeMs >= 0 && k.timeMs <= clip.durationMs) times.add(k.timeMs);
  return [...times].sort((a, b) => a - b);
}

export interface ClipViewProps {
  clip: Clip; px: number; height: number; selected: boolean;
  /** 需要绘制的片段内像素范围 */
  from: number; to: number;
  /** slot：拖动中的落点占位；new：即将加入的内容；target：资源将作用于它 */
  state?: 'slot' | 'new' | 'target' | undefined;
  floating?: boolean; locked?: boolean;
}

/** 一个片段。只负责显示，指针操作由时间线统一处理（data-clip / data-part） */
export const ClipView = memo(function ClipView({ clip, px, height, selected, from, to, state, floating, locked }: ClipViewProps) {
  const left = floating ? 0 : PAD + clip.startMs * px, width = Math.max(2, clip.durationMs * px - 1);
  const graphic = useEditor((s) => graphicOf(s.draft, clip) !== null);
  const common = {
    className: css.clip, 'data-graphic': graphic || undefined, title: graphic ? `动效：${clipTitle(clip)}` : undefined, style: { left, width, height }, 'data-type': clip.type, 'data-selected': selected || undefined, 'data-state': state,
    'data-disabled': clip.disabled || undefined, 'data-floating': floating || undefined, ...(floating ? {} : { 'data-clip': clip.id }),
  };
  // 缩得很小时只画色块，成千上万片段也不卡
  if (width < 7) return <div {...common} data-tiny />;
  return (
    <div {...common} aria-label={clipTitle(clip)}>
      <Media clip={clip} px={px} height={height} from={from} to={to} />
      <Label clip={clip} width={width} />
      <Extras clip={clip} px={px} height={height} width={width} from={from} to={to} selected={selected} />
      {!floating && !locked && <>
        {clip.type === 'audio' && width > 44 && <><i className={css.fade} data-part="fadeIn" style={{ left: clip.audio.fadeInMs * px }} /><i className={css.fade} data-part="fadeOut" style={{ left: width - clip.audio.fadeOutMs * px }} /></>}
        <i className={css.edge} data-part="start" style={{ width: Math.min(9, width / 4) }} /><i className={css.edge} data-part="end" style={{ width: Math.min(9, width / 4) }} />
      </>}
    </div>
  );
});

function Media({ clip, px, height, from, to }: Pick<ClipViewProps, 'clip' | 'px' | 'height' | 'from' | 'to'>) {
  const ref = useRef<HTMLCanvasElement>(null), latest = useRef({ clip, px, height, from, to });
  latest.current = { clip, px, height, from, to };
  const asset = useEditor((s) => ('assetId' in clip ? s.draft.assets[clip.assetId] : undefined));
  const inner = useEditor((s) => (clip.type === 'compound' ? s.draft.compounds[clip.compoundId] : undefined));
  const draw = useCallback(() => {
    const canvas = ref.current, p = latest.current;
    if (!canvas) return;
    if (!paintClip(canvas, editorStore.getState().draft, p.clip, { from: p.from, to: p.to, height: p.height, pxPerMs: p.px, settled: !zooming.active })) awaitMedia(draw);
  }, []);
  // 位置变化不影响画面内容，只在真正影响像素的字段变化时重画
  const timed = isTimedClip(clip) ? clip : null, freeze = clip.type === 'video' ? clip.freezeMs : null;
  useLayoutEffect(() => { drawSoon(draw); }, [draw, asset, inner, px, height, from, to, clip.durationMs, timed?.source, timed?.speed, timed?.reversed, timed?.audio, clip.keyframes['audio.volume'], freeze]);
  useLayoutEffect(() => () => forget(draw), [draw]);
  if (!isPictureClip(clip) && clip.type !== 'audio') return null;
  return <canvas ref={ref} className={css.media} style={{ left: from, width: Math.max(1, Math.ceil(to - from)), height }} />;
}

function Label({ clip, width }: { clip: Clip; width: number }) {
  const name = useEditor((s) => clipTitle(clip, s.draft));
  const graphic = useEditor((s) => (graphicOf(s.draft, clip) ? (!s.previewing && realignGraphic(s.draft, s.sequenceId, clip) ? 'off' : 'on') : null));
  if (width < 22) return null;
  const Icon = graphic ? Shapes : ICONS[clip.type], badges: { icon?: LucideIcon; text?: string; title: string }[] = [];
  if (graphic === 'off') badges.push({ icon: CircleAlert, title: '时刻与口播对不上' });
  if (clip.type === 'video' && clip.freezeMs !== null) badges.push({ icon: Snowflake, title: '定格' });
  else if (isTimedClip(clip)) {
    if (clip.speed.mode === 'curve') badges.push({ text: `曲线 ${averageRate(clip).toFixed(1)}x`, title: '曲线变速' });
    else if (clip.speed.rate !== 1) badges.push({ text: `${Number(clip.speed.rate.toFixed(2))}x`, title: '变速' });
    if (clip.reversed) badges.push({ icon: Rewind, title: '倒放' });
  }
  if (isTimedClip(clip) && clip.audio.muted && !(clip.type === 'video' && clip.audioDetached)) badges.push({ icon: VolumeX, title: '静音' });
  if (clip.disabled) badges.push({ icon: EyeOff, title: '已停用' });
  if (isPictureClip(clip)) {
    if (clip.effects.length || clip.filter) badges.push({ icon: Sparkles, title: '有特效或滤镜' });
    if (clip.masks.length || clip.cutout || clip.chromaKey) badges.push({ icon: Blend, title: '有蒙版或抠像' });
    if (clip.crop.angle || clip.crop.left || clip.crop.right || clip.crop.top || clip.crop.bottom) badges.push({ icon: Rotate3d, title: '已裁剪画面' });
  }
  if (clip.linkId) badges.push({ icon: Link2, title: '已联动' });
  return (
    <div className={css.label} data-block={clip.type === 'video' || clip.type === 'image' || clip.type === 'compound' || clip.type === 'audio' || undefined}>
      <div className={css.labelText}>
        {badges.map((b) => <span key={b.title} className={css.badge} data-text={b.text ? true : undefined} data-warn={b.icon === CircleAlert || undefined} title={b.title}>{b.icon ? <b.icon size={10} /> : b.text}</span>)}
        {Icon && <Icon size={12} />}
        <span className={css.name}>{name}</span>
        {width > 110 && <span className={css.duration}>{shortDuration(clip.durationMs)}</span>}
      </div>
    </div>
  );
}

function Extras({ clip, px, height, width, from, to, selected }: Pick<ClipViewProps, 'clip' | 'px' | 'height' | 'from' | 'to' | 'selected'> & { width: number }) {
  const picked = useEditor((s) => (s.selectedKeyframes.length ? s.selectedKeyframes.filter((k) => k.clipId === clip.id).map((k) => k.timeMs).join() : ''));
  const asset: Asset | undefined = useEditor((s) => ('assetId' in clip ? s.draft.assets[clip.assetId] : undefined));
  const times = keyTimes(clip).filter((t) => t * px >= from - 10 && t * px <= to + 10), chosen = picked ? picked.split(',').map(Number) : [];
  const visual = isVisualClip(clip) ? clip.animations : null;
  const squeeze = visual ? Math.min(1, clip.durationMs / Math.max(1, (visual.in?.durationMs ?? 0) + (visual.out?.durationMs ?? 0))) : 1;
  const inW = (visual?.in?.durationMs ?? 0) * squeeze * px, outW = (visual?.out?.durationMs ?? 0) * squeeze * px;
  const zone = volumeArea(clip, asset, height), block = isPictureClip(clip), base = zone && block ? height - zone.top + 3 : 1;
  const beats = clip.type === 'audio' ? beatsOf(clip, asset) : [];
  return (
    <>
      {inW > 1 && <i className={css.anim} data-slot="in" style={{ left: 0, width: inW, bottom: base }} />}
      {visual?.loop && width - inW - outW > 1 && <i className={css.anim} data-slot="loop" style={{ left: inW, width: width - inW - outW, bottom: base }} />}
      {outW > 1 && <i className={css.anim} data-slot="out" style={{ right: 0, width: outW, bottom: base }} />}
      {beats.length > 0 && <Beats clip={clip as AudioClip} beats={beats} px={px} from={from} to={to} />}
      {times.slice(0, 240).map((t) => {
        // 只有音量关键帧时画在音量线上；同一时刻还有画面关键帧则画在画面中部
        const onLine = zone && clip.keyframes['audio.volume']?.some((k) => k.timeMs === t) && Object.entries(clip.keyframes).every(([path, list]) => path === 'audio.volume' || !list.some((k) => k.timeMs === t));
        const top = onLine ? volumeLineY(clip, t, zone) : block ? (LABEL_H + height - base) / 2 : height / 2;
        return <i key={t} className={css.key} data-part="key" data-ms={t} data-active={selected || undefined} data-picked={chosen.includes(t) || undefined} style={{ left: t * px, top }} />;
      })}
    </>
  );
}
