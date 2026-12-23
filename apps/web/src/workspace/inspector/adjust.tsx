import {
  CurvesSchema, HSL_CHANNELS, HSL_LABELS, WHEELS, WHEEL_LABELS, WheelsSchema, call, isPictureClip,
  type AdjustmentClip, type Clip, type ColorAdjust, type CommandCall, type CurvePoint, type Curves, type HslChannel, type PictureClip,
} from '@opencut/core';
import { BookmarkPlus, CopyCheck, RotateCcw } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { importFiles, pickFiles } from '@/app/import.ts';
import { currentSequence, dispatch, dispatchAll, useEditor } from '@/store';
import { Button, IconButton, Section, Segmented, Select, Slider, hsvaToHex, promptDialog, toast } from '@/ui';
import { insertPoint, isLinearCurve, movePoint, sampleCurve } from '../lib/curves.ts';
import { prefsStore, sessionStore, useSession } from '../state.ts';
import { propertyCalls, resetProperties, useLiveEdit } from './edit.ts';
import { PropertyRow, Row, useProperty } from './rows.tsx';
import css from './inspector.module.css';

type ColoredClip = PictureClip | AdjustmentClip;
const GRADIENTS: Record<string, string> = {
  temperature: 'linear-gradient(to right, #3d7bff, #8a8d94, #ffa63d)', tint: 'linear-gradient(to right, #3fc75a, #8a8d94, #d94fd0)',
  saturation: 'linear-gradient(to right, #808080, #c06060, #ff2f2f)', vibrance: 'linear-gradient(to right, #808080, #6f9fb8, #22a7ff)',
};
const GROUPS: [string, string[]][] = [
  ['色彩', ['temperature', 'tint', 'saturation', 'vibrance']],
  ['明度', ['brightness', 'contrast', 'exposure', 'highlights', 'shadows', 'whites', 'blacks']],
  ['效果', ['sharpen', 'clarity', 'grain', 'fade', 'vignette']],
];
const setColor = (clips: readonly Clip[], patch: Partial<Pick<ColorAdjust, 'hsl' | 'curves' | 'wheels' | 'lut'>>): CommandCall[] => [call('set_color', { clipIds: clips.map((c) => c.id), ...patch })];
const wheelsDirty = (c: ColorAdjust | null) => WHEELS.some((w) => c?.wheels?.[w].strength || c?.wheels?.[w].luma);
const hslDirty = (c: ColorAdjust | null, channel?: HslChannel) => (channel ? [channel] : HSL_CHANNELS).some((k) => { const s = c?.hsl?.[k]; return Boolean(s && (s.hue || s.saturation || s.lightness)); });
const curvesDirty = (c: ColorAdjust | null) => Boolean(c?.curves && Object.values(c.curves).some((p) => !isLinearCurve(p)));

