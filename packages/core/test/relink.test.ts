import { expect, test } from 'vitest';
import { DraftEditor, call, createDraft } from '../src/index.ts';

test('重新链接素材：来源与新文件的参数一起更新，片段不受影响，可撤销', () => {
  const e = new DraftEditor(createDraft({ id: 'draft_test' }));
  const added = e.run([call('add_asset', { type: 'video', name: 'a.mp4', source: { kind: 'file', key: 'old' }, mimeType: 'video/mp4', sizeBytes: 1, durationMs: 4000, width: 640, height: 360, fps: 30, hasAudio: true, codec: 'avc1', folder: '', addedAtMs: 0 })]);
  if (!added.ok) throw new Error('添加失败');
  const { assetId } = added.results[0] as { assetId: string };
  e.run([call('add_clip', { assetId, sourceStartMs: 1000, durationMs: 2000 })]);
  const clips = JSON.stringify(e.draft.tracks);
  const info = { mimeType: 'video/quicktime', sizeBytes: 9, width: 3840, height: 2160, fps: 60, hasAudio: false, codec: 'hvc1' };
  expect(e.run([call('update_asset', { assetId, source: { kind: 'file', key: 'new' }, info })]).ok).toBe(true);
  expect(e.draft.assets[assetId]).toMatchObject({ name: 'a.mp4', durationMs: 4000, source: { key: 'new' }, ...info });
  expect(JSON.stringify(e.draft.tracks)).toBe(clips);
  // 参数必须给全，避免只改了一部分
  expect(e.run([{ name: 'update_asset', params: { assetId, info: { width: 100 } } }]).ok).toBe(false);
  e.undo();
  expect(e.draft.assets[assetId]).toMatchObject({ source: { key: 'old' }, width: 640, hasAudio: true });
});
