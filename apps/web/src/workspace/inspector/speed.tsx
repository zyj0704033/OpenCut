import { averageRate, call, catalog, type Clip, type TimedClip } from '@opencut/core';
import { Minus, Plus, RotateCcw, Snowflake } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { dispatch, playbackStore, useEditor } from '@/store';
import { Empty, IconButton, NumberField, Section, Segmented, Switch } from '@/ui';
import { curvePoints, insertRatePoint, moveRatePoint, playheadX, rateAtX, rateToY, speedScale, yToRate, type RatePoint } from '../lib/speed.ts';
import { useLiveEdit } from './edit.ts';
import { Row, ValueRow } from './rows.tsx';
import { TileGrid } from './resource-grid.tsx';
import css from './inspector.module.css';

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
/** 曲线路径，坐标归一化到 w×h */
function curvePath(points: readonly RatePoint[], w: number, h: number): string {
  return Array.from({ length: 97 }, (_, i) => { const x = i / 96; return `${i ? 'L' : 'M'}${(x * w).toFixed(1)} ${((1 - rateToY(rateAtX(points, x))) * h).toFixed(1)}`; }).join('');
}

export function SpeedTab({ clips }: { clips: readonly Clip[] }) {
  const timed = clips as readonly TimedClip[], first = timed[0]!, ids = clips.map((c) => c.id), mode = first.speed.mode;
  const [page, setPage] = useState<'constant' | 'curve'>(mode);
  useEffect(() => setPage(mode), [first.id, mode]);
  const rates = timed.map(averageRate), mixed = rates.some((r) => Math.abs(r - rates[0]!) > 0.005);
  const duration = useLiveEdit<number>((v) => [call('set_speed', { clipIds: ids, durationMs: Math.max(1, Math.round(v)) })], '调整时长');
  if (timed.some((c) => c.type === 'video' && c.freezeMs !== null)) return <Empty icon={Snowflake}>定格画面不能变速<br />直接拖动片段边缘即可改变时长</Empty>;
  const original = first.source.durationMs;
  return (
    <>
      <div className={css.pages}><Segmented label="变速方式" value={page} options={[{ value: 'constant', label: '常规变速' }, { value: 'curve', label: '曲线变速' }]} onChange={(v) => setPage(v)} /></div>
      {page === 'constant' && (
        <Section title="常规变速">
          <ValueRow label="倍数" value={Math.round(rates[0]! * 100) / 100} mixed={mixed} min={0.1} max={100} step={0.1} origin={1} scale={speedScale} calls={(rate) => [call('set_speed', { clipIds: ids, rate: Math.min(100, Math.max(0.1, rate)) })]} historyLabel="变速" />
          <Row label="时长"><span className={css.spacer} /><span className={css.note}>原长 {seconds(original)}，变为</span><NumberField label="变速后时长" value={first.durationMs} mixed={timed.some((c) => c.durationMs !== first.durationMs)} min={34} max={original * 10} step={100} display="ms" {...duration} /></Row>
        </Section>
      )}
      {page === 'curve' && <CurvePage clip={first} clips={timed} />}
      <Section title="选项">
        <Row label="保持音调" title="关闭后声音会随速度变尖或变低沉"><span className={css.spacer} /><Switch label="保持音调" checked={first.audio.preservePitch} onChange={(preservePitch) => dispatch('set_speed', { clipIds: ids, preservePitch }, { label: '变速音调' })} /></Row>
        <Row label="倒放"><span className={css.spacer} /><Switch label="倒放" checked={first.reversed} onChange={(reversed) => dispatch('set_reversed', { clipIds: ids, reversed }, { label: reversed ? '倒放' : '取消倒放' })} /></Row>
      </Section>
    </>
  );
}

function CurvePage({ clip, clips }: { clip: TimedClip; clips: readonly TimedClip[] }) {
  const ids = clips.map((c) => c.id), curve = clip.speed.mode === 'curve', presetId = clip.speed.mode === 'curve' ? clip.speed.presetId ?? 'custom' : null, presets = catalog.list('speedCurve');
  const thumb = (points: readonly RatePoint[]) => () => <svg viewBox="0 0 60 60"><path d={curvePath(points, 44, 44)} transform="translate(8 8)" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" /></svg>;
  const flat: RatePoint[] = [{ x: 0, rate: 1 }, { x: 0.33, rate: 1 }, { x: 0.66, rate: 1 }, { x: 1, rate: 1 }];
  return (
    <>
      <Section title="曲线变速">
        <TileGrid activeId={presetId} onNone={() => curve && dispatch('set_speed', { clipIds: ids, rate: 1 }, { label: '取消曲线变速' })}
          tiles={[{ id: 'custom', name: '自定义', thumb: thumb([{ x: 0, rate: 0.6 }, { x: 0.3, rate: 3 }, { x: 0.7, rate: 0.5 }, { x: 1, rate: 1.6 }]) }, ...presets.map((r) => ({ id: r.id, name: r.name, hint: r.description, thumb: thumb(r.points) }))]}
          onPick={(id) => dispatch('set_speed', id === 'custom' ? { clipIds: ids, points: curve ? curvePoints(clip) : flat } : { clipIds: ids, presetId: id }, { label: id === 'custom' ? '自定义曲线' : `曲线变速：${catalog.get(id)!.name}` })} />
      </Section>
      {curve && <CurveEditor key={clip.id} clip={clip} clips={clips} presetId={presetId!} />}
    </>
  );
}