export function AdjustTab({ clips }: { clips: readonly Clip[] }) {
  const page = useSession((s) => s.adjustPage), colored = clips as readonly ColoredClip[], first = colored[0]!, { color } = first, ids = clips.map((c) => c.id);
  const dot = (on: boolean) => (on ? ' •' : '');
  const reset = () => dispatch('reset_properties', { clipIds: ids, groups: ['color'] }, { label: '重置调节' });
  const save = async () => {
    if (!color) { toast.info('先调整一些参数，再保存为预设'); return; }
    const name = await promptDialog('保存为我的预设', `预设 ${prefsStore.getState().colorPresets.length + 1}`);
    if (!name) return;
    const { lut: _lut, ...rest } = color;
    prefsStore.setState((s) => ({ colorPresets: [{ id: crypto.randomUUID(), name, color: rest }, ...s.colorPresets] }));
    toast.success('已保存，可在左侧「调节」面板使用');
  };
  const applyAll = () => {
    const targets = currentSequence().tracks.filter((t) => t.main && !t.locked).flatMap((t) => t.clips).filter((c) => isPictureClip(c) && c.id !== first.id).map((c) => c.id);
    if (!targets.length) { toast.info('主轨上没有其他片段'); return; }
    const r = dispatch('copy_attributes', { fromClipId: first.id, toClipIds: targets, groups: ['color'] }, { label: '调节应用到全部' });
    if (r.ok) toast.success(`已应用到 ${targets.length} 个片段`);
  };
  return (
    <>
      <div className={css.pages}><Segmented label="调节方式" value={page} options={[{ value: 'basic', label: '基础' }, { value: 'hsl', label: `HSL${dot(hslDirty(color))}` }, { value: 'curves', label: `曲线${dot(curvesDirty(color))}` }, { value: 'wheels', label: `色轮${dot(wheelsDirty(color))}` }]} onChange={(adjustPage) => sessionStore.setState({ adjustPage })} /></div>
      {page === 'basic' && <><LutSection clips={colored} />{GROUPS.map(([title, keys]) => <Section key={title} title={title} actions={<ResetGroup clips={clips} keys={keys} />}>{keys.map((k) => <PropertyRow key={k} clips={clips} path={`color.${k}`} gradient={GRADIENTS[k]} />)}</Section>)}</>}
      {page === 'hsl' && <HslPage clips={colored} />}
      {page === 'curves' && <CurvesPage clips={colored} />}
      {page === 'wheels' && <WheelsPage clips={colored} />}
      <div className={css.footer}>
        <Button size="s" icon={RotateCcw} disabled={!color} onClick={reset}>重置</Button>
        <Button size="s" icon={BookmarkPlus} onClick={() => void save()}>保存预设</Button>
        {first.type !== 'adjustment' && <Button size="s" icon={CopyCheck} disabled={!color} onClick={applyAll}>应用全部</Button>}
      </div>
    </>
  );
}
const ResetGroup = ({ clips, keys }: { clips: readonly Clip[]; keys: string[] }) => <button type="button" className={css.textAction} onClick={() => resetProperties(clips, keys.map((k) => `color.${k}`))}>重置</button>;

function LutSection({ clips }: { clips: readonly ColoredClip[] }) {
  const assets = useEditor((s) => s.draft.assets), luts = Object.values(assets).filter((a) => a.type === 'lut'), lut = clips[0]!.color?.lut ?? null, ids = clips.map((c) => c.id), withLut = clips.filter((c) => c.color?.lut);
  const choose = async (v: string) => {
    if (v === 'none') { dispatch('set_color', { clipIds: ids, lut: null }, { label: '移除 LUT' }); return; }
    const id = v === 'import' ? (await importFiles(await pickFiles({ accept: '.cube', multiple: false })))[0] : v;
    if (id) dispatch('set_color', { clipIds: ids, lut: { assetId: id, intensity: lut?.intensity ?? 1 } }, { label: '套用 LUT' });
  };
  return (
    <Section title="LUT" defaultOpen={Boolean(lut) || luts.length > 0}>
      <Row label="名称"><Select label="LUT" value={lut?.assetId ?? 'none'} options={[{ value: 'none', label: '无' }, ...luts.map((a) => ({ value: a.id, label: a.name })), { value: 'import', label: '导入 .cube 文件…' }]} onChange={(v) => void choose(v)} /></Row>
      {lut && <PropertyRow clips={withLut} path="color.lut.intensity" label="强度" />}
    </Section>
  );
}

// ---------- HSL ----------

const HUES: Record<HslChannel, number> = { red: 0, orange: 30, yellow: 58, green: 120, cyan: 180, blue: 225, purple: 270, magenta: 315 };
function HslPage({ clips }: { clips: readonly ColoredClip[] }) {
  const [channel, setChannel] = useState<HslChannel>('red'), color = clips[0]!.color, h = HUES[channel];
  const gradient = {
    hue: `linear-gradient(to right, hsl(${h - 45} 85% 55%), hsl(${h} 85% 55%), hsl(${h + 45} 85% 55%))`,
    saturation: `linear-gradient(to right, hsl(${h} 0% 55%), hsl(${h} 90% 55%))`, lightness: `linear-gradient(to right, hsl(${h} 80% 15%), hsl(${h} 85% 55%), hsl(${h} 90% 88%))`,
  };
  return (
    <Section title={`HSL · ${HSL_LABELS[channel]}色`} actions={<button type="button" className={css.textAction} onClick={() => dispatchAll(setColor(clips, { hsl: null }), { label: '重置 HSL' })}>全部重置</button>}>
      <div className={css.hsl} role="radiogroup" aria-label="颜色">{HSL_CHANNELS.map((c) => <button key={c} type="button" role="radio" aria-checked={c === channel} aria-label={HSL_LABELS[c]} data-active={c === channel || undefined} data-dirty={hslDirty(color, c) || undefined} style={{ background: `hsl(${HUES[c]} 82% 56%)` }} onClick={() => setChannel(c)} />)}</div>
      {(['hue', 'saturation', 'lightness'] as const).map((k) => <PropertyRow key={`${channel}${k}`} clips={clips} path={`color.hsl.${channel}.${k}`} label={{ hue: '色相', saturation: '饱和度', lightness: '亮度' }[k]} gradient={gradient[k]} />)}
    </Section>
  );
}

