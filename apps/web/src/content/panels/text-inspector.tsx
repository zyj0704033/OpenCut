import { TextBackgroundSchema, TextGlowSchema, TextShadowSchema, TextStrokeSchema, catalog, type Clip, type PropertyDisplay, type TextClip, type TextStyle, type TextStylePatch } from '@opencut/core';
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowRightLeft, Ban, Bold, Italic, Plus, Strikethrough, Trash2, Type, Underline } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { dispatch, dispatchAll, useUi } from '@/store';
import { propertyCalls, resetProperties } from '@/workspace/inspector/edit.ts';
import { KeyframeToggle, useProperty } from '@/workspace/inspector/rows.tsx';
import { Button, ColorField, Field, IconButton, Input, NumberField, PopoverButton, ResourceBrowser, Section, Segmented, Slider, Switch, TextArea } from '@/ui';
import { ContentThumb, contentThumb } from './content-thumb.tsx';
import css from './content.module.css';
import { FontPicker } from './font-picker.tsx';
import { abandonLive, live, runAt, styleCalls, type StyleTarget } from './live.ts';

const NONE: TextStylePatch = { color: '#ffffff', gradient: null, strokes: [], shadow: null, glow: null, background: null, presetId: null };
const ALIGN = [{ value: 'left', label: '左对齐', icon: AlignLeft }, { value: 'center', label: '居中', icon: AlignCenter }, { value: 'right', label: '右对齐', icon: AlignRight }, { value: 'justify', label: '两端对齐', icon: AlignJustify }] as const;

