import { Bot, ChevronLeft, CloudAlert, CloudCheck, History, Keyboard, Menu, Redo2, Share, Undo2 } from 'lucide-react';
import { useEffect } from 'react';
import { closeProject, saveNow } from '@/app/projects.ts';
import { actionsFor, getTopBarItems } from '@/app/registry.ts';
import { importFiles } from '@/app/import.ts';
import { formatKeys, isTyping } from '@/app/shortcuts.ts';
import { dispatch, editor, editorStore, redo, undo, useEditor } from '@/store';
import { Button, IconButton, MenuButton, PopoverButton, Spinner, Tooltip, actionItems, toast } from '@/ui';
import { openExport } from './export-dialog.tsx';
import { openShortcuts } from './shortcuts-dialog.tsx';
import css from './topbar.module.css';

const time = (ms: number) => new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
/** 历史记录：可跳到任意一步，AI 做的改动单独标出 */
function HistoryButton() {
  const history = useEditor((s) => s.history);
  return (
    <PopoverButton button={({ ref, toggle }) => <span ref={ref as React.RefObject<never>}><IconButton icon={History} label="历史记录" onClick={toggle} /></span>}>
      {() => (
        <div className={css.history} role="listbox" aria-label="历史记录">
          {history.entries.map((e, i) => <button key={e.id} type="button" role="option" aria-selected={history.position === i + 1} data-current={history.position === i + 1 || undefined} data-undone={i >= history.position || undefined} onClick={() => editor.goTo(i + 1)}>{e.origin === 'ai' && <Bot size={13} />}<span>{e.label}</span><small>{time(e.atMs)}</small></button>).reverse()}
          <button type="button" role="option" aria-selected={history.position === 0} data-current={history.position === 0 || undefined} onClick={() => editor.goTo(0)}><span>打开草稿</span></button>
        </div>
      )}
    </PopoverButton>
  );
}
function SaveState() {
  const state = useEditor((s) => s.saveState);
  if (state === 'error') return <button type="button" className={css.save} data-error onClick={() => void saveNow()}><CloudAlert size={13} />保存失败，点此重试</button>;
  return <Tooltip text="草稿自动保存在本机浏览器中"><span className={css.save} data-testid="save-state">{state === 'saving' ? <Spinner /> : <CloudCheck size={13} />}{state === 'saving' ? '保存中' : '已自动保存'}</span></Tooltip>;
}
/** 直接粘贴系统剪贴板里的文件或截图。应用内复制过片段时，Mod+V 仍粘贴片段 */
function usePasteFiles(): void {
  useEffect(() => {
    // 粘贴快捷键会拦截浏览器默认行为；没有可粘贴的片段时放行，浏览器才会发出 paste 事件
    const allow = (e: KeyboardEvent) => { if (e.code === 'KeyV' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && !isTyping(e.target) && editorStore.getState().clipboard === null) e.stopPropagation(); };
    const paste = (e: ClipboardEvent) => { const files = [...(e.clipboardData?.files ?? [])]; if (!files.length || isTyping(e.target)) return; e.preventDefault(); void importFiles(files).then((ids) => { if (ids.length) toast.success(`已粘贴 ${ids.length} 个素材`); }); };
    window.addEventListener('keydown', allow, true); window.addEventListener('paste', paste);
    return () => { window.removeEventListener('keydown', allow, true); window.removeEventListener('paste', paste); };
  }, []);
}
export function TopBar() {
  usePasteFiles();
  const name = useEditor((s) => s.draft.name);
  useEditor((s) => s.history);
  return (
    <header className={css.bar}>
      <div className={css.side}>
        <IconButton icon={ChevronLeft} label="返回首页" onClick={() => void closeProject()} />
        <MenuButton items={() => actionItems(actionsFor('appMenu'))}>{({ ref, toggle }) => <span ref={ref as React.RefObject<never>}><IconButton icon={Menu} label="菜单" onClick={toggle} /></span>}</MenuButton>
        <i className={css.divider} />
        <IconButton icon={Undo2} label={editor.canUndo ? `撤销：${editor.history.entries[editor.history.position - 1]!.label}` : '撤销'} keys={formatKeys('Mod+Z')} disabled={!editor.canUndo} onClick={undo} />
        <IconButton icon={Redo2} label={editor.canRedo ? `恢复：${editor.history.entries[editor.history.position]!.label}` : '恢复'} keys={formatKeys('Mod+Shift+Z')} disabled={!editor.canRedo} onClick={redo} />
        <HistoryButton />
        <SaveState />
      </div>
      <input key={name} className={css.name} aria-label="草稿名称" defaultValue={name} style={{ width: `${Math.min(28, Math.max(8, [...name].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0) + 4))}ch` }} spellCheck={false} maxLength={200} onFocus={(e) => e.target.select()}
        onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== name) { if (dispatch('rename_project', { name: v }).ok) document.title = `${v} - OpenCut`; } else e.target.value = name; }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = name; e.currentTarget.blur(); } }} />
      <div className={css.side} data-end>
        <IconButton icon={Keyboard} label="快捷键" keys={formatKeys('Mod+Slash')} onClick={openShortcuts} />
        {getTopBarItems().map((t) => <t.component key={t.id} />)}
        <Button variant="primary" icon={Share} onClick={openExport}>导出</Button>
      </div>
    </header>
  );
}
