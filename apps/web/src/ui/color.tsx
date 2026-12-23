import { Pipette } from 'lucide-react';
import { useRef, useState } from 'react';
import { IconButton, Input } from './basic.tsx';
import { Slider } from './number.tsx';
import { PopoverButton } from './popover.tsx';

export interface Hsva { h: number; s: number; v: number; a: number }
export function hexToRgba(hex: string): [number, number, number, number] {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return [n(1), n(3), n(5), hex.length === 9 ? n(7) / 255 : 1];
}
export function hexToHsva(hex: string): Hsva {
  const [r8, g8, b8, a] = hexToRgba(hex);
  const r = r8 / 255, g = g8 / 255, b = b8 / 255, max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: max ? d / max : 0, v: max, a };
}
export function hsvaToHex({ h, s, v, a }: Hsva): string {
  const f = (n: number) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  const x = (n: number) => Math.round(n * 255).toString(16).padStart(2, '0');
  return `#${x(f(5))}${x(f(3))}${x(f(1))}${a < 1 ? x(a) : ''}`;
}
const PRESETS = ['#ffffff', '#c8c8c8', '#7a7a7a', '#000000', '#ff3b30', '#ff7a45', '#ffb400', '#ffe14d', '#b8e986', '#34c759', '#00c7a8', '#2ec8ff', '#3478f6', '#5e5ce6', '#a259ff', '#ff5ca8', '#ffb3c7', '#8b5a2b'];

export function ColorPanel({ value, onPreview, onCommit, alpha = false }: { value: string; onPreview?(hex: string): void; onCommit(hex: string): void; alpha?: boolean }) {
  const [draft, setDraft] = useState<Hsva | null>(null);
  const [text, setText] = useState<string | null>(null);
  // 灰色没有色相，记住上次色相避免滑块跳动
  const hue = useRef(0);
  const parsed = hexToHsva(value);
  if (parsed.s > 0 && parsed.v > 0) hue.current = parsed.h;
  const c = draft ?? { ...parsed, h: hue.current };
  const area = useRef<HTMLDivElement>(null);
  const change = (next: Hsva, done: boolean) => { hue.current = next.h; if (done) { setDraft(null); onCommit(hsvaToHex(next)); } else { setDraft(next); onPreview?.(hsvaToHex(next)); } };
  const pick = (e: React.PointerEvent) => { const b = area.current!.getBoundingClientRect(); return { ...c, s: Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), v: 1 - Math.min(1, Math.max(0, (e.clientY - b.top) / b.height)) }; };
  const submit = () => { if (text === null) return; const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text.trim()); setText(null); if (m) { const h = m[1]!; onCommit(`#${h.length === 3 ? [...h].map((x) => x + x).join('') : alpha ? h : h.slice(0, 6)}`.toLowerCase()); } };
  const EyeDropperApi = (window as unknown as { EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> } }).EyeDropper;
  return (
    <div className="ui-color">
      <div ref={area} className="ui-color-sv" style={{ background: `linear-gradient(transparent, #000), linear-gradient(to right, #fff, hsl(${c.h} 100% 50%))` }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); change(pick(e), false); }} onPointerMove={(e) => { if (e.buttons) change(pick(e), false); }} onPointerUp={(e) => change(pick(e), true)}>
        <span className="ui-color-dot" style={{ left: `${c.s * 100}%`, top: `${(1 - c.v) * 100}%`, background: hsvaToHex({ ...c, a: 1 }) }} />
      </div>
      <Slider label="色相" value={c.h} min={0} max={360} step={1} gradient="linear-gradient(to right,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)" onPreview={(h) => change({ ...c, h: h % 360 }, false)} onCommit={(h) => change({ ...c, h: h % 360 }, true)} />
      {alpha && <Slider label="不透明度" value={c.a} min={0} max={1} step={0.01} gradient={`linear-gradient(to right, transparent, ${hsvaToHex({ ...c, a: 1 })})`} onPreview={(a) => change({ ...c, a }, false)} onCommit={(a) => change({ ...c, a }, true)} />}
      <div style={{ display: 'flex', gap: 6 }}>
        <Input aria-label="色值" value={text ?? hsvaToHex(c)} onChange={(e) => setText(e.target.value)} onBlur={submit} onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} />
        {EyeDropperApi && <IconButton icon={Pipette} label="从屏幕取色" onClick={() => { new EyeDropperApi().open().then((r) => onCommit(r.sRGBHex), () => undefined); }} />}
      </div>
      <div className="ui-color-presets">{PRESETS.map((p) => <button key={p} type="button" aria-label={p} style={{ background: p }} onClick={() => onCommit(p)} />)}</div>
    </div>
  );
}
/** 色块按钮，点开取色面板 */
export function ColorField({ value, label, ...rest }: Parameters<typeof ColorPanel>[0] & { label: string }) {
  return (
    <PopoverButton label={label} placement="left-start" button={({ ref, toggle }) => <button ref={ref} type="button" className="ui-swatch" aria-label={label} onClick={toggle}><span style={{ background: value }} /></button>}>
      {() => <ColorPanel value={value} {...rest} />}
    </PopoverButton>
  );
}
