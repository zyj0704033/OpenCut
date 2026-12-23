import { useDeferredValue, useState } from 'react';
import { allActions } from '@/app/registry.ts';
import { formatKeys } from '@/app/shortcuts.ts';
import { Dialog, Empty, SearchInput, openDialog } from '@/ui';
import css from './topbar.module.css';

function Shortcuts({ close }: { close(): void }) {
  const [text, setText] = useState(''), query = useDeferredValue(text.trim().toLowerCase());
  const actions = allActions().filter((a) => a.keys?.length && (!query || a.title.toLowerCase().includes(query) || a.keys.some((k) => formatKeys(k).toLowerCase().includes(query))));
  const groups = [...new Set(actions.map((a) => a.group))].map((g) => [g, actions.filter((a) => a.group === g).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))] as const);
  return (
    <Dialog title="快捷键" width={760} onClose={close}>
      <SearchInput value={text} onChange={setText} placeholder="搜索操作或按键" />
      <div className={css.shortcuts}>
        {!groups.length && <Empty>没有匹配的快捷键</Empty>}
        <div>{groups.map(([g, list]) => <section key={g}><h3>{g}</h3>{list.map((a) => <div key={a.id}><span>{a.title}</span>{a.keys!.map((k) => <kbd key={k}>{formatKeys(k)}</kbd>)}</div>)}</section>)}</div>
      </div>
    </Dialog>
  );
}
export const openShortcuts = (): void => { openDialog((close) => <Shortcuts close={close} />); };
