import './canvas-stub.ts';
import { clipEnd, mainTrack, type Clip } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import { buildDemo } from '@/content/demo/build.ts';

describe('示例工程', () => {
  const draft = buildDemo({}), clips: Clip[] = draft.tracks.flatMap((t) => t.clips);
  it('全部由合法命令生成，剪切点都在拍上', () => {
    const main = mainTrack(draft).clips;
    for (const c of main) expect(clipEnd(c) % 2000 === 0 || Math.abs((clipEnd(c) * 3) / 2000 - Math.round((clipEnd(c) * 3) / 2000)) < 0.01, `${c.id} ${clipEnd(c)}`).toBe(true);
    expect(clipEnd(main.at(-1)!)).toBe(Math.round((64 * 2000) / 3));
  });
  it('覆盖主要能力，且没有多余的空轨', () => {
    const picture = clips.filter((c) => 'chromaKey' in c);
    expect(picture.some((c) => c.chromaKey)).toBe(true);
    expect(picture.some((c) => c.masks[0] && c.keyframes[`masks.${c.masks[0].id}.width`])).toBe(true);
    expect(picture.some((c) => 'speed' in c && c.speed.mode === 'curve')).toBe(true);
    for (const type of ['compound', 'text', 'sticker', 'filter', 'effect', 'adjustment', 'audio'] as const) expect(clips.some((c) => c.type === type), type).toBe(true);
    expect(draft.tracks.every((t) => t.clips.length > 0)).toBe(true);
    expect(draft.tracks.length).toBeLessThan(20);
  });
});
