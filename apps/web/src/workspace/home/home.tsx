import type { Canvas } from '@opencut/core';
import { ArrowDownUp, Check, Copy, Ellipsis, FileDown, Film, FolderInput, HardDrive, LayoutGrid, List, Pencil, Plus, Scissors, Swords, Trash2 } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { pickFiles } from '@/app/import.ts';
import { openDrafts } from '@/app/ownership.ts';
import { createProject, openArena, openProject, refreshCovers } from '@/app/projects.ts';
import { services } from '@/app/services.ts';
import type { ProjectMeta } from '@/contracts';
import { Button, IconButton, MenuButton, Progress, SearchInput, Spinner, confirmDialog, openContextMenu, promptDialog, toast, type MenuItem } from '@/ui';
import { formatBytes, formatDuration } from '../lib/export-plan.ts';
import { PROJECT_EXTENSION } from '../lib/project-file.ts';
import { exportProjectFile, openFiles } from '../lib/projects.ts';
import { RATIO_HINTS, RatioIcon } from '../lib/ratios.tsx';
import { prefsStore, usePrefs, type PrefsState } from '../state.ts';
import css from './home.module.css';
import { Starters } from './starters.tsx';

function ago(ms: number): string {
  const d = new Date(ms), now = new Date(), minutes = (now.getTime() - ms) / 60_000, days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000), clock = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${Math.floor(minutes)} 分钟前`;
  if (days === 0) return `今天 ${clock}`;
  if (days === 1) return `昨天 ${clock}`;
  return d.toLocaleDateString('zh-CN', d.getFullYear() === now.getFullYear() ? { month: 'long', day: 'numeric' } : { year: 'numeric', month: 'long', day: 'numeric' });
}
function Cover({ blob, durationMs }: { blob: Blob | null; durationMs: number }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (!blob) { setUrl(null); return undefined; } const u = URL.createObjectURL(blob); setUrl(u); return () => URL.revokeObjectURL(u); }, [blob]);
  return <span className={css.cover}>{url ? <><img src={url} alt="" className={css.blur} /><img src={url} alt="" /></> : <Film size={26} strokeWidth={1.3} />}{durationMs > 0 && <i>{formatDuration(durationMs)}</i>}</span>;
}
const SORTS: Record<PrefsState['homeSort'], string> = { updated: '最近修改', created: '创建时间', name: '名称' };
const QUICK: Canvas['ratio'][] = ['16:9', '9:16', '1:1', '3:4', '2.35:1'];

export function Home() {
  const [list, setList] = useState<ProjectMeta[] | null>(null), [text, setText] = useState(''), search = useDeferredValue(text.trim().toLowerCase()), [selected, setSelected] = useState<readonly string[]>([]);
  const [usage, setUsage] = useState<{ usedBytes: number; quotaBytes: number } | null>(null), [busy, setBusy] = useState<number | null>(null), [dropping, setDropping] = useState(false);
  const sort = usePrefs((s) => s.homeSort), view = usePrefs((s) => s.homeView);
  const reload = () => { const { projects } = services(); void projects.list().then(setList); void projects.usage().then(setUsage); };
  useEffect(() => {
    let live = true;
    reload(); document.title = 'OpenCut';
    void refreshCovers(() => live, () => { if (live) void services().projects.list().then(setList); });
    return () => { live = false; };
  }, []);
  const shown = useMemo(() => (list ?? []).filter((p) => !search || p.name.toLowerCase().includes(search)).sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) : sort === 'created' ? b.createdAtMs - a.createdAtMs : b.updatedAtMs - a.updatedAtMs)), [list, search, sort]);
  const receive = async (files: readonly File[]) => { if (!files.length) return; setBusy(0); try { await openFiles(files, setBusy); } finally { setBusy(null); reload(); } };
  const remove = async (items: readonly ProjectMeta[]) => {
    if (!(await confirmDialog({ title: '删除草稿', message: items.length === 1 ? `确定删除「${items[0]!.name}」？草稿和只被它使用的素材会从本机清除，不可恢复。` : `确定删除选中的 ${items.length} 个草稿？此操作不可恢复。`, danger: true, confirm: '删除' }))) return;
    const { projects } = services(), busy = await openDrafts(), kept = items.filter((p) => busy.has(p.id));
    if (kept.length) toast.error(`${kept.map((p) => `「${p.name}」`).join('')}正在另一个窗口中编辑，没有删除。请先关闭那个窗口`);
    for (const p of items) if (!busy.has(p.id)) await projects.remove(p.id);
    setSelected([]); reload();
    const freed = await projects.collectGarbage();
    if (freed) { toast.success(`已释放 ${formatBytes(freed)} 空间`); reload(); }
  };
  const menu = (p: ProjectMeta): MenuItem[] => {
    const many = selected.length > 1 && selected.includes(p.id) ? shown.filter((x) => selected.includes(x.id)) : null;
    if (many) return [{ label: `删除 ${many.length} 个草稿`, icon: Trash2, danger: true, onSelect: () => void remove(many) }];
    return [
      { label: '打开', icon: Scissors, onSelect: () => void openProject(p.id) },
      { label: '重命名', icon: Pencil, onSelect: () => void promptDialog('重命名草稿', p.name).then(async (n) => { if (!n) return; if ((await openDrafts()).has(p.id)) toast.error('这个草稿正在另一个窗口中编辑，请在那边改名'); else await services().projects.rename(p.id, n); reload(); }) },
      { label: '创建副本', icon: Copy, onSelect: () => void services().projects.duplicate(p.id).then(reload) },
      { label: '导出工程文件', icon: FileDown, onSelect: () => void exportProjectFile(p.id) },
      { type: 'separator' }, { label: '删除', icon: Trash2, danger: true, onSelect: () => void remove([p]) },
    ];
  };
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const open = (e: React.MouseEvent, id: string) => { if (selected.length || e.metaKey || e.ctrlKey || e.shiftKey) toggle(id); else void openProject(id); };
  return (
    <main className={css.home} onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer.types.includes('Files')) setDropping(true); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }} onDrop={(e) => { e.preventDefault(); setDropping(false); void receive([...e.dataTransfer.files]); }}>
      <div className={css.inner}>
        <header className={css.top}>
          <img src="/icon.svg" alt="" width={26} height={26} /><h1>OpenCut</h1><span className={css.spacer} />
          <Button size="s" variant="ghost" icon={Swords} onClick={() => void openArena()}>Agent 评测</Button>
          {usage && usage.quotaBytes > 0 && <span className={css.usage} title={`草稿与素材保存在本机浏览器中，可用 ${formatBytes(Math.max(0, usage.quotaBytes - usage.usedBytes))}`}><HardDrive size={13} />已用 {formatBytes(usage.usedBytes)}</span>}
        </header>
        <section className={css.hero}>
          <button type="button" className={css.create} onClick={() => void createProject()}><span><Plus size={24} strokeWidth={2.4} /></span><b>开始创作</b></button>
          <div className={css.quick}>
            <div>{QUICK.map((ratio) => <button key={ratio} type="button" onClick={() => void createProject({ ratio })}><RatioIcon ratio={ratio} size={24} /><b>{ratio}</b><small>{RATIO_HINTS[ratio]}</small></button>)}</div>
            <button type="button" className={css.import} onClick={() => void pickFiles({ accept: `${PROJECT_EXTENSION},.json` }).then(receive)}><FolderInput size={16} />导入工程文件<small>也可以把素材或工程文件直接拖进来</small></button>
          </div>
        </section>
        <Starters />
        {busy !== null && <div className={css.busy}><Spinner />正在读取文件<Progress value={busy} /></div>}
        <div className={css.bar}>
          <h2>草稿<small>{list?.length ?? ''}</small></h2><span className={css.spacer} />
          {selected.length > 0 ? (
            <><span className={css.count}>已选 {selected.length} 个</span><Button size="s" onClick={() => setSelected(selected.length === shown.length ? [] : shown.map((p) => p.id))}>{selected.length === shown.length ? '取消全选' : '全选'}</Button><Button size="s" variant="danger" icon={Trash2} onClick={() => void remove(shown.filter((p) => selected.includes(p.id)))}>删除</Button><Button size="s" variant="ghost" onClick={() => setSelected([])}>完成</Button></>
          ) : (
            <>
              <div className={css.search}><SearchInput value={text} onChange={setText} placeholder="搜索草稿" /></div>
              <MenuButton placement="bottom-end" items={() => (Object.keys(SORTS) as (keyof typeof SORTS)[]).map((k) => ({ label: SORTS[k], checked: k === sort, onSelect: () => prefsStore.setState({ homeSort: k }) }))}>{({ ref, toggle: t }) => <span ref={ref as React.RefObject<never>}><IconButton icon={ArrowDownUp} label={`排序：${SORTS[sort]}`} iconSize={15} onClick={t} /></span>}</MenuButton>
              <IconButton icon={view === 'grid' ? List : LayoutGrid} iconSize={15} label={view === 'grid' ? '列表显示' : '网格显示'} onClick={() => prefsStore.setState({ homeView: view === 'grid' ? 'list' : 'grid' })} />
            </>
          )}
        </div>
        {list === null ? <div className={css.empty}><Spinner /></div> : !shown.length ? <div className={css.empty}><Film size={34} strokeWidth={1.1} />{list.length ? '没有找到匹配的草稿' : '还没有草稿，点上面的「开始创作」剪第一条片子'}</div> : (
          <div className={css.grid} data-view={view} data-selecting={selected.length > 0 || undefined}>
            {shown.map((p) => (
              <article key={p.id} className={css.card} data-project={p.id} data-selected={selected.includes(p.id) || undefined} onContextMenu={(e) => openContextMenu(e, menu(p))}>
                <button type="button" className={css.open} aria-label={`打开草稿 ${p.name}`} onClick={(e) => open(e, p.id)}><Cover blob={p.cover} durationMs={p.durationMs} /></button>
                <button type="button" className={css.check} aria-label="选择" aria-pressed={selected.includes(p.id)} onClick={() => toggle(p.id)}><Check size={12} strokeWidth={3.5} /></button>
                <div className={css.meta}><div><b title={p.name}>{p.name}</b><small>{ago(p.updatedAtMs)} · {p.width}×{p.height}</small></div><MenuButton placement="bottom-end" items={() => menu(p)}>{({ ref, toggle: t }) => <span ref={ref as React.RefObject<never>} className={css.more}><IconButton size="s" icon={Ellipsis} label="更多操作" onClick={t} /></span>}</MenuButton></div>
              </article>
            ))}
          </div>
        )}
      </div>
      {dropping && <div className={css.drop}><span>松开开始剪辑<small>视频、照片、音乐会放进一个新草稿</small></span></div>}
    </main>
  );
}
