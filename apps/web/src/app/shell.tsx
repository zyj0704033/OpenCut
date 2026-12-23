import { useRef, useState } from 'react';
import { useUi } from '@/store';
import { ErrorBoundary } from './error-boundary.tsx';
import { getPanels, getSidePanels, region } from './registry.ts';
import './shell.css';

/** 分隔条：拖动调整尺寸，双击恢复默认 */
function Splitter({ axis, value, onChange, direction, reset }: { axis: 'x' | 'y'; value: number; onChange(v: number): void; direction: 1 | -1; reset: number }) {
  const start = useRef<{ at: number; value: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const pos = (e: React.PointerEvent) => (axis === 'x' ? e.clientX : e.clientY);
  return (
    <div className="shell-split" role="separator" aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'} data-axis={axis} data-dragging={dragging || undefined}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); start.current = { at: pos(e), value }; setDragging(true); }}
      onPointerMove={(e) => { if (start.current) onChange(start.current.value + (pos(e) - start.current.at) * direction); }}
      onPointerUp={() => { start.current = null; setDragging(false); }} onPointerCancel={() => { start.current = null; setDragging(false); }}
      onDoubleClick={() => onChange(reset)} />
  );
}
const clamp = (v: number, min: number, max: number) => Math.min(Math.max(min, max), Math.max(min, v));

function LeftPanel() {
  const active = useUi((s) => s.leftPanel), set = useUi((s) => s.set);
  const panels = getPanels();
  const current = panels.find((p) => p.id === active) ?? panels[0];
  if (!current) return null;
  return (
    <>
      <div className="shell-tabs" role="tablist" aria-label="资源">
        {panels.map(({ id, title, icon: Icon }) => <button key={id} type="button" role="tab" aria-selected={id === current.id} data-panel={id} onClick={() => set({ leftPanel: id })}><Icon size={17} strokeWidth={1.7} />{title}</button>)}
      </div>
      <div className="shell-panel-body"><ErrorBoundary key={current.id} name={current.title}><current.component /></ErrorBoundary></div>
    </>
  );
}

export function EditorShell() {
  const ui = useUi();
  const TopBar = region('topBar'), Player = region('player'), Inspector = region('inspector'), Timeline = region('timeline');
  const side = getSidePanels().find((p) => p.id === ui.sidePanel);
  const available = window.innerWidth - (side?.width ?? 0);
  return (
    <div className="shell">
      <ErrorBoundary name="顶栏"><TopBar /></ErrorBoundary>
      <div className="shell-row">
        <div className="shell-body">
          <div className="shell-upper">
            <section className="shell-panel" aria-label="资源面板" style={{ width: ui.leftWidth, flex: 'none' }}><LeftPanel /></section>
            <Splitter axis="x" direction={1} value={ui.leftWidth} reset={400} onChange={(v) => ui.set({ leftWidth: clamp(v, 280, available - ui.rightWidth - 320) })} />
            <section className="shell-panel" aria-label="播放器" style={{ flex: 1 }}><ErrorBoundary name="播放器"><Player /></ErrorBoundary></section>
            <Splitter axis="x" direction={-1} value={ui.rightWidth} reset={340} onChange={(v) => ui.set({ rightWidth: clamp(v, 280, available - ui.leftWidth - 320) })} />
            <section className="shell-panel" aria-label="属性面板" style={{ width: ui.rightWidth, flex: 'none' }}><ErrorBoundary name="属性面板"><Inspector /></ErrorBoundary></section>
          </div>
          <Splitter axis="y" direction={-1} value={ui.timelineHeight} reset={330} onChange={(v) => ui.set({ timelineHeight: clamp(v, 160, window.innerHeight - 300) })} />
          <section className="shell-panel" aria-label="时间线" style={{ height: ui.timelineHeight, flex: 'none' }}><ErrorBoundary name="时间线"><Timeline /></ErrorBoundary></section>
        </div>
        {side && <section className="shell-panel" aria-label={side.title} style={{ width: side.width, flex: 'none' }}><ErrorBoundary name={side.title}><side.component /></ErrorBoundary></section>}
      </div>
    </div>
  );
}