// ---------- 曲线 ----------

const CHANNELS: { id: keyof Curves; label: string; color: string }[] = [{ id: 'luma', label: '亮度', color: '#e8eaee' }, { id: 'red', label: '红', color: '#ff5d5d' }, { id: 'green', label: '绿', color: '#4cd98a' }, { id: 'blue', label: '蓝', color: '#5b9bff' }];
function CurvesPage({ clips }: { clips: readonly ColoredClip[] }) {
  const [channel, setChannel] = useState<keyof Curves>('luma'), [selected, setSelected] = useState(-1), svg = useRef<SVGSVGElement>(null), drag = useRef<{ base: CurvePoint[]; index: number; last: CurvePoint[] } | null>(null);
  const curves = clips[0]!.color?.curves ?? null, all = useMemo(() => curves ?? CurvesSchema.parse({}), [curves]), points = all[channel], tone = CHANNELS.find((c) => c.id === channel)!.color;
  const live = useLiveEdit<CurvePoint[]>((p) => setColor(clips, { curves: { ...all, [channel]: p } }), '调整曲线');
  const S = 292, at = (e: { clientX: number; clientY: number }): CurvePoint => { const b = svg.current!.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y: Math.min(1, Math.max(0, 1 - (e.clientY - b.top) / b.height)) }; };
  const path = (p: readonly CurvePoint[]) => Array.from({ length: 74 }, (_, i) => { const x = i / 73; return `${i ? 'L' : 'M'}${(x * S).toFixed(1)} ${((1 - sampleCurve(p, x)) * S).toFixed(1)}`; }).join('');
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    svg.current!.setPointerCapture(e.pointerId);
    const p = at(e);
    // 按在已有点附近是拖动它，按在别处则新建一点并接着拖
    const near = points.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) * S < 12);
    const r = near >= 0 ? { points: [...points], index: near } : insertPoint(points, { x: p.x, y: sampleCurve(points, p.x) });
    setSelected(r.index);
    drag.current = { base: r.points, index: r.index, last: near >= 0 ? points as CurvePoint[] : r.points };
    if (near < 0) live.onPreview(r.points);
  };
  const remove = (i: number) => { if (points.length > 2 && i > 0 && i < points.length - 1) { live.onCommit(points.filter((_, k) => k !== i)); setSelected(-1); } };
  return (
    <Section title="曲线" actions={<button type="button" className={css.textAction} onClick={() => dispatchAll(setColor(clips, { curves: null }), { label: '重置曲线' })}>全部重置</button>}>
      <Segmented label="曲线通道" value={channel} options={CHANNELS.map((c) => ({ value: c.id, label: `${c.label}${isLinearCurve(all[c.id]) ? '' : ' •'}` }))} onChange={(v) => { setChannel(v); setSelected(-1); }} />
      <div className={css.curve}>
        <svg ref={svg} viewBox={`0 0 ${S} ${S}`} data-testid="tone-curve" tabIndex={0} style={{ cursor: 'crosshair' }} onPointerDown={down}
          onPointerMove={(e) => { const d = drag.current; if (!d) return; d.last = movePoint(d.base, d.index, at(e)); live.onPreview(d.last); }}
          onPointerUp={() => { const d = drag.current; drag.current = null; if (d && d.last !== points) live.onCommit(d.last); }}
          onDoubleClick={(e) => { const p = at(e), i = points.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) * S < 12); if (i >= 0) remove(i); }}
          onKeyDown={(e) => { if ((e.key === 'Delete' || e.key === 'Backspace') && selected > 0) { e.preventDefault(); e.stopPropagation(); remove(selected); } }}>
          {[0.25, 0.5, 0.75].map((v) => <g key={v} stroke="var(--line-strong)" strokeWidth="1"><line x1={v * S} x2={v * S} y1={0} y2={S} /><line y1={v * S} y2={v * S} x1={0} x2={S} /></g>)}
          <line x1={0} y1={S} x2={S} y2={0} stroke="var(--text-4)" strokeDasharray="4 4" />
          {CHANNELS.filter((c) => c.id !== channel && !isLinearCurve(all[c.id])).map((c) => <path key={c.id} d={path(all[c.id])} fill="none" stroke={c.color} strokeWidth="1.2" opacity="0.4" />)}
          <path d={path(points)} fill="none" stroke={tone} strokeWidth="1.8" />
          {points.map((p, i) => <circle key={i} cx={p.x * S} cy={(1 - p.y) * S} r={i === selected ? 5.5 : 4.5} fill={i === selected ? tone : '#111215'} stroke={tone} strokeWidth="1.8" />)}
        </svg>
      </div>
      <div className={css.curveBar}><p className={css.tip} style={{ flex: 1, margin: 0 }}>点击曲线加点，双击控制点删除</p><IconButton size="s" icon={RotateCcw} label="重置当前通道" disabled={isLinearCurve(points)} onClick={() => { live.onCommit([{ x: 0, y: 0 }, { x: 1, y: 1 }]); setSelected(-1); }} /></div>
    </Section>
  );
}

