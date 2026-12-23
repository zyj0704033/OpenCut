import { BLEND_MODES, BLEND_MODE_LABELS, averageRate, call, catalog, evaluateProperty, getPropertyMeta, readProperty, type BlendMode, type Clip, type PropertyMeta, type TimedClip } from '@opencut/core';
import { getInspectorTabs } from '@/app/registry.ts';
import { cancelPreview, commitPreview, dispatch, playbackStore, preview, uiStore, usePlayback, useSelectedClips, useUi } from '@/store';
import { Empty, Field, NumberField, Section, Select, Slider, Switch, Tabs, useFrameThrottle, volumeScale } from '@/ui';

/** 单个属性的控件：按属性定义自动选择类型，已有关键帧时改动写入播放头处 */
export function PropertyField({ clips, path, range }: { clips: readonly Clip[]; path: string; range?: [number, number] }) {
  const clip = clips[0]!, meta = getPropertyMeta(clip, path, catalog) as PropertyMeta;
  const animated = Boolean(clip.keyframes[path]);
  const timeMs = usePlayback((s) => (animated ? s.timeMs : 0));
  const run = (value: number | boolean | string, done: boolean) => { const r = preview([call('set_properties', { clipIds: clips.map((c) => c.id), properties: { [path]: value }, atMs: playbackStore.getState().timeMs })]); if (done) { if (r.ok) commitPreview({ label: `修改${meta.label}` }); else cancelPreview(); } };
  const throttled = useFrameThrottle((v: number) => run(v, false));
  if (meta.type === 'boolean') return <Field label={meta.label}><Switch label={meta.label} checked={readProperty(clip, path, catalog) as boolean} onChange={(v) => run(v, true)} /></Field>;
  const value = animated ? evaluateProperty(clip, path, timeMs - clip.startMs, catalog) : (readProperty(clip, path, catalog) as number);
  const [min, max] = range ?? [meta.min!, meta.max!];
  const shared = { value, label: meta.label, step: meta.step, onPreview: throttled, onCommit: (v: number) => run(v, true) };
  return <Field label={meta.label} onReset={() => run(meta.default, true)}><Slider {...shared} min={min} max={max} origin={meta.default as number} {...(meta.display === 'volume' ? { scale: volumeScale } : {})} /><NumberField {...shared} label={`${meta.label}数值`} min={meta.min} max={meta.max} display={meta.display} /></Field>;
}
type TabProps = { clips: readonly Clip[] };
export function VisualTab({ clips }: TabProps) {
  const ids = clips.map((c) => c.id), blend = readProperty(clips[0]!, 'blendMode') as BlendMode;
  const picture = clips.every((c) => 'color' in c);
  return (
    <>
      <Section title="位置大小"><PropertyField clips={clips} path="transform.scale" range={[0.01, 4]} /><PropertyField clips={clips} path="transform.x" range={[-1, 1]} /><PropertyField clips={clips} path="transform.y" range={[-1, 1]} /><PropertyField clips={clips} path="transform.rotation" range={[-180, 180]} /></Section>
      <Section title="混合"><Field label="混合模式"><Select label="混合模式" value={blend} options={BLEND_MODES.map((value) => ({ value, label: BLEND_MODE_LABELS[value] }))} onChange={(v) => dispatch('set_properties', { clipIds: ids, properties: { blendMode: v } })} /></Field><PropertyField clips={clips} path="opacity" /></Section>
      {picture && <Section title="调节">{['brightness', 'contrast', 'saturation'].map((k) => <PropertyField key={k} clips={clips} path={`color.${k}`} />)}</Section>}
    </>
  );
}
export const AudioTab = ({ clips }: TabProps) => <Section title="基础"><PropertyField clips={clips} path="audio.volume" /><PropertyField clips={clips} path="audio.fadeInMs" range={[0, 10000]} /><PropertyField clips={clips} path="audio.fadeOutMs" range={[0, 10000]} /></Section>;
export function SpeedTab({ clips }: TabProps) {
  const rate = averageRate(clips[0] as TimedClip), run = (v: number, done: boolean) => { preview([call('set_speed', { clipIds: clips.map((c) => c.id), rate: v })]); if (done) commitPreview(); };
  return <Section title="常规变速"><Field label="倍数" onReset={() => run(1, true)}><Slider label="倍数" value={rate} min={0.1} max={10} step={0.1} origin={1} onPreview={(v) => run(v, false)} onCommit={(v) => run(v, true)} /><NumberField label="倍数数值" value={rate} min={0.1} max={100} step={0.1} onCommit={(v) => run(v, true)} /></Field></Section>;
}
export function Inspector() {
  const clips = useSelectedClips(), active = useUi((s) => s.inspectorTab), tabs = getInspectorTabs(clips);
  const current = tabs.find((t) => t.id === active) ?? tabs[0];
  if (!current) return <Empty>选中片段后在这里调整参数</Empty>;
  return <><Tabs value={current.id} tabs={tabs} onChange={(id) => uiStore.getState().set({ inspectorTab: id })} /><div style={{ flex: 1, overflow: 'auto' }}><current.component key={clips[0]!.id} clips={clips} /></div></>;
}
