import { BEAUTY_SHAPE, BEAUTY_SKIN, BeautySchema, type Beauty, type PictureClip } from '@opencut/core';
import { ScanFace } from 'lucide-react';
import { dispatch } from '@/store';
import { Section } from '@/ui';
import { KeyframeToggle, PropertyRow } from './rows.tsx';
import css from './inspector.module.css';

/** 一键效果：数值偏克制，之后可逐项微调 */
const PRESETS: { id: string; name: string; hint: string; beauty: Partial<Beauty> }[] = [
  { id: 'natural', name: '自然', hint: '轻微匀肤，几乎看不出修饰', beauty: { smooth: 0.3, brighten: 0.15, rosy: 0.1, brightEyes: 0.15 } },
  { id: 'clear', name: '清透', hint: '肤色更亮更干净，眼睛有神', beauty: { smooth: 0.45, brighten: 0.35, rosy: 0.15, brightEyes: 0.35, whitenTeeth: 0.3 } },
  { id: 'refined', name: '精致', hint: '匀肤提亮，再加轻微瘦脸大眼', beauty: { smooth: 0.5, brighten: 0.3, rosy: 0.2, brightEyes: 0.35, whitenTeeth: 0.3, slimFace: 0.3, bigEyes: 0.2, slimNose: 0.2 } },
];
const EMPTY = BeautySchema.parse({});
const same = (a: Beauty | null, b: Partial<Beauty> | null): boolean => { const x = a ?? EMPTY, y = { ...EMPTY, ...b }; return (Object.keys(EMPTY) as (keyof Beauty)[]).every((k) => Math.abs(x[k] - y[k]) < 1e-6); };

export function BeautyPage({ clips }: { clips: readonly PictureClip[] }) {
  const ids = clips.map((c) => c.id), beauty = 'beauty' in clips[0]! ? clips[0].beauty : null, animated = clips.some((c) => Object.keys(c.keyframes).some((k) => k.startsWith('beauty.')));
  const apply = (value: Partial<Beauty> | null, name: string) => dispatch('set_beauty', { clipIds: ids, beauty: value && { ...EMPTY, ...value } }, { label: value ? `美颜：${name}` : '关闭美颜' });
  const active = animated ? null : beauty === null || same(beauty, null) ? 'none' : PRESETS.find((p) => same(beauty, p.beauty))?.id ?? null;
  const group = (title: string, keys: readonly (keyof Beauty)[]) => (
    <Section title={title} actions={<KeyframeToggle clips={clips} paths={keys.map((k) => `beauty.${k}`)} label={title} />}>{keys.map((k) => <PropertyRow key={k} clips={clips} path={`beauty.${k}`} />)}</Section>
  );
  return (
    <>
      <div className={css.block}>
        <div className={css.presets} role="radiogroup" aria-label="一键美颜">
          {[{ id: 'none', name: '原图', hint: '不做美颜', beauty: null }, ...PRESETS].map((p) => <button key={p.id} type="button" role="radio" aria-checked={active === p.id} title={p.hint} onClick={() => apply(p.beauty, p.name)}><ScanFace size={18} strokeWidth={1.6} />{p.name}</button>)}
        </div>
        <p className={css.tip}>自动识别画面里的每张脸，没有人脸时画面不变。</p>
      </div>
      {group('皮肤与五官', BEAUTY_SKIN)}
      {group('脸型', BEAUTY_SHAPE)}
    </>
  );
}
