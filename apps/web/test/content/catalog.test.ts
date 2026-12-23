import './canvas-stub.ts';
import { catalog, type AudioResource, type ResourceKind } from '@opencut/core';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import peaks from '@/content/audio/peaks.json';
import { effects } from '@/content/audio/studio/sfx.ts';
import { songs } from '@/content/audio/studio/songs.ts';
import { stickers } from '@/content/stickers/index.ts';
import { templates } from '@/content/templates/index.ts';
import { textAnimationIds } from '@/content/text/animations.ts';
import { FONT_FILES } from '@/content/text/fonts.ts';

const PUBLIC = join(import.meta.dirname, '../../public/content');
const ids = (kind: ResourceKind) => catalog.list(kind).map((r) => r.id).sort();
const sorted = (list: string[]) => [...list].sort();

describe('目录与实现一一对应', () => {
  it('字体、贴纸、文字动画、文字模板', () => {
    expect(ids('font')).toEqual(sorted(Object.keys(FONT_FILES)));
    expect(ids('sticker')).toEqual(sorted(Object.keys(stickers)));
    expect(ids('textTemplate')).toEqual(sorted(Object.keys(templates)));
    const animations = catalog.list('animation').filter((r) => r.target === 'text');
    const base = new Set(textAnimationIds());
    // 出场多数复用同名入场的倒放
    for (const a of animations) expect(base.has(a.id) || base.has(a.id.replace(/_out$/, '_in')), a.id).toBe(true);
  });
  it('音乐与音效都有乐谱、文件和波形', () => {
    expect(ids('music')).toEqual(sorted(songs.map((s) => `music_${s.id}`)));
    expect(ids('sfx')).toEqual(sorted(Object.keys(effects).map((id) => `sfx_${id}`)));
    const files = readdirSync(join(PUBLIC, 'audio')).map((f) => f.replace('.opus', ''));
    expect(sorted(files)).toEqual(sorted([...ids('music'), ...ids('sfx')]));
    expect(sorted(Object.keys(peaks))).toEqual(sorted(files));
  });
  it('每个字体都带许可证与分片清单，清单里的文件都在', () => {
    for (const slug of new Set(Object.values(FONT_FILES).map((f) => f.slug))) {
      const dir = join(PUBLIC, 'fonts', slug);
      expect(readFileSync(join(dir, 'LICENSE.txt'), 'utf8').length, slug).toBeGreaterThan(500);
      const faces = JSON.parse(readFileSync(join(dir, 'faces.json'), 'utf8')) as { file: string }[];
      expect(faces.length).toBeGreaterThan(0);
      for (const f of faces) expect(existsSync(join(dir, f.file)), `${slug}/${f.file}`).toBe(true);
    }
  });
});

describe('内容数量与规格', () => {
  it('数量', () => {
    expect(ids('textStyle').length).toBeGreaterThanOrEqual(40);
    expect(ids('textTemplate').length).toBeGreaterThanOrEqual(30);
    expect(ids('sticker').length).toBeGreaterThanOrEqual(80);
    expect(Object.values(stickers).filter((s) => s.period > 0).length).toBeGreaterThanOrEqual(40);
    expect(ids('music').length).toBeGreaterThanOrEqual(24);
    expect(ids('sfx').length).toBeGreaterThanOrEqual(50);
  });
  it('配乐 30 到 90 秒，速度与调式多样，整体积小', () => {
    const music = catalog.list('music') as AudioResource[];
    for (const m of music) { expect(m.durationMs).toBeGreaterThanOrEqual(30_000); expect(m.durationMs).toBeLessThanOrEqual(90_000); expect(m.bpm).toBeGreaterThan(50); }
    expect(new Set(songs.map((s) => s.bpm)).size).toBeGreaterThan(15);
    expect(new Set(songs.map((s) => `${s.key}${s.mode}`)).size).toBeGreaterThan(10);
    const bytes = readdirSync(join(PUBLIC, 'audio')).reduce((n, f) => n + statSync(join(PUBLIC, 'audio', f)).size, 0);
    expect(bytes).toBeLessThan(30 * 1024 * 1024);
  });
  it('名称不重复，都有中文名与说明', () => {
    for (const kind of ['textStyle', 'textTemplate', 'sticker', 'font', 'music', 'sfx'] as const) {
      const list = catalog.list(kind);
      expect(new Set(list.map((r) => r.name)).size, kind).toBe(list.length);
      for (const r of list) { expect(r.description.length, r.id).toBeGreaterThan(3); expect(r.tags.length, r.id).toBeGreaterThan(0); }
    }
  });
});