// ---------- 色轮 ----------

function WheelsPage({ clips }: { clips: readonly ColoredClip[] }) {
  return (
    <Section title="色轮" actions={<button type="button" className={css.textAction} onClick={() => dispatchAll(setColor(clips, { wheels: WheelsSchema.parse({}) }), { label: '重置色轮' })}>全部重置</button>}>
      <div className={css.wheels}>{WHEELS.map((w) => <Wheel key={w} clips={clips} name={w} />)}</div>
    </Section>
  );
}
/** 圆盘：角度为色相（0° 向右，逆时针），离中心越远偏移越强 */
function Wheel({ clips, name }: { clips: readonly ColoredClip[]; name: (typeof WHEELS)[number] }) {
  const path = (k: string) => `color.wheels.${name}.${k}`, hue = useProperty(clips, path('hue')).value as number, strength = useProperty(clips, path('strength')).value as number, luma = useProperty(clips, path('luma')).value as number;
  const label = WHEEL_LABELS[name], disc = useLiveEdit<{ hue: number; strength: number }>((v) => propertyCalls(clips, { [path('hue')]: v.hue, [path('strength')]: v.strength }), `色轮·${label}`), light = useLiveEdit<number>((v) => propertyCalls(clips, { [path('luma')]: v }), `色轮·${label}明暗`);
  const at = (e: React.PointerEvent) => {
    const b = e.currentTarget.getBoundingClientRect(), x = (e.clientX - b.left) / b.width - 0.5, y = 0.5 - (e.clientY - b.top) / b.height, r = Math.min(1, Math.hypot(x, y) * 2);
    return { hue: Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360), strength: r < 0.05 ? 0 : Math.round(r * 100) };
  };
  const a = (hue * Math.PI) / 180, r = strength / 200, dirty = strength !== 0 || luma !== 0;
  return (
    <div className={css.wheel}>
      <div className={css.wheelHead}>{label}<IconButton size="s" icon={RotateCcw} iconSize={12} data-show={dirty || undefined} label={`重置${label}`} onClick={() => resetProperties(clips, [path('hue'), path('strength'), path('luma')])} /></div>
      <div className={css.wheelDisc} role="slider" aria-label={`${label}色轮`} aria-valuenow={strength} tabIndex={0} data-wheel={name}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); disc.onPreview(at(e)); }} onPointerMove={(e) => { if (e.buttons & 1) disc.onPreview(at(e)); }} onPointerUp={(e) => disc.onCommit(at(e))} onDoubleClick={() => disc.onCommit({ hue: 0, strength: 0 })}>
        <span className={css.wheelPuck} style={{ left: `${(0.5 + Math.cos(a) * r) * 100}%`, top: `${(0.5 - Math.sin(a) * r) * 100}%`, background: hsvaToHex({ h: hue, s: strength / 100, v: 0.9, a: 1 }) }} />
      </div>
      <div className={css.wheelLuma}><Slider label={`${label}明暗`} value={luma} min={-100} max={100} step={1} gradient="linear-gradient(to right, #111, #777, #eee)" {...light} /><span className={css.note} style={{ width: 24, textAlign: 'right' }}>{luma}</span></div>
    </div>
  );
}
