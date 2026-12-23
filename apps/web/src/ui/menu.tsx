import { Check, ChevronDown, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { ActionDef } from '@/contracts';
import { formatKeys } from '@/app/shortcuts.ts';
import type { Option } from './basic.tsx';
import { Popover, PopoverButton } from './popover.tsx';
import { pointAnchor, type Anchor, type Placement } from './position.ts';

export type MenuItem =
  | { type?: 'item'; label: string; icon?: LucideIcon; keys?: string; disabled?: boolean; danger?: boolean; checked?: boolean; onSelect(): void }
  | { type: 'separator' } | { type: 'title'; label: string };

export function MenuList({ items, onDone }: { items: readonly MenuItem[]; onDone(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector<HTMLElement>('[data-selected]')?.scrollIntoView({ block: 'center' }); }, []);
  const move = (delta: number) => {
    const list = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    list[(i + delta + list.length) % list.length]?.focus();
  };
  const hasIcons = items.some((i) => 'icon' in i && i.icon) || items.some((i) => 'checked' in i && i.checked !== undefined);
  return (
    <div ref={ref} role="menu" className="ui-menu" onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); move(1); } if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); } }}>
      {items.map((item, i) => {
        if (item.type === 'separator') return <div key={i} className="ui-menu-sep" />;
        if (item.type === 'title') return <div key={i} className="ui-menu-title">{item.label}</div>;
        const Icon = item.checked ? Check : item.icon;
        return (
          <button key={i} type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked} className="ui-menu-item" disabled={item.disabled} data-danger={item.danger || undefined} data-selected={item.checked || undefined}
            onClick={() => { onDone(); item.onSelect(); }}>
            {Icon ? <Icon /> : hasIcons && <i className="ui-menu-gap" />}<span>{item.label}</span>{item.keys && <kbd>{item.keys}</kbd>}
          </button>
        );
      })}
    </div>
  );
}
/** 动作转菜单项，按组加分隔线 */
export function actionItems(actions: readonly ActionDef[]): MenuItem[] {
  const out: MenuItem[] = [];
  actions.forEach((a, i) => {
    if (i > 0 && actions[i - 1]!.group !== a.group) out.push({ type: 'separator' });
    out.push({ label: a.title, icon: a.icon, keys: a.keys?.[0] && formatKeys(a.keys[0]), disabled: a.enabled?.() === false, checked: a.checked?.(), danger: a.id === 'edit.delete', onSelect: () => void a.run() });
  });
  return out;
}

// ---------- 右键菜单（全局唯一） ----------
let menu: { items: readonly MenuItem[]; anchor: Anchor } | null = null;
const listeners = new Set<() => void>();
const setMenu = (next: typeof menu) => { menu = next; listeners.forEach((l) => l()); };
/** 在指针处打开右键菜单 */
export function openContextMenu(e: { clientX: number; clientY: number; preventDefault(): void }, items: readonly MenuItem[]): void {
  e.preventDefault();
  if (items.length) setMenu({ items, anchor: pointAnchor(e.clientX, e.clientY) });
}
export function ContextMenuHost(): ReactNode {
  const current = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => menu);
  return <Popover anchor={current?.anchor ?? null} onClose={() => setMenu(null)}>{current && <MenuList items={current.items} onDone={() => setMenu(null)} />}</Popover>;
}

export function MenuButton({ items, children, placement }: { items: () => readonly MenuItem[]; children: Parameters<typeof PopoverButton>[0]['button']; placement?: Placement }) {
  return <PopoverButton button={children} placement={placement}>{(close) => <MenuList items={items()} onDone={close} />}</PopoverButton>;
}
/** 下拉选择 */
export function Select<T extends string>({ value, options, onChange, label, disabled, placeholder }: { value: T | null; options: readonly Option<T>[]; onChange(v: T): void; label: string; disabled?: boolean; placeholder?: string }) {
  const current = options.find((o) => o.value === value);
  return (
    <PopoverButton label={label} button={({ ref, open, toggle }) => (
      <button ref={ref} type="button" className="ui-select" aria-label={label} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={toggle}><span>{current?.label ?? placeholder ?? value ?? ''}</span><ChevronDown size={13} /></button>
    )}>{(close) => <MenuList items={options.map((o) => ({ label: o.label, icon: o.icon, checked: o.value === value, onSelect: () => onChange(o.value) }))} onDone={close} />}</PopoverButton>
  );
}
