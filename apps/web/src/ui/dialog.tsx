import { X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button, IconButton, Input } from './basic.tsx';

/** 模态对话框 */
export function Dialog({ title, children, footer, width = 440, onClose, dismissible = true }: { title: string; children: ReactNode; footer?: ReactNode; width?: number; onClose(): void; /** false 时禁止点背景和 Esc 关闭，如导出进行中 */ dismissible?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const el = ref.current!; el.showModal(); /* 没有指定初始焦点时不要落在关闭按钮上 */ if (document.activeElement?.closest('.ui-dialog-head')) el.focus(); return () => el.close(); }, []);
  return (
    <dialog ref={ref} tabIndex={-1} className="ui-dialog" role="dialog" aria-modal="true" aria-label={title} style={{ width }}
      onCancel={(e) => { e.preventDefault(); if (dismissible) onClose(); }} onPointerDown={(e) => { if (dismissible && e.target === ref.current) onClose(); }}>
      <div className="ui-dialog-head"><h2>{title}</h2>{dismissible && <IconButton icon={X} label="关闭" onClick={onClose} />}</div>
      <div className="ui-dialog-body">{children}</div>
      {footer && <div className="ui-dialog-foot">{footer}</div>}
    </dialog>
  );
}

let stack: readonly { id: number; render: (close: () => void) => ReactNode }[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const update = (next: typeof stack) => { stack = next; listeners.forEach((l) => l()); };
/** 从任意位置打开对话框，返回关闭函数。render 应返回 <Dialog> */
export function openDialog(render: (close: () => void) => ReactNode): () => void {
  const id = nextId++;
  update([...stack, { id, render }]);
  return () => update(stack.filter((d) => d.id !== id));
}
export function DialogHost() {
  const list = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => stack);
  return <>{list.map((d) => <DialogEntry key={d.id} render={() => d.render(() => update(stack.filter((x) => x.id !== d.id)))} />)}</>;
}
const DialogEntry = ({ render }: { render: () => ReactNode }) => <>{render()}</>;

export function confirmDialog(options: { title: string; message: ReactNode; confirm?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    openDialog((close) => {
      const done = (v: boolean) => { close(); resolve(v); };
      return <Dialog title={options.title} width={380} onClose={() => done(false)} footer={<><Button onClick={() => done(false)}>取消</Button><Button autoFocus variant={options.danger ? 'danger' : 'primary'} onClick={() => done(true)}>{options.confirm ?? '确定'}</Button></>}>{options.message}</Dialog>;
    });
  });
}
function PromptForm({ title, initial, maxLength, onDone }: { title: string; initial: string; maxLength: number; onDone(v: string | null): void }) {
  const [value, setValue] = useState(initial);
  const ok = value.trim().length > 0;
  return (
    <Dialog title={title} width={380} onClose={() => onDone(null)} footer={<><Button onClick={() => onDone(null)}>取消</Button><Button variant="primary" disabled={!ok} onClick={() => onDone(value.trim())}>确定</Button></>}>
      <Input autoFocus value={value} maxLength={maxLength} aria-label={title} onFocus={(e) => e.target.select()} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && ok && !e.nativeEvent.isComposing) onDone(value.trim()); }} />
    </Dialog>
  );
}
export const promptDialog = (title: string, initial = '', maxLength = 200): Promise<string | null> =>
  new Promise((resolve) => { openDialog((close) => <PromptForm title={title} initial={initial} maxLength={maxLength} onDone={(v) => { close(); resolve(v); }} />); });
