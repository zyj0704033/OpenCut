import { useRef, useState, useSyncExternalStore } from 'react';
import { useUi } from '@/store';
import { appStore } from './app-store.ts';
import { embed } from './embed.ts';
import { ErrorBoundary } from './error-boundary.tsx';
import { LIMITS, clamp, layoutFor } from './layout.ts';
import { getPanels, getSidePanels, region } from './registry.ts';
import './shell.css';

/** 分隔条：拖动调整尺寸，双击恢复默认 */
function Splitter({ axis, value, onChange, direction, label }: { axis: 'x' | 'y'; value: number; onChange(v: number | null): void; direction: 1 | -1; label: string }) {
  const start = useRef<{ at: number; value: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const pos = (e: React.PointerEvent) => (axis === 'x' ? e.clientX : e.clientY);
  return (
    <div className="shell-split" role="separator" aria-label={label} title="拖动调整大小，双击恢复默认" aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'} data-axis={axis} data-dragging={dragging || undefined}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); start.current = { at: pos(e), value }; setDragging(true); }}
      onPointerMove={(e) => { if (start.current) onChange(start.current.value + (pos(e) - start.current.at) * direction); }}
      onPointerUp={() => { start.current = null; setDragging(false); }} onPointerCancel={() => { start.current = null; setDragging(false); }}
      onDoubleClick={() => onChange(null)} />
  );
}
const onResize = (listener: () => void) => { window.addEventListener('resize', listener); return () => window.removeEventListener('resize', listener); };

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

/** 精简布局：上面画面、下面时间线。不接受编辑，只能滚动时间线；播放由外层页面控制 */
function EmbedShell() {
  const Player = region('player'), Timeline = region('timeline'), pictureOnly = appStore((s) => s.pictureOnly);
  return (
    <div className="shell" data-embed onWheel={(e) => { if (!e.ctrlKey && !e.metaKey) e.currentTarget.querySelector('[data-testid=timeline]')?.scrollBy(e.deltaX, e.deltaY); }}>
      <div className="shell-body" inert>
        <section className="shell-panel" aria-label="播放器" style={{ flex: '1 1 0' }}><ErrorBoundary name="播放器"><Player /></ErrorBoundary></section>
        {!pictureOnly && <section className="shell-panel" aria-label="时间线" style={{ flex: '0 0 40%', marginTop: 4 }}><ErrorBoundary name="时间线"><Timeline /></ErrorBoundary></section>}
      </div>
    </div>
  );
}

export const EditorShell = embed ? EmbedShell : FullShell;
function FullShell() {
  const ui = useUi();
  const TopBar = region('topBar'), Player = region('player'), Inspector = region('inspector'), Timeline = region('timeline');
  const side = getSidePanels().find((p) => p.id === ui.sidePanel);
  const width = useSyncExternalStore(onResize, () => window.innerWidth) - (side ? side.width + 4 : 0), height = useSyncExternalStore(onResize, () => window.innerHeight);
  const { left, right, timeline } = layoutFor({ width, height }, ui);
  return (
    <div className="shell">
      <ErrorBoundary name="顶栏"><TopBar /></ErrorBoundary>
      <div className="shell-row">
        <div className="shell-body">
          <div className="shell-upper">
            <section className="shell-panel" aria-label="资源面板" style={{ width: left, flex: 'none' }}><LeftPanel /></section>
            <Splitter axis="x" label="资源面板宽度" direction={1} value={left} onChange={(v) => ui.set({ leftWidth: v && clamp(v, LIMITS.left, width - 16 - right - LIMITS.player) })} />
            <section className="shell-panel" aria-label="播放器" style={{ flex: 1 }}><ErrorBoundary name="播放器"><Player /></ErrorBoundary></section>
            <Splitter axis="x" label="属性面板宽度" direction={-1} value={right} onChange={(v) => ui.set({ rightWidth: v && clamp(v, LIMITS.right, width - 16 - left - LIMITS.player) })} />
            <section className="shell-panel" aria-label="属性面板" style={{ width: right, flex: 'none' }}><ErrorBoundary name="属性面板"><Inspector /></ErrorBoundary></section>
          </div>
          <Splitter axis="y" label="时间线高度" direction={-1} value={timeline} onChange={(v) => ui.set({ timelineHeight: v && clamp(v, LIMITS.timeline, height - 52 - LIMITS.upper) })} />
          <section className="shell-panel" aria-label="时间线" style={{ height: timeline, flex: 'none' }}><ErrorBoundary name="时间线"><Timeline /></ErrorBoundary></section>
        </div>
        {side && <section className="shell-panel" aria-label={side.title} style={{ width: side.width, flex: 'none' }}><ErrorBoundary name={side.title}><side.component /></ErrorBoundary></section>}
      </div>
    </div>
  );
}
