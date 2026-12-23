import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import { useEffect, useRef, useSyncExternalStore } from 'react';

interface ToastItem { id: number; kind: 'info' | 'success' | 'error'; text: string; action?: { label: string; run(): void } }
let items: readonly ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const update = (next: readonly ToastItem[]) => { items = next; listeners.forEach((l) => l()); };
function push(kind: ToastItem['kind'], text: string, options: { action?: ToastItem['action']; durationMs?: number } = {}): void {
  // 同样内容不重复堆叠
  const id = nextId++;
  update([...items.filter((t) => t.text !== text).slice(-3), { id, kind, text, ...(options.action ? { action: options.action } : {}) }]);
  setTimeout(() => update(items.filter((t) => t.id !== id)), options.durationMs ?? (kind === 'error' ? 5000 : options.action ? 6000 : 2600));
}
/** 轻提示，可在任何地方调用 */
export const toast = {
  info: (text: string, o?: Parameters<typeof push>[2]) => push('info', text, o),
  success: (text: string, o?: Parameters<typeof push>[2]) => push('success', text, o),
  error: (text: string, o?: Parameters<typeof push>[2]) => push('error', text, o),
};
export function ToastHost() {
  const list = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => items);
  const ref = useRef<HTMLDivElement>(null);
  // popover 进入浏览器顶层，才能盖过 dialog
  useEffect(() => { const el = ref.current!; if (el.matches(':popover-open')) el.hidePopover(); if (list.length) el.showPopover(); }, [list]);
  return (
    <div ref={ref} popover="manual" className="ui-toasts" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className="ui-toast" role={t.kind === 'error' ? 'alert' : 'status'}>
          {t.kind === 'error' ? <CircleAlert size={15} color="var(--danger)" /> : t.kind === 'success' ? <CircleCheck size={15} color="var(--success)" /> : <Info size={15} color="var(--text-2)" />}
          <span>{t.text}</span>{t.action && <button type="button" onClick={() => { t.action!.run(); update(items.filter((x) => x.id !== t.id)); }}>{t.action.label}</button>}
        </div>
      ))}
    </div>
  );
}
