import type { Graphic } from '@opencut/core';
import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { editor } from '@/store';
import { Button, Dialog, openDialog } from '@/ui';
import { graphicStore, retryEdit } from './edits.ts';
import css from './graphics.module.css';

function Source({ files }: { files: Graphic['files'] }) {
  const names = Object.keys(files).sort((a, b) => Number(b === 'index.tsx') - Number(a === 'index.tsx') || a.localeCompare(b)), [name, setName] = useState(names[0]!);
  return (
    <div className={css.source}>
      {names.length > 1 && <div role="tablist">{names.map((n) => <button key={n} type="button" role="tab" aria-selected={n === name} onClick={() => setName(n)}>{n}</button>)}</div>}
      <pre tabIndex={0} aria-label={name}>{files[name]}</pre>
    </div>
  );
}
export function viewSource(title: string, files: Graphic['files']): void {
  openDialog((close) => <Dialog title={`「${title}」的代码`} width={760} onClose={close} footer={<Button onClick={close}>关闭</Button>}><Source files={files} /></Dialog>);
}

function TrustDialog({ files, onDone }: { files: Graphic['files']; onDone(ok: boolean): void }) {
  const [open, setOpen] = useState(false);
  // 对话框打开时浏览器会自己挑焦点，之后再移到「不运行」，误按回车也不会运行
  useEffect(() => { document.querySelector<HTMLElement>('[data-refuse]')?.focus(); }, []);
  return (
    <Dialog title="要运行这段代码吗？" width={open ? 760 : 440} onClose={() => onDone(false)} footer={<><Button onClick={() => onDone(true)}>运行并更新画面</Button><Button data-refuse variant="primary" onClick={() => onDone(false)}>不运行</Button></>}>
      <div className={css.trust}>
        <p>这段动效带有代码，来自别处，重新渲染会在你电脑上运行它。只有信任来源时才继续。</p>
        <p>不运行也能照常播放和导出，画面保持原样。</p>
        <button type="button" aria-expanded={open} data-open={open || undefined} onClick={() => setOpen(!open)}><ChevronRight size={13} />查看代码（{Object.keys(files).length} 个文件）</button>
        {open && <Source files={files} />}
      </div>
    </Dialog>
  );
}
let asking = false;
/** 代码来自别处时先问用户，缺省不运行 */
export function askTrust(key: string): void {
  const edit = graphicStore.getState().edits[key], g = edit && editor.draft.assets[edit.assetId]?.graphic;
  if (!g || asking) return;
  asking = true;
  openDialog((close) => <TrustDialog files={g.files} onDone={(ok) => { asking = false; close(); if (ok && graphicStore.getState().edits[key]) retryEdit(key, true); }} />);
}
