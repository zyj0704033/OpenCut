import { expect } from 'vitest';
import { DraftEditor, checkDraft, createDraft, findClip, type CommandInput, type CommandName, type CommandResult, type Clip, type Draft } from './deps.ts';

export function newEditor(options: { now?: () => number } = {}) {
  const editor = new DraftEditor(createDraft({ id: 'draft_test', name: '测试' }), options);
  /** 执行命令，失败即断言失败 */
  const run = <N extends CommandName>(name: N, params: CommandInput<N>): CommandResult<N> => {
    const r = editor.dispatch(name, params);
    if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.error)}`);
    expect(checkDraft(editor.draft)).toBeNull();
    return r.result;
  };
  const fail = <N extends CommandName>(name: N, params: CommandInput<N>) => {
    const before = editor.draft;
    const r = editor.dispatch(name, params);
    if (r.ok) throw new Error(`${name} 本应失败`);
    expect(editor.draft).toBe(before);
    return r.error;
  };
  const asset = (type: 'video' | 'image' | 'audio', durationMs: number, extra = {}) =>
    run('add_asset', { type, name: `${type}.x`, source: { kind: 'file', key: `${type}-${durationMs}-${JSON.stringify(extra)}` }, durationMs, width: type === 'audio' ? 0 : 1920, height: type === 'audio' ? 0 : 1080, hasAudio: type !== 'image', ...extra }).assetId;
  const clip = <T extends Clip['type'] = Clip['type']>(id: string) => {
    const c = findClip(editor.draft, id)?.clip;
    if (!c) throw new Error(`找不到 ${id}`);
    return c as Extract<Clip, { type: T }>;
  };
  const main = () => editor.draft.tracks.find((t) => t.main)!.clips;
  const spans = (clips: readonly Clip[] = main()) => clips.map((c) => [c.id, c.startMs, c.startMs + c.durationMs]);
  const times = (clips: readonly Clip[] = main()) => clips.map((c) => [c.startMs, c.startMs + c.durationMs]);
  return { editor, run, fail, asset, clip, main, spans, times, draft: (): Draft => editor.draft };
}