export function TextInspector({ clips }: { clips: readonly Clip[] }) {
  const texts = clips as readonly TextClip[], clip = texts[0]!, single = texts.length === 1, group = clip.caption?.groupId, caption = group !== undefined && texts.every((c) => c.caption?.groupId === group);
  const [range, setRange] = useState<StyleTarget['range']>(null), all = useUi((s) => s.captionSync);
  useEffect(() => abandonLive, []);
  const target: StyleTarget = { clips: texts, groupId: caption && all ? group : null, range: single && !clip.text.template && range && range.end <= clip.text.content.length ? range : null };
  const style: TextStyle = { ...clip.text.style, ...(target.range && !target.groupId ? runAt(clip.text.runs, target.range.start) : undefined) } as TextStyle;
  const set = (patch: TextStylePatch, label: string, presetId?: string) => { dispatchAll(styleCalls(target, patch, presetId), { label }); };
  const edit = <T,>(patch: (v: T) => TextStylePatch, label: string) => live<T>((v) => styleCalls(target, patch(v)), label);
  /** 滑杆加数值框的一行 */
  const row = (label: string, value: number, [min, max, step]: [number, number, number], patch: (v: number) => TextStylePatch, o: { display?: PropertyDisplay; reset?: number; digits?: number; hard?: [number, number]; /** 界面上的简短名称，所在分组已说明对象 */ short?: string; /** 可打关键帧的属性路径 */ path?: string } = {}): ReactNode => {
    if (o.path) return <KeyRow key={label} clips={texts} target={target} path={o.path} label={label} still={value} range={[min, max, step]} patch={patch} {...o} />;
    const on = edit(patch, `修改${label}`);
    return <Field key={label} label={o.short ?? label} {...(o.reset === undefined ? {} : { onReset: () => set(patch(o.reset!), `重置${label}`) })}><Slider label={label} value={value} min={min} max={max} step={step} origin={o.reset} {...on} /><NumberField label={`${label}数值`} value={value} min={o.hard?.[0] ?? min} max={o.hard?.[1] ?? max} step={step} display={o.display} digits={o.digits} {...on} /><span className={css.keyGap} /></Field>;
  };
  const color = (label: string, value: string, patch: (v: string) => TextStylePatch, alpha = false) => <Field key={label} label="颜色"><ColorField label={label} value={value} alpha={alpha} {...edit(patch, `修改${label}`)} /></Field>;
  const toggle = (icon: typeof Bold, label: string, key: 'bold' | 'italic' | 'underline' | 'strikethrough') => { const Icon = icon; return <button type="button" className={css.toggle} title={label} aria-label={label} aria-pressed={style[key]} onClick={() => set({ [key]: !style[key] }, label)}><Icon size={15} /></button>; };
  const { shadow, glow, background, gradient, strokes } = style, percent = { display: 'percent' as const };
  return (
    <div data-testid="text-inspector">
      {caption && <div className={css.sync}><CaptionSync /></div>}
      {single && <Content clip={clip} range={target.range} onRange={setRange} />}
      <Section title="文字">
        <Field label="字体"><FontPicker value={style.fontId} onPick={(fontId) => set({ fontId }, '更换字体')} /></Field>
        {row('字号', style.fontSize, [1, 40, 0.5], (fontSize) => ({ fontSize }), { path: 'text.style.fontSize', hard: [0.5, 100], digits: 1 })}
        <Field label="样式"><div className={css.toggles}>{toggle(Bold, '加粗', 'bold')}{toggle(Italic, '倾斜', 'italic')}{toggle(Underline, '下划线', 'underline')}{toggle(Strikethrough, '删除线', 'strikethrough')}</div></Field>
        {row('字间距', style.letterSpacing, [-0.2, 1, 0.01], (letterSpacing) => ({ letterSpacing }), { ...percent, path: 'text.style.letterSpacing', reset: 0, hard: [-0.5, 5] })}
        {row('行间距', style.lineHeight, [0.8, 2.5, 0.05], (lineHeight) => ({ lineHeight }), { path: 'text.style.lineHeight', reset: 1.25, hard: [0.5, 5] })}
        <Field label="对齐"><div className={css.toggles} role="radiogroup" aria-label="对齐">{ALIGN.map(({ value, label, icon: Icon }) => <button key={value} type="button" role="radio" aria-checked={style.align === value} aria-pressed={style.align === value} className={css.toggle} title={label} aria-label={label} onClick={() => set({ align: value }, label)}><Icon size={15} /></button>)}</div></Field>
        <Field label="方向"><Segmented label="文字方向" value={style.direction} options={[{ value: 'horizontal', label: '横排' }, { value: 'vertical', label: '竖排' }]} onChange={(direction) => set({ direction }, '文字方向')} /></Field>
        {style.direction === 'horizontal' && row('弯曲', style.curve, [-360, 360, 5], (curve) => ({ curve }), { path: 'text.style.curve', display: 'degree', reset: 0 })}
        <Field label="自动换行"><Switch label="自动换行" checked={style.maxWidth !== null} onChange={(v) => set({ maxWidth: v ? 0.9 : null }, '自动换行')} /></Field>
        {style.maxWidth !== null && row('换行宽度', style.maxWidth, [0.1, 1.2, 0.01], (maxWidth) => ({ maxWidth }), { ...percent, reset: 0.9, hard: [0.05, 2] })}
      </Section>
      <Section title="花字"><Presets value={clip.text.style.presetId} onPick={(id) => (id ? set({}, `花字「${catalog.get(id)!.name}」`, id) : dispatchAll(styleCalls({ ...target, range: null }, NONE), { label: '清除花字' }))} /></Section>
      <Section title="填充">
        <Field label="类型"><Segmented label="填充类型" value={gradient ? 'gradient' : 'solid'} options={[{ value: 'solid', label: '纯色' }, { value: 'gradient', label: '渐变' }]} onChange={(v) => set({ gradient: v === 'solid' ? null : { angle: 90, stops: [{ offset: 0, color: style.color.slice(0, 7) }, { offset: 1, color: '#ff7a3d' }] } }, '填充类型')} /></Field>
        {!gradient && color('颜色', style.color, (v) => ({ color: v, gradient: null }), true)}
        {gradient && <>
          <Field label="颜色">
            <div className={css.stops}>
              {gradient.stops.map((s, i) => <ColorField key={i} label={`渐变颜色 ${i + 1}`} value={s.color} {...edit<string>((v) => ({ gradient: { ...gradient, stops: gradient.stops.map((x, k) => (k === i ? { ...x, color: v } : x)) } }), '修改渐变')} />)}
              {gradient.stops.length < 5 && <IconButton size="s" icon={Plus} label="增加颜色" onClick={() => set({ gradient: { ...gradient, stops: spread([...gradient.stops.map((s) => s.color), '#ffffff']) } }, '增加渐变颜色')} />}
              {gradient.stops.length > 2 && <IconButton size="s" icon={Trash2} label="减少颜色" onClick={() => set({ gradient: { ...gradient, stops: spread(gradient.stops.slice(0, -1).map((s) => s.color)) } }, '减少渐变颜色')} />}
              <IconButton size="s" icon={ArrowRightLeft} label="颜色反向" onClick={() => set({ gradient: { ...gradient, stops: gradient.stops.map((s) => ({ offset: 1 - s.offset, color: s.color })).reverse() } }, '渐变反向')} />
            </div>
          </Field>
          {row('角度', gradient.angle, [-180, 180, 5], (angle) => ({ gradient: { ...gradient, angle } }), { display: 'degree', reset: 90, hard: [-360, 360] })}
        </>}
      </Section>
      <Section title="描边" enabled={strokes.length > 0} onToggle={(v) => set({ strokes: v ? [TextStrokeSchema.parse({})] : [] }, v ? '开启描边' : '关闭描边')}>
        {strokes.map((s, i) => {
          const change = (patch: Partial<typeof s>) => ({ strokes: strokes.map((x, k) => (k === i ? { ...x, ...patch } : x)) }), n = strokes.length > 1 ? ` ${i + 1}` : '';
          return (
            <div key={i} className={css.layer}>
              {strokes.length > 1 && <div className={css.layerHead}>{i === 0 ? '内层' : i === strokes.length - 1 ? '最外层' : `第 ${i + 1} 层`}<IconButton size="s" icon={Trash2} label={`删除描边${n}`} onClick={() => set({ strokes: strokes.filter((_, k) => k !== i) }, '删除描边')} /></div>}
              {color(`描边颜色${n}`, s.color, (v) => change({ color: v }))}
              {row(`描边粗细${n}`, s.width, [0, 0.4, 0.005], (width) => change({ width }), { ...percent, short: '粗细', hard: [0, 1] })}
              {row(`描边不透明${n}`, s.opacity, [0, 1, 0.01], (opacity) => change({ opacity }), { ...percent, short: '不透明度' })}
            </div>
          );
        })}
        {strokes.length > 0 && strokes.length < 4 && <Button size="s" icon={Plus} onClick={() => set({ strokes: [...strokes, { color: strokes.at(-1)!.color.toLowerCase().startsWith('#ffffff') ? '#000000' : '#ffffff', width: 0.06, opacity: 1 }] }, '增加描边')}>再加一层描边</Button>}
      </Section>
      <Section title="阴影" enabled={shadow !== null} onToggle={(v) => set({ shadow: v ? TextShadowSchema.parse({}) : null }, v ? '开启阴影' : '关闭阴影')}>
        {shadow && <>
          {color('阴影颜色', shadow.color, (v) => ({ shadow: { ...shadow, color: v } }))}
          {row('阴影不透明', shadow.opacity, [0, 1, 0.01], (opacity) => ({ shadow: { ...shadow, opacity } }), { ...percent, short: '不透明度' })}
          {row('模糊度', shadow.blur, [0, 1, 0.01], (blur) => ({ shadow: { ...shadow, blur } }), { ...percent, short: '模糊', hard: [0, 2] })}
          {row('阴影距离', shadow.distance, [0, 0.6, 0.01], (distance) => ({ shadow: { ...shadow, distance } }), { ...percent, path: 'text.style.shadow.distance', short: '距离', hard: [0, 2] })}
          {row('阴影角度', shadow.angle, [-180, 180, 5], (angle) => ({ shadow: { ...shadow, angle } }), { display: 'degree', short: '角度', hard: [-360, 360] })}
          {shadow.blur === 0 && <p className={css.hint}>模糊度为 0 时呈现立体厚度效果</p>}
        </>}
      </Section>
      <Section title="发光" enabled={glow !== null} onToggle={(v) => set({ glow: v ? TextGlowSchema.parse({ color: '#ff4fd8' }) : null }, v ? '开启发光' : '关闭发光')}>
        {glow && <>
          {color('发光颜色', glow.color, (v) => ({ glow: { ...glow, color: v } }))}
          {row('发光强度', glow.intensity, [0, 1, 0.01], (intensity) => ({ glow: { ...glow, intensity } }), { ...percent, path: 'text.style.glow.intensity', short: '强度' })}
          {row('发光范围', glow.radius, [0, 1.5, 0.01], (radius) => ({ glow: { ...glow, radius } }), { ...percent, path: 'text.style.glow.radius', short: '范围', hard: [0, 3] })}
        </>}
      </Section>
      <Section title="背景" enabled={background !== null} onToggle={(v) => set({ background: v ? TextBackgroundSchema.parse({}) : null }, v ? '开启背景' : '关闭背景')}>
        {background && <>
          {color('背景颜色', background.color, (v) => ({ background: { ...background, color: v } }))}
          <Field label="形状"><Segmented label="背景形状" value={background.shape} options={[{ value: 'block', label: '整块' }, { value: 'line', label: '逐行' }]} onChange={(shape) => set({ background: { ...background, shape } }, '背景形状')} /></Field>
          {row('背景不透明', background.opacity, [0, 1, 0.01], (opacity) => ({ background: { ...background, opacity } }), { ...percent, path: 'text.style.background.opacity', short: '不透明度' })}
          {row('圆角', background.radius, [0, 1.5, 0.01], (radius) => ({ background: { ...background, radius } }), { ...percent, hard: [0, 3] })}
          {row('左右边距', background.paddingX, [0, 2, 0.01], (paddingX) => ({ background: { ...background, paddingX } }), { ...percent, hard: [0, 5] })}
          {row('上下边距', background.paddingY, [0, 2, 0.01], (paddingY) => ({ background: { ...background, paddingY } }), { ...percent, hard: [0, 5] })}
          {row('水平偏移', background.offsetX, [-1, 1, 0.01], (offsetX) => ({ background: { ...background, offsetX } }), { ...percent, reset: 0, hard: [-5, 5] })}
          {row('垂直偏移', background.offsetY, [-1, 1, 0.01], (offsetY) => ({ background: { ...background, offsetY } }), { ...percent, reset: 0, hard: [-5, 5] })}
        </>}
      </Section>
    </div>
  );
}
/** 文本与画面两页共用同一个开关 */
export function CaptionSync() {
  const on = useUi((s) => s.captionSync), set = useUi((s) => s.set);
  return <Field label="应用整组"><Switch label="样式应用到整组字幕" checked={on} onChange={(captionSync) => set({ captionSync })} /><span className={css.hint}>样式和位置同步到同一批字幕</span></Field>;
}
interface KeyRowProps { clips: readonly TextClip[]; target: StyleTarget; path: string; label: string; /** 没有关键帧时的值，已计入选中文字的局部样式 */ still: number; range: [number, number, number]; patch(v: number): TextStylePatch; display?: PropertyDisplay; reset?: number; digits?: number; hard?: [number, number]; short?: string }
/** 可打关键帧的数值行：没有关键帧时改整体或选中文字，有关键帧时写到播放头处 */
function KeyRow({ clips, target, path, label, still, range: [min, max, step], patch, display, reset, digits, hard, short }: KeyRowProps) {
  const { value, animated } = useProperty(clips, path), now = animated && !target.range ? (value as number) : still;
  const on = live<number>((v) => (animated && !target.range ? propertyCalls(clips, { [path]: v }) : styleCalls(target, patch(v))), `修改${label}`);
  const back = () => { if (animated) resetProperties(clips, [path], `重置${label}`); else dispatchAll(styleCalls(target, patch(reset!)), { label: `重置${label}` }); };
  return (
    <Field label={short ?? label} {...(reset === undefined ? {} : { onReset: back })}>
      <Slider label={label} value={now} min={min} max={max} step={step} origin={reset} {...on} />
      <NumberField label={`${label}数值`} value={now} min={hard?.[0] ?? min} max={hard?.[1] ?? max} step={step} display={display} digits={digits} {...on} />
      {target.range ? <span className={css.keyGap} /> : <KeyframeToggle clips={clips} paths={[path]} label={label} />}
    </Field>
  );
}
const spread = (colors: string[]) => colors.map((color, i) => ({ color, offset: i / (colors.length - 1) }));

