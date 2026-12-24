import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { placeNear, type Anchor, type Placement } from './position.ts';

/** 受控浮层：点击外部或按 Esc 关闭。嵌套浮层（如取色器中的菜单）互不误关 */
export function Popover({ anchor, onClose, placement = 'bottom-start', className = '', children, label, trigger }: { anchor: Anchor | null; onClose(): void; /** 触发按钮：按下它不算点击外部，由它自己的点击来开关 */ trigger?: RefObject<HTMLElement | null>; placement?: Placement; className?: string; children: ReactNode; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    if (!anchor || !ref.current) { setAt(null); return undefined; }
    const el = ref.current;
    const place = () => setAt(placeNear(anchor, { width: el.offsetWidth, height: el.offsetHeight }, placement));
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [anchor, placement]);
  useEffect(() => {
    if (!anchor) return undefined;
    const isTop = () => { const all = document.querySelectorAll('.ui-popover'); return all[all.length - 1] === ref.current; };
    const inside = (target: EventTarget | null) => {
      // 本浮层以及从它打开的后续浮层都算内部
      const all = [...document.querySelectorAll('.ui-popover')];
      const own = all.indexOf(ref.current!);
      return all.slice(own).some((el) => el.contains(target as Node));
    };
    const down = (e: PointerEvent) => { if (!inside(e.target) && !trigger?.current?.contains(e.target as Node)) close.current(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && isTop()) { e.preventDefault(); e.stopPropagation(); close.current(); } };
    const blur = () => close.current();
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', blur);
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true); window.removeEventListener('blur', blur); };
  }, [anchor]);
  if (!anchor) return null;
  // 对话框处于浏览器顶层，浮层需放进当前对话框才能显示在其上
  const host = [...document.querySelectorAll('dialog[open]')].pop() ?? document.body;
  return createPortal(<div ref={ref} role="group" aria-label={label} className={`ui-popover ${className}`} style={at ?? { left: 0, top: 0, visibility: 'hidden' }} onContextMenu={(e) => e.preventDefault()} onPointerDown={(e) => e.stopPropagation()}>{children}</div>, host);
}

/** 点按触发的浮层 */
export function PopoverButton({ button, children, placement, className, label }: { button: (p: { ref: RefObject<HTMLButtonElement | null>; open: boolean; toggle(): void }) => ReactElement; children: (close: () => void) => ReactNode; placement?: Placement; className?: string; label?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const close = () => setAnchor(null);
  return (
    <>
      {button({ ref, open: anchor !== null, toggle: () => setAnchor(anchor ? null : ref.current!.getBoundingClientRect()) })}
      <Popover anchor={anchor} onClose={close} trigger={ref} placement={placement} className={className} label={label}>{children(close)}</Popover>
    </>
  );
}
