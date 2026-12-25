import './canvas-stub.ts';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { GraphicSchema, clipEnd, graphicOf, graphicProblem, graphicTimings, mainTrack, realignGraphic, type Clip } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import { buildGraphicDemo, graphicDemoFiles } from '@/content/graphic-demo/build.ts';

const root = join(import.meta.dirname, '../../../..'), assets = join(root, 'apps/web/public/content');
describe('动效示例', () => {
  const draft = buildGraphicDemo({}), clips: Clip[] = draft.tracks.flatMap((t) => t.clips), graphics = clips.filter((c) => graphicOf(draft, c));
  it('四段动效都带着完整的源码和参数，时长与画面首尾相接', () => {
    expect(graphics.length).toBe(4);
    for (const c of graphics) { const g = graphicOf(draft, c)!; GraphicSchema.parse(g); expect(graphicProblem(g)).toBeNull(); expect(g.files['index.tsx']).toContain('export default'); expect(c.durationMs).toBe(g.durationMs); }
    expect(clipEnd(mainTrack(draft).clips.at(-1)!)).toBe(20_100);
    expect(draft.tracks.every((t) => t.clips.length > 0)).toBe(true);
  });
  it('柱子从说出「涨」字那一刻长起来，各处时刻都与配音对齐', () => {
    const growth = graphics.find((c) => 'growAtMs' in graphicOf(draft, c)!.props)!, grow = graphicTimings(draft, 'root', growth).find((t) => t.key === 'growAtMs')!;
    expect(grow.text).toBe('涨了三倍');
    const voice = Object.values(draft.assets).find((a) => a.name.includes('涨了三倍'))!, word = voice.analysis!.transcript![0]!.words!.find((w) => w.text === '涨')!;
    const spoken = clips.find((c) => c.type === 'audio' && c.assetId === voice.id)!;
    expect(Math.abs(grow.atMs - (spoken.startMs + word.startMs))).toBeLessThanOrEqual(34);
    for (const c of graphics) expect(realignGraphic(draft, 'root', c)).toBeNull();
  });
  it('素材齐全且不超过 6.5MB', () => {
    const paths = graphicDemoFiles.filter((f) => f !== 'aurora.mp4').map((f) => join(assets, 'graphic-demo', f));
    for (const p of [...paths, join(assets, 'graphic-demo/poster.jpg')]) expect(existsSync(p), p).toBe(true);
    expect(paths.reduce((n, p) => n + statSync(p).size, 0)).toBeLessThan(6.5 * 1024 * 1024);
  });
});

describe('动效范例', () => {
  const dir = join(root, 'packages/cli/graphic-kit/examples');
  it.each(readdirSync(dir))('%s：参数齐全，只引用允许的模块', (name) => {
    const { title, ...settings } = JSON.parse(readFileSync(join(dir, name, 'graphic.json'), 'utf8')), code = readFileSync(join(dir, name, 'index.tsx'), 'utf8');
    expect(title).toBeTruthy();
    const g = GraphicSchema.parse({ engine: 'remotion', files: { 'index.tsx': code }, ...settings });
    expect(graphicProblem(g)).toBeNull();
    for (const [, from] of code.matchAll(/from '([^']+)'/g)) expect(['react', 'remotion', '@opencut/kit']).toContain(from);
    expect(code).not.toMatch(/Math\.random|Date\.now|setTimeout|transition:/);
  });
});