const W = 292, H = 150, PAD = { x: 24, y: 12 };
/** 变速曲线：横轴为素材位置，纵轴为速度（0.1x–10x 对数刻度）。拖动控制点，双击空白处加点、双击点删除 */
function CurveEditor({ clip, clips, presetId }: { clip: TimedClip; clips: readonly TimedClip[]; presetId: string }) {
  const svg = useRef<SVGSVGElement>(null), line = useRef<SVGGElement>(null), [selected, setSelected] = useState(1), drag = useRef<{ base: RatePoint[]; index: number; last: RatePoint[] } | null>(null);
  const points = useMemo(() => curvePoints(clip), [clip]), ids = clips.map((c) => c.id), preset = catalog.getOf('speedCurve', presetId);
  const live = useLiveEdit<RatePoint[]>((p) => [call('set_speed', { clipIds: ids, points: p })], '调整变速曲线');
  const w = W - PAD.x - 6, h = H - PAD.y * 2, px = (x: number) => PAD.x + x * w, py = (rate: number) => PAD.y + (1 - rateToY(rate)) * h;
  const at = (e: { clientX: number; clientY: number }): RatePoint => { const b = svg.current!.getBoundingClientRect(), k = W / b.width; return { x: Math.min(1, Math.max(0, ((e.clientX - b.left) * k - PAD.x) / w)), rate: yToRate(1 - ((e.clientY - b.top) * k - PAD.y) / h) }; };
  const original = clip.source.durationMs, previewing = useEditor((s) => s.previewing);
  // 播放头随播放移动，直接改属性
  useEffect(() => {
    const show = () => { const x = playheadX(clip, playbackStore.getState().timeMs), g = line.current; if (!g) return; g.style.display = x === null ? 'none' : ''; if (x !== null) g.setAttribute('transform', `translate(${px(x)} 0)`); };
    show();
    return playbackStore.subscribe(show);
  }, [clip]);
  const index = Math.min(selected, points.length - 1), current = points[index]!;
  const head = playheadX(clip, playbackStore.getState().timeMs);
  const add = (p: RatePoint) => { const r = insertRatePoint(points, p); if (r) { setSelected(r.index); live.onCommit(r.points); } };
  const remove = (i: number) => { if (i > 0 && i < points.length - 1) { live.onCommit(points.filter((_, k) => k !== i)); setSelected(Math.max(0, i - 1)); } };
  return (
    <Section title={preset?.name ?? '自定义曲线'} actions={<span className={css.note} data-testid="curve-duration">{seconds(original)} → {seconds(clip.durationMs)}</span>}>
      <div className={css.curve}>
        <svg ref={svg} viewBox={`0 0 ${W} ${H}`} data-testid="speed-curve" onDoubleClick={(e) => { const p = at(e), i = points.findIndex((q) => Math.hypot(px(q.x) - px(p.x), py(q.rate) - py(p.rate)) < 12); if (i >= 0) remove(i); else add(p); }}
          onPointerMove={(e) => { const d = drag.current; if (!d) return; d.last = moveRatePoint(d.base, d.index, at(e)); live.onPreview(d.last); }}
          onPointerUp={() => { const d = drag.current; drag.current = null; if (d && d.last !== d.base) live.onCommit(d.last); }}>
          {[10, 1, 0.1].map((r) => <g key={r}><line x1={PAD.x} x2={W - 6} y1={py(r)} y2={py(r)} stroke="var(--line-strong)" strokeDasharray={r === 1 ? undefined : '3 3'} /><text x={PAD.x - 5} y={py(r) + 3.5} textAnchor="end">{r}x</text></g>)}
          <path d={curvePath(points, w, h)} transform={`translate(${PAD.x} ${PAD.y})`} fill="none" stroke="var(--accent)" strokeWidth="1.8" />
          <g ref={line} pointerEvents="none"><line y1={PAD.y - 6} y2={H - PAD.y + 6} stroke="#fff" strokeWidth="1.2" /></g>
          {points.map((p, i) => (
            <g key={i} transform={`translate(${px(p.x)} ${py(p.rate)})`} style={{ cursor: 'grab' }} data-point={i}
              onPointerDown={(e) => { e.stopPropagation(); svg.current!.setPointerCapture(e.pointerId); setSelected(i); const base = [...points]; drag.current = { base, index: i, last: base }; }}>
              <circle r="11" fill="transparent" /><circle r="5" fill={i === index ? 'var(--accent)' : '#111215'} stroke="var(--accent)" strokeWidth="1.8" />
            </g>
          ))}
        </svg>
      </div>
      <div className={css.curveBar}>
        <span>速度</span><NumberField label="控制点速度" value={current.rate} min={0.1} max={10} step={0.1} onCommit={(rate) => live.onCommit(moveRatePoint(points, index, { ...current, rate }))} />
        <span className={css.spacer} />
        <IconButton size="s" icon={Plus} label="在播放头处添加控制点" disabled={head === null || previewing} onClick={() => { const x = playheadX(clip, playbackStore.getState().timeMs); if (x !== null) add({ x, rate: rateAtX(points, x) }); }} />
        <IconButton size="s" icon={Minus} label="删除控制点" disabled={index === 0 || index === points.length - 1} onClick={() => remove(index)} />
        <IconButton size="s" icon={RotateCcw} label="重置曲线" onClick={() => dispatch('set_speed', preset ? { clipIds: ids, presetId: preset.id } : { clipIds: ids, points: [{ x: 0, rate: 1 }, { x: 0.33, rate: 1 }, { x: 0.66, rate: 1 }, { x: 1, rate: 1 }] }, { label: '重置曲线' })} />
      </div>
      {clips.length > 1 && <p className={css.tip}>修改会同时用于选中的 {clips.length} 个片段。</p>}
    </Section>
  );
}
