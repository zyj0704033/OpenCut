import { clipToSourceTime, formatSeconds, graphicDefault, sourceToClipTime, speechAnchor, type Clip, type Graphic, type GraphicParam, type GraphicTiming, type GraphicValue } from '@opencut/core';
import { ChevronRight, MapPin, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { seekTimeline } from '@/app/seek.ts';
import { editor, editorStore, headTime } from '@/store';
import { Button, ColorField, IconButton, Input, NumberField, Select, Slider, Switch, TextArea, toast } from '@/ui';
import { Row } from '@/workspace/inspector/rows.tsx';
import shared from '@/workspace/inspector/inspector.module.css';
import { changeGraphic } from './edits.ts';
import css from './graphics.module.css';

type VideoClip = Extract<Clip, { type: 'video' }>;
type Cells = Record<string, string | number>;
/** 超过这么多行时先收起，别把后面的参数挤到很远 */
const MAX_ROWS = 100, LONG = 8;

/** 按参数定义生成控件。改动先记下，停手后更新画面 */
export function GraphicParams({ clips, graphic, timings }: { clips: readonly Clip[]; graphic: Graphic; timings: readonly GraphicTiming[] }) {
  return <>{graphic.params.map((p) => <Param key={p.key} param={p} graphic={graphic} clips={clips} timing={timings.find((t) => t.key === p.key)} />)}</>;
}

function Param({ param: p, graphic, clips, timing }: { param: GraphicParam; graphic: Graphic; clips: readonly Clip[]; timing: GraphicTiming | undefined }) {
  const raw = graphic.props[p.key] ?? graphicDefault(p), set = (v: GraphicValue, hold = false) => changeGraphic(clips, { props: { [p.key]: v } }, { label: `修改动效「${p.label}」`, hold });
  switch (p.type) {
    case 'text': return <Row label={p.label} tall><TextValue label={p.label} value={String(raw)} max={2000} area onChange={set} /></Row>;
    case 'number': {
      const value = Number(raw) || 0, step = p.step ?? (p.min !== undefined && p.max !== undefined && p.max - p.min <= 2 ? 0.01 : 1), ranged = p.min !== undefined && p.max !== undefined && p.max > p.min;
      return (
        <Row label={p.label}>
          {ranged ? <Slider label={p.label} value={value} min={p.min!} max={p.max!} step={step} onCommit={set} /> : <span className={shared.spacer} />}
          <NumberField label={`${p.label}数值`} value={value} min={p.min} max={p.max} step={step} digits={3} width={ranged ? undefined : 96} onCommit={set} />
          {p.unit && <span className={shared.note}>{p.unit}</span>}
        </Row>
      );
    }
    case 'boolean': return <Row label={p.label}><span className={shared.spacer} /><Switch label={p.label} checked={raw === true} onChange={set} /></Row>;
    case 'color': return <Row label={p.label}><ColorField label={p.label} value={String(raw)} onCommit={set} /></Row>;
    case 'select': return <Row label={p.label}><Select label={p.label} value={String(raw)} options={p.options ?? []} onChange={set} /></Row>;
    case 'time': return <TimeRow param={p} graphic={graphic} clips={clips} value={Number(raw) || 0} timing={timing} />;
    case 'table': return <Table param={p} rows={Array.isArray(raw) ? raw : []} onChange={set} />;
  }
}

/** 文字输入：选字途中（输入法）不触发更新 */
function TextValue({ label, value, onChange, max, area }: { label: string; value: string; max: number; area?: boolean; onChange(v: string, hold?: boolean): void }) {
  const composing = useRef(false);
  const props = {
    'aria-label': label, value, maxLength: max,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value, composing.current),
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: (e: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => { composing.current = false; onChange(e.currentTarget.value); },
  };
  return area ? <TextArea {...props} className={css.text} rows={Math.min(4, Math.max(1, value.split('\n').length, Math.ceil(value.length / 18)))} /> : <Input {...props} />;
}

/** 时刻：相对动效开头。改动后重新认出那一刻在说什么，剪辑变动时据此对齐 */
function TimeRow({ param: p, graphic, clips, value, timing }: { param: GraphicParam; graphic: Graphic; clips: readonly Clip[]; value: number; timing: GraphicTiming | undefined }) {
  const clip = clips[0] as VideoClip, still = clip.freezeMs !== null;
  const commit = (ms: number) => {
    const { draft } = editor, { sequenceId } = editorStore.getState(), at = Math.min(graphic.durationMs, Math.max(0, Math.round(ms)));
    const anchor = still ? null : speechAnchor(draft, sequenceId, clip.startMs + sourceToClipTime(clip, at));
    const params = graphic.params.map((x) => { if (x.key !== p.key) return x; const { anchor: _, ...rest } = x; return anchor ? { ...rest, anchor } : rest; });
    changeGraphic(clips, { props: { [p.key]: at }, params }, { label: `修改动效「${p.label}」` });
  };
  const fromHead = () => {
    const local = headTime() - clip.startMs;
    if (local < 0 || local > clip.durationMs) { toast.info('先把播放头移到这段动效的范围内'); return; }
    commit(clipToSourceTime(clip, local));
  };
  const here = timing && timing.valueMs === value ? timing : null;
  return (
    <>
      <Row label={p.label} title={`${p.label}：相对动效开头`}>
        <Slider label={p.label} value={value} min={0} max={graphic.durationMs} step={10} onCommit={commit} />
        <NumberField label={`${p.label}数值`} display="ms" value={value} min={0} max={graphic.durationMs} step={100} onCommit={commit} />
        <IconButton size="s" icon={MapPin} label="用播放头位置" disabled={still} onClick={fromHead} />
      </Row>
      {p.anchor?.text && <button type="button" className={css.spoken} data-lost={here?.spokenMs === null || undefined} title="跳到这句话" onClick={() => { if (typeof here?.spokenMs === 'number') void seekTimeline(here.spokenMs); }}>
        <q>{p.anchor.text}</q>{here?.spokenMs === null ? <span>已剪掉</span> : typeof here?.spokenMs === 'number' && <span>{formatSeconds(here.spokenMs)}</span>}
      </button>}
    </>
  );
}

/** 数据表：逐格修改，可增删行 */
function Table({ param: p, rows, onChange }: { param: GraphicParam; rows: readonly Cells[]; onChange(v: GraphicValue, hold?: boolean): void }) {
  const columns = p.columns ?? [], [focus, setFocus] = useState(-1), [open, setOpen] = useState(rows.length <= LONG);
  const blank = (): Cells => Object.fromEntries(columns.map((c) => [c.key, c.type === 'number' ? 0 : c.type === 'color' ? String(rows.at(-1)?.[c.key] ?? '#2fd6c3') : '']));
  const cell = (row: number, key: string, v: string | number, hold = false) => onChange(rows.map((r, i) => (i === row ? { ...r, [key]: v } : r)), hold);
  const grid = { gridTemplateColumns: `${columns.map((c) => (c.type === 'color' ? '40px' : c.type === 'number' ? 'minmax(56px, 1fr)' : 'minmax(72px, 2fr)')).join(' ')} 22px` };
  return (
    <div className={css.table} role="group" aria-label={p.label}>
      {rows.length > LONG
        ? <button type="button" className={css.fold} aria-expanded={open} data-open={open || undefined} onClick={() => setOpen(!open)}><ChevronRight size={13} /><span>{p.label}</span><span className={shared.note}>{rows.length} 行</span></button>
        : <header><span>{p.label}</span><span className={shared.note}>{rows.length} 行</span></header>}
      {(open || rows.length <= LONG) && <><div className={css.sheet}>
        {rows.length > 0 && <div className={css.line} data-head style={grid}>{columns.map((c) => <span key={c.key} title={c.label}>{c.label}</span>)}<i /></div>}
        {rows.map((r, i) => (
          <div key={i} className={css.line} style={grid} data-new={focus === i || undefined}>
            {columns.map((c) => {
              const name = `第 ${i + 1} 行${c.label}`;
              if (c.type === 'number') return <NumberField key={c.key} label={name} value={Number(r[c.key]) || 0} digits={3} onCommit={(v) => cell(i, c.key, v)} />;
              if (c.type === 'color') return <ColorField key={c.key} label={name} value={String(r[c.key] ?? '#ffffff')} onCommit={(v) => cell(i, c.key, v)} />;
              return <TextValue key={c.key} label={name} max={200} value={String(r[c.key] ?? '')} onChange={(v, hold) => cell(i, c.key, v, hold)} />;
            })}
            <IconButton size="s" icon={Trash2} iconSize={12} label={`删除第 ${i + 1} 行`} onClick={() => onChange(rows.filter((_, k) => k !== i))} />
          </div>
        ))}
      </div>
      <Button size="s" icon={Plus} disabled={rows.length >= MAX_ROWS} onClick={() => { setFocus(rows.length); onChange([...rows, blank()]); setOpen(true); }}>添加一行</Button></>}
    </div>
  );
}
