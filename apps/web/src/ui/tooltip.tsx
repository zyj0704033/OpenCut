import { cloneElement, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { placeNear, type Anchor } from './position.ts';

type Hoverable = { onPointerEnter?: (e: React.PointerEvent) => void; onPointerLeave?: (e: React.PointerEvent) => void; onPointerDown?: (e: React.PointerEvent) => void };

/** 悬停提示。包裹单个可接收指针事件的元素 */
export function Tooltip({ text, keys, children }: { text: string; keys?: string | undefined; children: ReactElement }) {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => { if (anchor && box.current) setAt(placeNear(anchor, box.current.getBoundingClientRect(), 'bottom')); }, [anchor]);
  const hide = () => { clearTimeout(timer.current); setAnchor(null); setAt(null); };
  const props = children.props as Hoverable;
  return (
    <>
      {cloneElement(children as ReactElement<Hoverable>, {
        onPointerEnter: (e) => { props.onPointerEnter?.(e); const el = e.currentTarget; if (text && e.pointerType === 'mouse') timer.current = setTimeout(() => { if (el.isConnected) setAnchor(el.getBoundingClientRect()); }, 450); },
        onPointerLeave: (e) => { props.onPointerLeave?.(e); hide(); },
        onPointerDown: (e) => { props.onPointerDown?.(e); hide(); },
      })}
      {anchor && createPortal(<div ref={box} role="tooltip" className="ui-tooltip" style={at ?? { left: 0, top: 0, visibility: 'hidden' }}>{text}{keys && <kbd>{keys}</kbd>}</div>, document.body)}
    </>
  );
}
