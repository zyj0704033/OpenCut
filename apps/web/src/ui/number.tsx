import type { PropertyDisplay } from '@opencut/core';
import { useEffect, useRef, useState } from 'react';

/** 数值的显示换算：存储值 ↔ 界面值 */
interface Format { toText(v: number): string; parse(text: string): number | null; /** 界面单位下的步长对应的存储值步长 */ unit: string }
const trim = (n: number, digits: number) => String(Number(n.toFixed(digits)));
const number = (text: string) => { const m = /-?\d*\.?\d+/.exec(text.replace('。', '.').replace('－', '-')); return m ? Number(m[0]) : null; };
export const toDb = (gain: number): number => (gain <= 0.001 ? -60 : 20 * Math.log10(gain));
export const fromDb = (db: number): number => (db <= -60 ? 0 : 10 ** (db / 20));
export function displayFormat(display: PropertyDisplay = 'number', digits = 2): Format {
  switch (display) {
    case 'percent': return { unit: '%', toText: (v) => `${trim(v * 100, 1)}%`, parse: (t) => { const n = number(t); return n === null ? null : n / 100; } };
    case 'degree': return { unit: '°', toText: (v) => `${trim(v, 1)}°`, parse: number };
    case 'ms': return { unit: 's', toText: (v) => `${trim(v / 1000, 2)}s`, parse: (t) => { const n = number(t); return n === null ? null : Math.round(n * 1000); } };
    case 'volume': return { unit: 'dB', toText: (v) => (v <= 0.001 ? '-∞dB' : `${trim(toDb(v), 1)}dB`), parse: (t) => { if (t.includes('∞')) return 0; const n = number(t); return n === null ? null : fromDb(n); } };
    default: return { unit: '', toText: (v) => trim(v, digits), parse: number };
  }
}
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export interface NumberFieldProps {
  value: number; min?: number; max?: number; step?: number; display?: PropertyDisplay; digits?: number;
  /** 连续变化中（方向键按住、前缀拖动） */
  onPreview?(v: number): void;
  onCommit(v: number): void;
  /** 前缀字符，如 X；可在其上左右拖动改值 */
  prefix?: string; label: string; width?: number; disabled?: boolean; /** 多选值不一致时显示占位 */ mixed?: boolean;
}
export function NumberField({ value, min = -Infinity, max = Infinity, step = 1, display, digits, onPreview, onCommit, prefix, label, width, disabled, mixed }: NumberFieldProps) {
  const format = displayFormat(display, digits);
  const [text, setText] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{ x: number; value: number; moved: boolean; last: number } | null>(null);
  const shown = text ?? (mixed ? '—' : format.toText(value));
  const commitText = () => {
    if (text === null) return;
    const parsed = format.parse(text);
    setText(null);
    if (parsed !== null) { const next = clamp(parsed, min, max); if (next !== value || mixed) onCommit(next); }
  };
  const nudge = (direction: number, big: boolean) => { setText(null); onCommit(clamp(Number((value + direction * step * (big ? 10 : 1)).toFixed(6)), min, max)); };
  return (
    <div className="ui-number" style={width ? { width } : undefined}>
      {prefix && (
        <span className="ui-number-prefix"
          onPointerDown={(e) => { if (disabled) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, value, moved: false, last: value }; }}
          onPointerMove={(e) => { const d = drag.current; if (!d) return; const dx = e.clientX - d.x; if (!d.moved && Math.abs(dx) < 3) return; d.moved = true; d.last = clamp(Number((d.value + Math.round(dx / 2) * step).toFixed(6)), min, max); onPreview?.(d.last); }}
          onPointerUp={() => { const d = drag.current; drag.current = null; if (d?.moved) onCommit(d.last); else input.current?.select(); }}>{prefix}</span>
      )}
      <input ref={input} value={shown} aria-label={label} disabled={disabled} inputMode="decimal" spellCheck={false} autoComplete="off"
        onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} onBlur={commitText}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { commitText(); e.currentTarget.blur(); }
          else if (e.key === 'Escape') { setText(null); e.currentTarget.blur(); }
          else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); nudge(e.key === 'ArrowUp' ? 1 : -1, e.shiftKey); }
        }} />
    </div>
  );
}

