import { catalog } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import { ANIMATIONS, motionOf } from '@/engine/render/animations.ts';
import { EFFECTS } from '@/engine/render/effects.ts';
import { FILTERS } from '@/engine/render/filters.ts';
import { MASKS } from '@/engine/render/masks.ts';
import { TRANSITIONS } from '@/engine/render/transitions.ts';

describe('目录与引擎实现一一对应', () => {
  const pairs = [['filter', FILTERS], ['effect', EFFECTS], ['transition', TRANSITIONS], ['mask', MASKS]] as const;
  it.each(pairs)('%s', (kind, implemented) => {
    expect(Object.keys(implemented).sort()).toEqual(catalog.list(kind).map((r) => r.id).sort());
  });
  it('animation', () => {
    expect(Object.keys(ANIMATIONS).sort()).toEqual(catalog.list('animation').filter((a) => a.target === 'picture').map((r) => r.id).sort());
  });
  it('数量与元数据完整，同类中名称不重复', () => {
    const pictures = catalog.list('animation').filter((a) => a.target === 'picture');
    for (const list of [catalog.list('filter'), catalog.list('effect'), catalog.list('transition'), pictures]) {
      expect(list.length).toBeGreaterThanOrEqual(40);
      const names = list.map((r) => (r.kind === 'animation' ? r.slot + r.name : r.name));
      expect(new Set(names).size).toBe(names.length);
      for (const r of list) { expect(r.description.length).toBeGreaterThan(4); expect(r.tags.length).toBeGreaterThan(0); }
    }
  });
  it('着色器用到的参数都已在目录中声明，声明的参数都被用到', () => {
    for (const [id, def] of [...Object.entries(EFFECTS), ...Object.entries(TRANSITIONS)]) {
      const keys = new Set((catalog.get(id)?.params ?? []).map((p) => p.key)), code = `${def.glsl} ${def.lib ?? ''}`;
      for (const [, k] of code.matchAll(/\bu_(\w+)/g)) expect(keys, `${id} 的 ${k}`).toContain(k);
      for (const k of keys) {
        const used = k === 'intensity' ? /\bI\b/.test(code) || 'soft' in def : k === 'speed' ? /\bT\b/.test(code) : k === 'direction' ? code.includes('uDir') : code.includes(`u_${k}`);
        expect(used, `${id} 声明了未使用的 ${k}`).toBe(true);
      }
    }
  });
});

describe('动画', () => {
  const at = (id: string, slot: 'in' | 'out' | 'loop', progress: number) => motionOf([{ slot, ref: { resourceId: id, durationMs: 500, params: {} }, progress }]);
  const animations = catalog.list('animation').filter((a) => a.target === 'picture');
  it('入场结束、出场开始时画面完全就位，不跳变', () => {
    for (const a of animations.filter((x) => x.slot !== 'loop')) {
      const m = at(a.id, a.slot, a.slot === 'in' ? 1 : 0);
      for (const [k, still] of [['x', 0], ['y', 0], ['scaleX', 1], ['scaleY', 1], ['rotation', 0], ['rotationX', 0], ['rotationY', 0], ['skew', 0], ['opacity', 1], ['blur', 0], ['flash', 0], ['split', 0], ['revealAmount', 1]] as const) expect(m[k], `${a.id}.${k}`).toBeCloseTo(still, 5);
    }
  });
  it('入场开始时不是完整画面，循环动画首尾衔接', () => {
    for (const a of animations) {
      if (a.slot === 'loop') {
        const m = at(a.id, 'loop', 0), n = at(a.id, 'loop', 1);
        for (const k of ['x', 'y', 'scaleX', 'opacity', 'flash', 'skew'] as const) expect(Math.abs(m[k] - n[k]), `${a.id}.${k}`).toBeLessThan(0.02);
        for (const k of ['rotation', 'rotationX', 'rotationY'] as const) expect(Math.abs(Math.sin(((m[k] - n[k]) * Math.PI) / 360)), `${a.id}.${k}`).toBeLessThan(0.02);
      } else {
        const m = at(a.id, a.slot, a.slot === 'in' ? 0 : 1);
        expect(m.opacity === 0 || m.revealAmount === 0 || m.flash > 0.9 || Math.abs(m.x) > 0.05 || m.scaleX < 0.05, a.id).toBe(true);
      }
    }
  });
});
