import { DraftEditor, catalog, createDraft, type Clip, type CommandInput, type CommandName, type CommandResult, type Draft } from '@opencut/core';
import type { ContentRenderer, FrameRequest, MediaFrame, Renderer, RendererDeps } from '@/contracts';

/** 一个有代表性的重负载工程：1080p、虚化背景主轨带调色与滤镜、转场、三路带蒙版的画中画、调节轨与特效轨、多条字幕和贴纸，全程有缩放关键帧 */
export function heavyDraft(): Draft {
  const e = new DraftEditor(createDraft({ id: 'heavy', name: '重负载' }));
  const run = <N extends CommandName>(name: N, params: CommandInput<N>): CommandResult<N> => { const r = e.dispatch(name, params); if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.error)}`); return r.result; };
  const video = (name: string, width = 1920, height = 1080) => run('add_asset', { type: 'video', name, source: { kind: 'file', key: name }, width, height, durationMs: 60_000, fps: 30, hasAudio: false }).assetId;
  run('set_canvas', { ratio: 'custom', width: 1920, height: 1080 });
  run('set_background', { background: { type: 'blur', amount: 0.5 } });
  const main: string[] = [];
  for (let i = 0; i < 4; i++) {
    const { clipId } = run('add_clip', { assetId: video(`main${i}`, i % 2 ? 1920 : 1080, i % 2 ? 1080 : 1920), durationMs: 3000 });
    main.push(clipId);
    run('set_color', { clipIds: [clipId], basic: { temperature: 12, contrast: 18, saturation: 10, clarity: 20, vignette: 15 }, curves: { luma: [{ x: 0, y: 0.02 }, { x: 0.5, y: 0.55 }, { x: 1, y: 1 }], red: [{ x: 0, y: 0 }, { x: 1, y: 1 }], green: [{ x: 0, y: 0 }, { x: 1, y: 1 }], blue: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } });
    run('set_filter', { clipIds: [clipId], resourceId: catalog.list('filter')[i]!.id, intensity: 0.8 });
    run('add_keyframes', { clipId, keyframes: [{ path: 'transform.scale', timeMs: 0, value: 1 }, { path: 'transform.scale', timeMs: 2900, value: 1.25 }] });
  }
  run('add_transition', { clipIds: [main[0]!], resourceId: 'transition_push', durationMs: 600 });
  for (let i = 0; i < 3; i++) {
    const { clipId } = run('add_clip', { assetId: video(`pip${i}`), durationMs: 12_000, trackId: 'new', atMs: 0 });
    run('set_properties', { clipIds: [clipId], properties: { 'transform.scale': 0.3, 'transform.x': -0.3 + i * 0.3, 'transform.y': 0.3 } });
    run('set_mask', { clipIds: [clipId], mask: { resourceId: 'mask_rectangle', width: 0.96, height: 0.96, roundness: 0.2 } });
    if (i === 0) run('set_color', { clipIds: [clipId], basic: { saturation: 20 } });
  }
  for (let i = 0; i < 5; i++) run('add_text', { content: `字幕 ${i}`, atMs: 0, durationMs: 12_000, trackId: 'new' });
  run('add_effect_clip', { resourceId: 'effect_vignette', atMs: 0, durationMs: 12_000 });
  const { clipId } = run('add_adjustment_clip', { atMs: 0, durationMs: 12_000 });
  run('set_color', { clipIds: [clipId], basic: { brightness: 5, contrast: 8 } });
  return e.draft;
}
export const clipsOf = (d: Draft): Clip[] => d.tracks.flatMap((t) => t.clips);

/** 每个素材时刻一帧新画面，与真实解码一致；文字位图不变 */
export function fakeDeps(): RendererDeps {
  const bitmap = (width: number, height: number) => ({ width, height }) as unknown as ImageBitmap;
  const frame = (r: FrameRequest): MediaFrame => ({ source: bitmap(r.asset.width, r.asset.height), width: r.asset.width, height: r.asset.height, rotation: 0, key: `${r.asset.id}@${Math.floor(r.sourceMs / 33.34)}` });
  const texts = new Map<string, ImageBitmap>();
  const content: ContentRenderer = {
    prepare: async () => undefined, measure: () => ({ width: 600, height: 90 }),
    render: (_d, layer) => { let source = texts.get(layer.clip.id); if (!source) texts.set(layer.clip.id, (source = bitmap(700, 160))); return { source, width: 700, height: 160, resolution: 1, originX: 350, originY: 80, key: layer.clip.id }; },
  };
  return {
    frames: { getFrame: async (r) => frame(r), peekFrame: frame, retain() {}, dispose() {} }, content,
    mattes: { getMatte: async () => null, peekMatte: () => null }, faces: { getFaces: async () => [], peekFaces: () => [] },
    files: { get: async () => null } as unknown as RendererDeps['files'], catalog,
  };
}
export function drive(renderer: Renderer, draft: Draft, frames: number, fromMs = 0): void {
  for (let i = 0; i < frames; i++) renderer.renderNow(draft, 'root', fromMs + (i * 1000) / 30);
}
