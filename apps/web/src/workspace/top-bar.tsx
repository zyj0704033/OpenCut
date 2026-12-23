import { ChevronLeft, Redo2, Undo2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { MediaError, type ExportProgress } from '@/contracts';
import { closeProject } from '@/app/projects.ts';
import { getTopBarItems } from '@/app/registry.ts';
import { services } from '@/app/services.ts';
import { dispatch, editor, redo, undo, useEditor } from '@/store';
import { Button, Dialog, IconButton, Progress, openDialog, toast } from '@/ui';
import css from './workspace.module.css';

function ExportDialog({ close }: { close(): void }) {
  const [progress, setProgress] = useState<ExportProgress | null>(null), abort = useRef<AbortController>(null);
  const { draft } = editor, { width, height, fps } = draft.canvas;
  const run = async () => {
    const control = (abort.current = new AbortController());
    setProgress({ phase: 'prepare', ratio: 0, etaMs: null });
    try {
      const r = await services().media.exporter.run(draft, { name: draft.name, format: 'mp4', width, height, fps, videoCodec: 'h264', videoBitrate: Math.round(width * height * fps * 0.12), audioBitrate: 192000 }, { onProgress: setProgress, signal: control.signal });
      const a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = r.fileName; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      toast.success('导出完成'); close();
    } catch (e) { setProgress(null); if (!control.signal.aborted) toast.error(e instanceof MediaError ? e.message : '导出失败'); }
  };
  return (
    <Dialog title="导出" onClose={close} dismissible={!progress} footer={progress ? <Button onClick={() => abort.current?.abort()}>取消</Button> : <Button variant="primary" onClick={() => void run()}>导出</Button>}>
      <p>{width}×{height} · {fps}fps · MP4 (H.264)</p>{progress && <Progress value={progress.ratio} />}
    </Dialog>
  );
}
export function TopBar() {
  const name = useEditor((s) => s.draft.name), saving = useEditor((s) => s.saveState);
  useEditor((s) => s.history);
  return (
    <header className={css.bar}>
      <IconButton icon={ChevronLeft} label="返回首页" onClick={() => void closeProject()} />
      <IconButton icon={Undo2} label="撤销" disabled={!editor.canUndo} onClick={undo} /><IconButton icon={Redo2} label="恢复" disabled={!editor.canRedo} onClick={redo} />
      <span style={{ color: 'var(--text-3)' }}>{saving === 'saved' ? '已保存' : saving === 'saving' ? '保存中' : '保存失败'}</span>
      <span className={css.spacer} />
      <input key={name} aria-label="草稿名称" defaultValue={name} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== name) dispatch('rename_project', { name: v }); else e.target.value = name; }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      <span className={css.spacer} />
      {getTopBarItems().map((t) => <t.component key={t.id} />)}
      <Button variant="primary" onClick={() => openDialog((close) => <ExportDialog close={close} />)}>导出</Button>
    </header>
  );
}
