import { describe, expect, it } from 'vitest';
import { DraftEditor, call, createDraft, evaluateClip, type TextClip } from '../src/index.ts';

describe('文字样式关键帧', () => {
  const setup = () => { const editor = new DraftEditor(createDraft({ id: 'd' })); const r = editor.run([call('add_text', { content: '标题', atMs: 0, durationMs: 2000, style: { glow: { color: '#ff0000', intensity: 0.2, radius: 0.4 } } })]); if (!r.ok) throw new Error(r.error.message); return { editor, id: (r.results[0] as { clipId: string }).clipId }; };
  const clipOf = (editor: DraftEditor, id: string) => editor.draft.tracks.flatMap((t) => t.clips).find((c) => c.id === id) as TextClip;
  it('字号与发光强度可打关键帧并逐时求值', () => {
    const { editor, id } = setup();
    expect(editor.run([call('add_keyframes', { clipId: id, keyframes: [{ path: 'text.style.fontSize', timeMs: 0, value: 8, easing: 'linear' }, { path: 'text.style.fontSize', timeMs: 1000, value: 16 }, { path: 'text.style.glow.intensity', timeMs: 0, value: 0, easing: 'linear' }, { path: 'text.style.glow.intensity', timeMs: 1000, value: 1 }] })]).ok).toBe(true);
    const mid = evaluateClip(clipOf(editor, id), 500).text.style;
    expect(mid.fontSize).toBeCloseTo(12); expect(mid.glow!.intensity).toBeCloseTo(0.5); expect(mid.glow!.color).toBe('#ff0000');
  });
  it('装饰没开启时给出可照做的提示；只改颜色保留关键帧，关掉装饰则一并清除', () => {
    const { editor, id } = setup(), key = (path: string) => editor.run([call('add_keyframes', { clipId: id, keyframes: [{ path, timeMs: 0, value: 0.5 }] })]);
    const refused = key('text.style.background.opacity');
    expect(refused.ok).toBe(false); if (!refused.ok) expect(refused.error.hint).toContain('set_text_style');
    expect(key('text.style.glow.intensity').ok).toBe(true);
    const { glow } = clipOf(editor, id).text.style;
    editor.run([call('set_text_style', { clipIds: [id], style: { glow: { ...glow!, color: '#00ff00' } } })]);
    expect(Object.keys(clipOf(editor, id).keyframes)).toEqual(['text.style.glow.intensity']);
    editor.run([call('set_text_style', { clipIds: [id], style: { glow: null } })]);
    expect(clipOf(editor, id).keyframes).toEqual({});
  });
});
