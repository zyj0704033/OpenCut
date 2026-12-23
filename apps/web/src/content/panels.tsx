import type { Clip, Resource, TextClip } from '@opencut/core';
import { Plus } from 'lucide-react';
import { commitPreview, dispatch, preview } from '@/store';
import { Button, ColorField, Field, NumberField, ResourceBrowser, Section, Slider, TextArea } from '@/ui';
import { call } from '@opencut/core';
import { editorStore, playbackStore, selectClips } from '@/store';
import { starPath } from './renderer.ts';

export const EffectsPanel = () => <ResourceBrowser kinds={['effect']} />;
export const TransitionsPanel = () => <ResourceBrowser kinds={['transition']} />;
export const FiltersPanel = () => <ResourceBrowser kinds={['filter']} />;
export const StickersPanel = () => <ResourceBrowser kinds={['sticker']} thumbnail={() => <canvas width={120} height={120} ref={(c) => { const g = c?.getContext('2d'); if (g) { g.clearRect(0, 0, 120, 120); starPath(g, 60, 62, 42); g.fillStyle = '#ffcf33'; g.fill(); } }} />} />;

function addText() {
  const { sequenceId } = editorStore.getState();
  const r = dispatch('add_text', { content: '默认文本', atMs: playbackStore.getState().timeMs, sequenceId });
  if (r.ok) selectClips([r.result.clipId]);
}
const styleThumb = (r: Resource) => {
  if (r.kind !== 'textStyle') return null;
  const stroke = r.style.strokes?.[0];
  return <span style={{ fontSize: 24, fontWeight: 800, color: r.style.color, WebkitTextStroke: stroke ? `${stroke.width * 48}px ${stroke.color}` : undefined, paintOrder: 'stroke fill' }}>花字</span>;
};
export const TextPanel = () => <ResourceBrowser kinds={['textStyle']} thumbnail={styleThumb} header={<div style={{ padding: '0 12px 8px' }}><Button block icon={Plus} onClick={addText}>默认文本</Button></div>} />;

export function TextInspector({ clips }: { clips: readonly Clip[] }) {
  const clip = clips[0] as TextClip, ids = clips.map((c) => c.id), { style } = clip.text;
  const set = (patch: Record<string, unknown>) => ({ onPreview: undefined, run: (done: boolean) => { preview([call('set_text_style', { clipIds: ids, style: patch })]); if (done) commitPreview(); } });
  return (
    <Section title="文字">
      {clips.length === 1 && <TextArea aria-label="文字内容" value={clip.text.content} onChange={(e) => dispatch('set_text', { clipId: clip.id, content: e.target.value }, { mergeKey: `text-${clip.id}` })} />}
      <Field label="字号"><Slider label="字号" value={style.fontSize} min={1} max={40} step={0.5} onPreview={(v) => set({ fontSize: v }).run(false)} onCommit={(v) => set({ fontSize: v }).run(true)} /><NumberField label="字号数值" value={style.fontSize} min={0.5} max={100} step={0.5} onCommit={(v) => set({ fontSize: v }).run(true)} /></Field>
      <Field label="颜色"><ColorField label="文字颜色" value={style.color} onPreview={(v) => set({ color: v }).run(false)} onCommit={(v) => set({ color: v }).run(true)} /></Field>
      <Field label="花字"><div style={{ height: 160, flex: 1 }}><ResourceBrowser kinds={['textStyle']} pickOnClick draggable={false} activeId={style.presetId} thumbnail={styleThumb} onPick={(r) => dispatch('set_text_style', { clipIds: ids, presetId: r.id })} /></div></Field>
    </Section>
  );
}