export interface SliderProps {
  value: number; min: number; max: number; step?: number; label: string; disabled?: boolean;
  onPreview?(v: number): void; onCommit(v: number): void;
  /** 双击滑块恢复的默认值；范围跨 0 时填充从它开始 */
  origin?: number;
  /** 轨道渐变色，用于色温、HSL 等 */
  gradient?: string;
  /** 非线性刻度：滑块位置 0..1 ↔ 数值 */
  scale?: { toPosition(v: number): number; toValue(p: number): number };
}
/** 滑杆：拖动时 onPreview，松手 onCommit，按 Esc 取消由上层 cancelPreview 处理 */
export function Slider({ value, min, max, step = (max - min) / 100, label, disabled, onPreview, onCommit, origin, gradient, scale }: SliderProps) {
  const track = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const current = dragging ?? clamp(value, min, max);
  const position = (v: number) => clamp(scale ? scale.toPosition(v) : (v - min) / (max - min), 0, 1);
  const base = origin ?? (min < 0 && max > 0 ? 0 : min);
  const at = (clientX: number) => {
    const box = track.current!.getBoundingClientRect();
    const p = clamp((clientX - box.left) / box.width, 0, 1);
    const raw = scale ? scale.toValue(p) : min + p * (max - min);
    // 靠近默认值时吸附，方便归零
    if (Math.abs(p - position(base)) * box.width < 4) return base;
    return clamp(Number((Math.round(raw / step) * step).toFixed(6)), min, max);
  };
  const [a, b] = [position(base), position(current)];
  return (
    <div className="ui-slider" role="slider" tabIndex={disabled ? -1 : 0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={current}
      data-dragging={dragging !== null || undefined} data-disabled={disabled || undefined} data-gradient={gradient ? true : undefined}
      onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); const v = at(e.clientX); setDragging(v); onPreview?.(v); }}
      onPointerMove={(e) => { if (dragging === null) return; const v = at(e.clientX); if (v !== dragging) { setDragging(v); onPreview?.(v); } }}
      onPointerUp={() => { if (dragging !== null) { onCommit(dragging); setDragging(null); } }}
      onPointerCancel={() => { if (dragging !== null) { onCommit(dragging); setDragging(null); } }}
      onDoubleClick={() => onCommit(origin ?? base)}
      onKeyDown={(e) => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); e.stopPropagation(); onCommit(clamp(Number((value + d * step * (e.shiftKey ? 10 : 1)).toFixed(6)), min, max)); } }}>
      <div ref={track} className="ui-slider-track" style={gradient ? { background: gradient } : undefined}>
        {base > min && base < max && <span className="ui-slider-zero" style={{ left: `${a * 100}%` }} />}
        <span className="ui-slider-fill" style={{ left: `${Math.min(a, b) * 100}%`, width: `${Math.abs(b - a) * 100}%` }} />
        <span className="ui-slider-thumb" style={{ left: `${b * 100}%` }} />
      </div>
    </div>
  );
}
/** 音量滑杆刻度：-60dB..+20dB 均匀分布 */
export const volumeScale = { toPosition: (v: number) => (toDb(v) + 60) / 80, toValue: (p: number) => fromDb(p * 80 - 60) };

/** 以 rAF 频率节流预览回调 */
export function useFrameThrottle<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  const latest = useRef<{ fn: (...args: A) => void; args: A | null; frame: number }>({ fn, args: null, frame: 0 });
  latest.current.fn = fn;
  useEffect(() => () => cancelAnimationFrame(latest.current.frame), []);
  return (...args) => {
    const s = latest.current;
    s.args = args;
    if (!s.frame) s.frame = requestAnimationFrame(() => { s.frame = 0; if (s.args) s.fn(...s.args); });
  };
}
