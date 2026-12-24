import { call, catalog, evaluateProperty, getPropertyMeta, keyframesOf, readProperty, type Clip, type ParamDef, type Params, type PropertyDisplay, type PropertyMeta } from '@opencut/core';
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';
import { services } from '@/app/services.ts';
import { dispatchAll, editorStore, playbackStore, useEditor, usePlayback } from '@/store';
import { ColorField, NumberField, Select, Slider, Switch, Tooltip, toast, volumeScale, type SliderProps } from '@/ui';
import { frameAt, insideClip, propertyCalls, resetProperties, setProperties, useLiveEdit } from './edit.ts';
import css from './inspector.module.css';

/** 一行控件：标签、内容、重置、关键帧。右侧两格固定占位，各行对齐 */
export function Row({ label, title, children, onReset, dirty, keyframe, tall }: { label: ReactNode; title?: string; children: ReactNode; onReset?: () => void; dirty?: boolean; keyframe?: ReactNode; tall?: boolean }) {
  return (
    <div className={css.row} data-tall={tall || undefined}>
      <span className={css.label} title={title ?? (typeof label === 'string' ? label : undefined)} onDoubleClick={onReset}>{label}</span>
      <div className={css.body}>{children}</div>
      {onReset && <button type="button" className={css.reset} data-show={dirty || undefined} tabIndex={dirty ? 0 : -1} aria-label={`重置${typeof label === 'string' ? label : ''}`} title="恢复默认" onClick={onReset}><RotateCcw size={12} /></button>}
      {keyframe}
    </div>
  );
}

/** 关键帧开关。paths 可为一组属性，一次打齐 */
export function KeyframeToggle({ clips, paths, label = '' }: { clips: readonly Clip[]; paths: readonly string[]; label?: string }) {
  const fps = useEditor((s) => s.draft.canvas.fps), clip = clips[0]!;
  const state = usePlayback((s) => {
    if (!paths.some((p) => keyframesOf(clip, p))) return 'none';
    return paths.every((p) => frameAt(clip, p, s.timeMs, fps)) ? 'on' : 'some';
  });
  const toggle = () => {
    const { timeMs } = playbackStore.getState(), here = clips.filter((c) => insideClip(c, timeMs));
    if (!here.length) { toast.info('把播放头移到片段范围内再打关键帧'); return; }
    if (state === 'on') {
      dispatchAll(here.flatMap((c) => paths.flatMap((path) => { const k = frameAt(c, path, timeMs, fps); return k ? [call('remove_keyframes', { clipId: c.id, path, timeMs: k.timeMs })] : []; })), { label: '删除关键帧' });
    } else dispatchAll(here.map((c) => call('add_keyframes', { clipId: c.id, keyframes: paths.map((path) => ({ path, timeMs: Math.min(c.durationMs, Math.round(timeMs - c.startMs)) })) })), { label: '添加关键帧' });
  };
  /** 播放头某一侧最近的关键帧 */
  const nearest = (direction: 1 | -1, timeMs: number): number | undefined => {
    const now = timeMs - clip.startMs, half = 500 / fps;
    const times = paths.flatMap((p) => keyframesOf(clip, p)?.map((k) => k.timeMs) ?? []).filter((t) => t >= 0 && t <= clip.durationMs && (direction > 0 ? t > now + half : t < now - half));
    return times.length ? (direction > 0 ? Math.min(...times) : Math.max(...times)) : undefined;
  };
  const sides = usePlayback((s) => `${nearest(-1, s.timeMs) !== undefined ? 1 : 0}${nearest(1, s.timeMs) !== undefined ? 1 : 0}`).split('').map((v) => v === '1');
  const jump = (direction: 1 | -1) => { const to = nearest(direction, playbackStore.getState().timeMs); if (to !== undefined) void services().media.player.seek(clip.startMs + to); };
  return (
    <span className={css.keyframe} data-state={state}>
      {state === 'none' ? <i /> : <button type="button" className={css.jump} aria-label="上一个关键帧" title="上一个关键帧" disabled={!sides[0]} onClick={() => jump(-1)}><ChevronLeft size={11} /></button>}
      <Tooltip text={state === 'on' ? '删除此处关键帧' : '在播放头处添加关键帧'}><button type="button" className={css.diamond} aria-label={`${label}关键帧`} aria-pressed={state === 'on'} onClick={toggle}><svg width="11" height="11" viewBox="0 0 11 11"><path d="M5.5 0.9 10.1 5.5 5.5 10.1 0.9 5.5Z" strokeWidth="1.2" stroke="currentColor" strokeLinejoin="round" /></svg></button></Tooltip>
      {state === 'none' ? <i /> : <button type="button" className={css.jump} aria-label="下一个关键帧" title="下一个关键帧" disabled={!sides[1]} onClick={() => jump(1)}><ChevronRight size={11} /></button>}
    </span>
  );
}

/** 当前值；多选时 mixed 表示各片段不一致。仅在有关键帧时随播放头更新 */
export function useProperty(clips: readonly Clip[], path: string): { value: number | boolean | string; mixed: boolean; animated: boolean } {
  const animated = clips.some((c) => keyframesOf(c, path));
  const timeMs = usePlayback((s) => (animated ? s.timeMs : 0));
  const values = clips.map((c) => (keyframesOf(c, path) ? evaluateProperty(c, path, Math.min(c.durationMs, Math.max(0, timeMs - c.startMs)), catalog) : readProperty(c, path, catalog)!));
  return { value: values[0]!, mixed: values.some((v) => (typeof v === 'number' ? Math.abs(v - (values[0] as number)) > 1e-6 : v !== values[0])), animated };
}

