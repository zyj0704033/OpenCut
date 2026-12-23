import { Check, ChevronRight, Search, X, type LucideIcon } from 'lucide-react';
import { useState, type ButtonHTMLAttributes, type ComponentProps, type ReactNode } from 'react';
import { Tooltip } from './tooltip.tsx';

export function Button({ variant = 'default', size = 'm', block, icon: Icon, children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & { variant?: 'default' | 'primary' | 'ghost' | 'danger'; size?: 's' | 'm' | 'l'; block?: boolean; icon?: LucideIcon }) {
  return <button type="button" {...rest} className={`ui-btn ${rest.className ?? ''}`} data-variant={variant} data-size={size} data-block={block || undefined}>{Icon && <Icon size={14} />}{children}</button>;
}
/** 仅图标的按钮，label 同时用作悬停提示和无障碍名称 */
export function IconButton({ icon: Icon, label, keys, active, size = 'm', iconSize, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & { icon: LucideIcon; label: string; keys?: string; active?: boolean; size?: 's' | 'm'; iconSize?: number }) {
  return (
    <Tooltip text={label} keys={keys}>
      <button type="button" aria-label={label} aria-pressed={active} {...rest} className={`ui-icon-btn ${rest.className ?? ''}`} data-active={active || undefined} data-size={size}><Icon size={iconSize ?? (size === 's' ? 14 : 16)} /></button>
    </Tooltip>
  );
}
export const Input = (props: ComponentProps<'input'>) => <input autoComplete="off" spellCheck={false} {...props} className={`ui-input ${props.className ?? ''}`} />;
export const TextArea = (props: ComponentProps<'textarea'>) => <textarea spellCheck={false} {...props} className={`ui-textarea ${props.className ?? ''}`} />;
export function SearchInput({ value, onChange, placeholder = '搜索' }: { value: string; onChange(v: string): void; placeholder?: string }) {
  return (
    <div className="ui-search"><Search size={13} />
      <Input value={value} placeholder={placeholder} aria-label={placeholder} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { onChange(''); e.currentTarget.blur(); } }} />
      {value && <IconButton icon={X} label="清空" size="s" onClick={() => onChange('')} />}
    </div>
  );
}
export function Checkbox({ checked, onChange, children }: { checked: boolean; onChange(v: boolean): void; children?: ReactNode }) {
  return <label className="ui-check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span><Check size={11} strokeWidth={3} /></span>{children}</label>;
}
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange(v: boolean): void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className="ui-switch" onClick={() => onChange(!checked)} />;
}
export interface Option<T extends string> { value: T; label: string; icon?: LucideIcon; hint?: string }
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: readonly Option<T>[]; onChange(v: T): void; label: string }) {
  return (
    <div className="ui-segmented" role="radiogroup" aria-label={label}>
      {options.map(({ value: v, label: l, icon: Icon }) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} aria-label={l} onClick={() => onChange(v)}>{Icon ? <Tooltip text={l}><Icon size={14} /></Tooltip> : l}</button>
      ))}
    </div>
  );
}
export function Tabs<T extends string>({ value, tabs, onChange }: { value: T; tabs: readonly { id: T; title: string }[]; onChange(v: T): void }) {
  return <div className="ui-tabs" role="tablist">{tabs.map((t) => <button key={t.id} type="button" role="tab" aria-selected={t.id === value} onClick={() => onChange(t.id)}>{t.title}</button>)}</div>;
}
/** 一行：左侧标签 + 右侧控件。双击标签可重置 */
export function Field({ label, children, onReset }: { label: ReactNode; children: ReactNode; onReset?: () => void }) {
  return <div className="ui-field"><span className="ui-field-label" onDoubleClick={onReset} title={onReset && typeof label === 'string' ? `${label}（双击重置）` : undefined}>{label}</span><div className="ui-field-body">{children}</div></div>;
}
/** 可折叠分组。enabled/onToggle 用于「勾选后才生效」的功能组 */
export function Section({ title, children, actions, defaultOpen = true, enabled, onToggle }: { title: ReactNode; children?: ReactNode; actions?: ReactNode; defaultOpen?: boolean; enabled?: boolean; onToggle?: (v: boolean) => void }) {
  const [open, setOpen] = useState(defaultOpen);
  const visible = open && enabled !== false;
  return (
    <section className="ui-section" data-open={visible || undefined}>
      <div className="ui-section-head">
        {onToggle && <Checkbox checked={enabled ?? false} onChange={(v) => { onToggle(v); if (v) setOpen(true); }} />}
        <button type="button" className="ui-section-title" aria-expanded={visible} onClick={() => (enabled === false ? onToggle?.(true) : setOpen(!open))}>{title}<ChevronRight size={13} /></button>
        {actions}
      </div>
      {visible && <div className="ui-section-body">{children}</div>}
    </section>
  );
}
export const Empty = ({ icon: Icon, children }: { icon?: LucideIcon; children: ReactNode }) => <div className="ui-empty">{Icon && <Icon size={28} strokeWidth={1.4} />}<div>{children}</div></div>;
export const Spinner = () => <span className="ui-spinner" role="status" aria-label="加载中" />;
export const Progress = ({ value }: { value: number }) => <div className="ui-progress" role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }} /></div>;
