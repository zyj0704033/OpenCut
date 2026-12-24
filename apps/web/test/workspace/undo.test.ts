import { call } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import { dispatch, editor, editorStore, preview, redo, undo } from '@/store';

const clips = () => editorStore.getState().draft.tracks.flatMap((t) => t.clips).length;
describe('撤销与预览', () => {
  it('正在看未应用的方案时，撤销只放弃方案，再按一次才撤销上一步', () => {
    const r = dispatch('add_text', { atMs: 0, durationMs: 1000, content: '标题' });
    if (!r.ok) throw new Error('添加失败');
    preview([call('delete_clips', { clipIds: [r.result.clipId] })]);
    expect(clips()).toBe(0);
    undo();
    expect(clips()).toBe(1); expect(editorStore.getState().previewing).toBe(false); expect(editor.draft.tracks.flatMap((t) => t.clips)).toHaveLength(1);
    undo();
    expect(clips()).toBe(0);
    redo();
    expect(clips()).toBe(1);
  });
});