export interface PropertyRowProps {
  clips: readonly Clip[]; path: string; label?: string;
  /** 滑杆范围，可小于属性允许的范围；数值框仍可输入到极限 */
  range?: [number, number];
  /** 数值框的显示倍数与小数位，如位置以像素显示 */
  unit?: { factor: number; digits?: number; step?: number };
  slider?: boolean; gradient?: string; scale?: SliderProps['scale']; keyframe?: boolean;
}
/** 单个属性的控件：按属性定义自动选择类型 */
export function PropertyRow({ clips, path, label, range, unit, slider = true, gradient, scale, keyframe }: PropertyRowProps) {
  const meta = getPropertyMeta(clips[0]!, path, catalog) as PropertyMeta | undefined;
  const { value, mixed, animated } = useProperty(clips, meta ? path : 'disabled');
  const text = label ?? meta?.label ?? path;
  const live = useLiveEdit<number | string>((v) => propertyCalls(clips, { [path]: v }), `修改${text}`);
  if (!meta) return null;
  const reset = () => resetProperties(clips, [path], `重置${text}`), dirty = animated || mixed || (typeof value === 'number' ? Math.abs(value - (meta.default as number)) > 1e-6 : value !== meta.default);
  const canKey = meta.animatable && keyframe !== false;
  if (meta.type === 'boolean') return <Row label={text}><span className={css.spacer} /><Switch label={text} checked={value as boolean} onChange={(v) => setProperties(clips, { [path]: v }, `${v ? '开启' : '关闭'}${text}`)} /></Row>;
  if (meta.type === 'enum') return <Row label={text}><Select label={text} value={mixed ? null : (value as string)} placeholder="多个值" options={meta.options!} onChange={(v) => setProperties(clips, { [path]: v }, `修改${text}`)} /></Row>;
  if (meta.type === 'color') return <Row label={text} onReset={reset} dirty={dirty}><ColorField label={text} value={value as string} onPreview={live.onPreview} onCommit={live.onCommit} /></Row>;
  const f = unit?.factor ?? 1, shared = { label: text, value: value as number, ...live };
  return (
    <Row label={text} onReset={reset} dirty={dirty} keyframe={canKey ? <KeyframeToggle clips={clips} paths={[path]} label={text} /> : <span className={css.gap} />}>
      {slider && <Slider {...shared} min={range?.[0] ?? meta.min!} max={range?.[1] ?? meta.max!} step={meta.step} origin={meta.default as number} gradient={gradient} scale={scale ?? (meta.display === 'volume' ? volumeScale : undefined)} />}
      <NumberField label={`${text}数值`} mixed={mixed} value={(value as number) * f} min={meta.min! * f} max={meta.max! * f} step={unit ? unit.step ?? 1 : meta.step} digits={unit?.digits} display={unit ? 'number' : meta.display}
        onPreview={(v) => live.onPreview(v / f)} onCommit={(v) => live.onCommit(v / f)} />
    </Row>
  );
}
/** 不对应草稿属性的数值行，由调用方给出命令 */
export function ValueRow({ label, value, min, max, step = 1, origin, display, digits, scale, calls, mixed, historyLabel, prefix }: { label: string; value: number; min: number; max: number; step?: number; origin?: number; display?: PropertyDisplay; digits?: number; scale?: SliderProps['scale']; calls(v: number): Parameters<typeof dispatchAll>[0]; mixed?: boolean; historyLabel?: string; prefix?: ReactNode }) {
  const live = useLiveEdit<number>(calls, historyLabel ?? `修改${label}`), shared = { label, value, min, max, step, ...live };
  return (
    <Row label={label} {...(origin === undefined ? {} : { onReset: () => live.onCommit(origin), dirty: Math.abs(value - origin) > 1e-6 })}>
      {prefix}<Slider {...shared} origin={origin} scale={scale} /><NumberField {...shared} label={`${label}数值`} display={display} digits={digits} mixed={mixed} />
    </Row>
  );
}

/** 资源参数（动画、转场、变声等不走属性路径的）：按定义自动生成控件 */
export function ParamRows({ defs, params, calls }: { defs: readonly ParamDef[] | undefined; params: Params; calls(patch: Params): Parameters<typeof dispatchAll>[0] }) {
  return <>{defs?.map((d) => <ParamRow key={d.key} def={d} value={params[d.key] ?? d.default} calls={(v) => calls({ [d.key]: v })} />)}</>;
}
function ParamRow({ def, value, calls }: { def: ParamDef; value: Params[string]; calls(v: Params[string]): Parameters<typeof dispatchAll>[0] }) {
  const live = useLiveEdit<Params[string]>(calls, `修改${def.label}`);
  if (def.type === 'number') return <ValueRow label={def.label} value={value as number} min={def.min} max={def.max} step={def.step ?? (def.max - def.min) / 100} origin={def.default} display={def.display} calls={calls} />;
  if (def.type === 'boolean') return <Row label={def.label}><span className={css.spacer} /><Switch label={def.label} checked={value as boolean} onChange={(v) => dispatchAll(calls(v))} /></Row>;
  if (def.type === 'select') return <Row label={def.label}><Select label={def.label} value={value as string} options={def.options} onChange={(v) => dispatchAll(calls(v))} /></Row>;
  return <Row label={def.label}><ColorField label={def.label} value={value as string} onPreview={live.onPreview} onCommit={live.onCommit} /></Row>;
}
/** 当前时间线的画布，供像素换算 */
export const canvasNow = () => editorStore.getState().draft.canvas;