function Content({ clip, range, onRange }: { clip: TextClip; range: StyleTarget['range']; onRange(r: StyleTarget['range']): void }) {
  const { template, content } = clip.text, resource = template ? catalog.getOf('textTemplate', template.resourceId) : undefined;
  return (
    <Section title={resource ? `模板 · ${resource.name}` : '内容'}>
      {template && resource ? <div className={css.slotInputs}>
        {resource.slots.map((s, i) => <Field key={i} label={s.label}><Input data-text-input={i ? undefined : ''} aria-label={s.label} value={template.slots[i] ?? s.default} onChange={(e) => { const slots = resource.slots.map((d, k) => template.slots[k] ?? d.default); slots[i] = e.target.value; dispatch('set_text', { clipId: clip.id, templateSlots: slots }, { mergeKey: `slot-${clip.id}-${i}`, label: '修改文字' }); }} /></Field>)}
        <div className={css.toggles}>
          <PopoverButton label="更换模板" placement="bottom-end" button={({ ref, toggle }) => <button ref={ref} type="button" className="ui-btn" data-size="s" onClick={toggle}>更换模板</button>}>{() => <div style={{ width: 340, height: 420 }}><ResourceBrowser kinds={['textTemplate']} pickOnClick draggable={false} activeId={template.resourceId} minCardWidth={96} thumbnail={contentThumb} onPick={(r) => dispatch('set_text', { clipId: clip.id, templateId: r.id }, { label: `更换模板「${r.name}」` })} /></div>}</PopoverButton>
          <Button size="s" icon={Type} onClick={() => dispatch('set_text', { clipId: clip.id, templateId: null }, { label: '转为普通文字' })}>转为普通文字</Button>
        </div>
      </div> : <>
        <TextArea data-text-input="" aria-label="文字内容" rows={3} value={content} onChange={(e) => dispatch('set_text', { clipId: clip.id, content: e.target.value }, { mergeKey: `text-${clip.id}`, label: '修改文字' })}
          onSelect={(e) => { const { selectionStart: start, selectionEnd: end } = e.currentTarget; onRange(end > start && end - start < content.length ? { start, end } : null); }} />
        <p className={css.hint}>{range ? `正在单独设置「${content.slice(range.start, range.end).slice(0, 12)}」的字体、字号、颜色与描边` : '在框中选中部分文字，可单独设置它的样式'}</p>
      </>}
    </Section>
  );
}
function Presets({ value, onPick }: { value: string | null; onPick(id: string | null): void }) {
  const [hovered, setHovered] = useState<string | null>(null);
  return (
    <div className={css.presets} style={{ maxHeight: 204, overflowY: 'auto', padding: 2 }}>
      <button type="button" aria-label="无花字" title="无" aria-pressed={value === null} onClick={() => onPick(null)}><Ban size={16} /></button>
      {catalog.list('textStyle').map((r) => <button key={r.id} type="button" title={r.name} aria-label={`花字 ${r.name}`} aria-pressed={value === r.id} onPointerEnter={() => setHovered(r.id)} onPointerLeave={() => setHovered(null)} onClick={() => onPick(r.id)}><ContentThumb resource={r} hovered={hovered === r.id} /></button>)}
    </div>
  );
}
