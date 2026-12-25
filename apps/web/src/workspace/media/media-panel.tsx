import { call, usesAsset, type Asset } from '@opencut/core';
import { ArrowDownUp, Check, CloudUpload, Folder, FolderPlus, LayoutGrid, Link2, List, Pencil, Plus, Replace, Shapes, Trash2 } from 'lucide-react';
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { beginDrag, insertItems } from '@/app/insert.ts';
import { importFiles, importStore, pickFiles } from '@/app/import.ts';
import { actionsFor } from '@/app/registry.ts';
import { services } from '@/app/services.ts';
import { dispatch, dispatchAll, editorStore, selectClips, setMonitor, useEditor } from '@/store';
import { Button, Empty, IconButton, MenuButton, Progress, SearchInput, Segmented, actionItems, confirmDialog, openContextMenu, promptDialog, toast, type MenuItem } from '@/ui';
import { formatDuration } from '../lib/export-plan.ts';
import { prefsStore, usePrefs, type MediaSort } from '../state.ts';
import { AssetThumb, useMissing } from './asset-thumb.tsx';
import { Library } from './library.tsx';
import css from './media.module.css';

const SORTS: Record<MediaSort, string> = { added: '导入时间', name: '名称', duration: '时长', type: '类型' };
const TYPES = [{ id: 'all', label: '全部' }, { id: 'video', label: '视频' }, { id: 'image', label: '图片' }, { id: 'audio', label: '音频' }] as const;
const GRAPHIC = { id: 'graphic', label: '动效' } as const;
const ORDER: Asset['type'][] = ['video', 'image', 'audio', 'lut', 'font'];

const add = (ids: readonly string[]) => insertItems(ids.map((assetId) => ({ kind: 'asset', assetId })));
/** 改素材来源时先探测新文件，类型一致才替换，已有剪辑不受影响 */
async function relink(asset: Asset): Promise<void> {
  const [file] = await pickFiles({ multiple: false });
  if (!file) return;
  try {
    const { media, files } = services(), info = await media.probe(file, file.name);
    if (info.type !== asset.type) { toast.error('文件类型与原素材不同'); return; }
    if (asset.durationMs && info.durationMs < asset.durationMs - 100) { toast.error('新文件比原素材短，无法替换'); return; }
    const { mimeType, sizeBytes, width, height, fps, hasAudio, codec, hasAlpha = false, warning } = info;
    // 换成另一个版本（如更高分辨率）时，尺寸等参数随之更新
    if (dispatch('update_asset', { assetId: asset.id, source: { kind: 'file', key: await files.put(file) }, info: { mimeType, sizeBytes, width, height, fps, hasAudio, codec, hasAlpha } }, { label: '重新链接素材' }).ok) toast.success(warning ?? `已重新链接「${asset.name}」`);
  } catch (error) { toast.error(error instanceof DOMException && error.name === 'QuotaExceededError' ? '磁盘空间不足，无法保存新文件' : error instanceof Error ? error.message : '无法读取该文件'); }
}
async function removeAssets(ids: readonly string[]): Promise<void> {
  const { draft } = editorStore.getState(), tracks = [...draft.tracks, ...Object.values(draft.compounds).flatMap((c) => c.tracks)];
  const clips = tracks.flatMap((t) => t.clips), used = clips.filter((c) => 'assetId' in c && ids.includes(c.assetId)).length;
  // 字体、LUT 和背景图只影响外观，删掉后片段还在，但样子会变
  const { background } = draft.canvas, { cover } = draft, look = clips.filter((c) => !('assetId' in c && ids.includes(c.assetId)) && ids.some((id) => usesAsset(c, id))).length;
  const other = (background.type === 'image' && ids.includes(background.assetId)) || (cover !== null && ((cover.source.kind === 'asset' && ids.includes(cover.source.assetId)) || cover.overlays.some((c) => ids.some((id) => usesAsset(c, id)))));
  const these = ids.length > 1 ? '这些' : '该';
  const effects = [used ? `时间线上有 ${used} 个片段正在使用${these}素材，会一起删除` : '', look ? `${look} 个片段用它们作字体、LUT 或背景，会恢复默认外观` : '', other ? '画布背景或封面也用到了，会恢复默认' : ''].filter(Boolean);
  if (effects.length && !(await confirmDialog({ title: '删除素材', message: `${effects.join('；')}。`, confirm: '一并删除', danger: true }))) return;
  dispatch('remove_asset', { assetIds: [...ids], force: true }, { label: '删除素材' });
}

/** 媒体面板：本地素材与素材库 */
export function MediaPanel() {
  const [page, setPage] = useState<'local' | 'library'>('local');
  return (
    <div className={css.panel}>
      <div className={css.pages}><Segmented label="素材来源" value={page} options={[{ value: 'local', label: '本地' }, { value: 'library', label: '素材库' }]} onChange={(v) => setPage(v)} /></div>
      {page === 'local' ? <LocalAssets /> : <Library />}
    </div>
  );
}
function LocalAssets() {
  const assets = useEditor((s) => s.draft.assets), tracks = useEditor((s) => s.draft.tracks), monitor = useEditor((s) => s.monitor), tasks = importStore((s) => s.tasks);
  const view = usePrefs((s) => s.mediaView), sort = usePrefs((s) => s.mediaSort);
  const [text, setText] = useState(''), search = useDeferredValue(text.trim().toLowerCase()), [type, setType] = useState<(typeof TYPES)[number]['id'] | 'graphic'>('all'), [folder, setFolder] = useState<string | null>(null);
  const [selected, setSelected] = useState<readonly string[]>([]), anchor = useRef<string | null>(null), [dropping, setDropping] = useState(false), body = useRef<HTMLDivElement>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  // 内置音乐音效由音频面板管理，不混入本地素材
  const own = useMemo(() => Object.values(assets).filter((a) => a.source.kind !== 'resource'), [assets]);
  const folders = useMemo(() => [...new Set(own.map((a) => a.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')), [own]);
  const used = useMemo(() => new Set(tracks.flatMap((t) => t.clips.flatMap((c) => ('assetId' in c ? [c.assetId] : [])))), [tracks]);
  const place = folder !== null && folders.includes(folder) ? folder : null;
  const list = useMemo(() => {
    const shown = own.filter((a) => (place === null || a.folder === place) && (type === 'all' || (type === 'graphic' ? a.graphic !== undefined : a.type === type)) && (!search || `${a.name} ${a.analysis?.description ?? ''} ${a.analysis?.tags?.join(' ') ?? ''}`.toLowerCase().includes(search)));
    const by: Record<MediaSort, (a: Asset, b: Asset) => number> = { added: (a, b) => b.addedAtMs - a.addedAtMs, name: (a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }), duration: (a, b) => b.durationMs - a.durationMs, type: (a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) };
    return shown.sort((a, b) => by[sort](a, b) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
  }, [own, place, type, search, sort]);
  useEffect(() => setSelected((s) => (s.every((id) => assets[id]) ? s : s.filter((id) => assets[id]))), [assets]);
  const doImport = async (files: readonly File[]) => { const ids = await importFiles(files, { folder: place ?? '' }); if (ids.length) { setSelected(ids); setType('all'); setText(''); } };

  const click = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && anchor.current) {
      const a = list.findIndex((x) => x.id === anchor.current), b = list.findIndex((x) => x.id === id);
      if (a >= 0) { setSelected(list.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.id)); return; }
    }
    anchor.current = id;
    if (e.metaKey || e.ctrlKey) { setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])); return; }
    setSelected([id]);
    if (['video', 'image', 'audio'].includes(assets[id]!.type)) { editorStore.setState({ selectedClipIds: [], selectedTransition: null, selectedKeyframes: [] }); setMonitor({ kind: 'asset', assetId: id }); }
  };
  const moveTo = (ids: readonly string[], name: string) => dispatchAll(ids.map((assetId) => call('update_asset', { assetId, folder: name })), { label: name ? `移动到「${name}」` : '移出文件夹' });
  const newFolder = async (ids: readonly string[]) => { const name = await promptDialog('新建文件夹', '新建文件夹'); if (name) { moveTo(ids, name); setFolder(name); } };
  const menu = (e: React.MouseEvent, id: string) => {
    const ids = selected.includes(id) ? selected : [id], asset = assets[id]!, one = ids.length === 1;
    if (!selected.includes(id)) { setSelected([id]); anchor.current = id; }
    const clips = editorStore.getState().selectedClipIds;
    const extra = actionItems(actionsFor('assetMenu'));
    openContextMenu(e, [
      { label: '添加到时间线', icon: Plus, onSelect: () => add(ids) },
      ...(one && clips.length === 1 && ['video', 'image', 'audio'].includes(asset.type) ? [{ label: '替换选中的片段', icon: Replace, onSelect: () => { if (dispatch('replace_clip_asset', { clipId: clips[0]!, assetId: id }).ok) selectClips(clips); } }] : []),
      { type: 'separator' },
      ...(one ? [{ label: '重命名', icon: Pencil, onSelect: () => void promptDialog('重命名素材', asset.name).then((name) => { if (name) dispatch('update_asset', { assetId: id, name }, { label: '重命名素材' }); }) }] : []),
      { label: '移到新文件夹…', icon: FolderPlus, onSelect: () => void newFolder(ids) },
      ...folders.filter((f) => f !== place).map((f): MenuItem => ({ label: `移到「${f}」`, icon: Folder, onSelect: () => { moveTo(ids, f); } })),
      ...(ids.some((x) => assets[x]!.folder) ? [{ label: '移出文件夹', icon: Folder, onSelect: () => { moveTo(ids, ''); } }] : []),
      ...(one && asset.source.kind === 'file' ? [{ label: '重新链接文件…', icon: Link2, onSelect: () => void relink(asset) }] : []),
      ...(extra.length ? [{ type: 'separator' } as MenuItem, ...extra] : []),
      { type: 'separator' },
      { label: one ? '删除素材' : `删除 ${ids.length} 个素材`, icon: Trash2, danger: true, onSelect: () => void removeAssets(ids) },
    ]);
  };
  const startMarquee = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('[data-asset], button')) return;
    const box = body.current!, b = box.getBoundingClientRect(), x0 = e.clientX - b.left, y0 = e.clientY - b.top + box.scrollTop, keep = e.shiftKey || e.metaKey || e.ctrlKey ? selected : [];
    if (!keep.length) setSelected([]);
    const cards = [...box.querySelectorAll<HTMLElement>('[data-asset]')].map((el) => { const r = el.getBoundingClientRect(); return { id: el.dataset.asset!, left: r.left - b.left, right: r.right - b.left, top: r.top - b.top + box.scrollTop, bottom: r.bottom - b.top + box.scrollTop }; });
    const move = (ev: PointerEvent) => {
      const x1 = ev.clientX - b.left, y1 = ev.clientY - b.top + box.scrollTop, r = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
      if (r.w + r.h < 6) return;
      setMarquee(r);
      setSelected([...new Set([...keep, ...cards.filter((c) => c.left < r.x + r.w && c.right > r.x && c.top < r.y + r.h && c.bottom > r.y).map((c) => c.id)])]);
    };
    const up = () => { setMarquee(null); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).matches('input')) return;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected.length) { handled(); void removeAssets(selected); }
    else if (e.key === 'Enter' && selected.length) { handled(); add(selected); }
    else if (e.key.toLowerCase() === 'a' && (e.metaKey || e.ctrlKey)) { handled(); setSelected(list.map((a) => a.id)); }
  };
  // 时间线还空着时，一直显示「+」，不必悬停才发现
  const empty = !own.length && !tasks.length, starting = tracks.every((t) => !t.clips.length);
  return (
    <div className={css.local} data-testid="media-panel" onKeyDown={onKeyDown} data-dropping={dropping || undefined}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setDropping(false); const files = [...e.dataTransfer.files]; if (files.length) void doImport(files); }}>
      {empty ? (
        <button type="button" className={css.welcome} aria-label="导入素材" onClick={() => void pickFiles().then(doImport)}>
          <span className={css.welcomeIcon}><CloudUpload size={26} strokeWidth={1.5} /></span><b>导入素材</b><span>点击选择，或把视频、图片、音频拖到这里</span><small>素材只保存在本机，不会上传</small>
        </button>
      ) : (
        <>
          <div className={css.bar}>
            <Button icon={Plus} onClick={() => void pickFiles().then(doImport)}>导入</Button>
            <SearchInput value={text} onChange={setText} placeholder="搜索素材" />
            <MenuButton placement="bottom-end" items={() => (Object.keys(SORTS) as MediaSort[]).map((k) => ({ label: SORTS[k], checked: k === sort, onSelect: () => prefsStore.setState({ mediaSort: k }) }))}>{({ ref, toggle }) => <span ref={ref as React.RefObject<never>}><IconButton icon={ArrowDownUp} label={`排序：${SORTS[sort]}`} iconSize={14} onClick={toggle} /></span>}</MenuButton>
            <IconButton icon={view === 'grid' ? List : LayoutGrid} iconSize={14} label={view === 'grid' ? '列表显示' : '网格显示'} onClick={() => prefsStore.setState({ mediaView: view === 'grid' ? 'list' : 'grid' })} />
          </div>
          <div className={css.filters}>
            {[...TYPES, ...(own.some((a) => a.graphic) || type === 'graphic' ? [GRAPHIC] : [])].map((t) => <button key={t.id} type="button" aria-pressed={type === t.id && place === null} onClick={() => { setType(t.id); setFolder(null); }}>{t.label}</button>)}
            {folders.length > 0 && <i />}
            {folders.map((f) => <button key={f} type="button" aria-pressed={place === f} title={f} onClick={() => { setFolder(place === f ? null : f); setType('all'); }} onDragOver={(e) => e.preventDefault()}><Folder size={12} />{f}</button>)}
          </div>
          <div ref={body} className={css.body} data-view={view} data-starting={starting || undefined} onPointerDown={startMarquee} role="listbox" aria-label="素材" aria-multiselectable>
            {tasks.map((t) => <div key={t.id} className={css.asset}><div className={css.thumb} data-task><span>{t.ratio > 0 ? `${Math.round(t.ratio * 100)}%` : '读取中'}</span><Progress value={t.ratio} /></div><p title={t.name}>{t.name}</p></div>)}
            {list.map((a) => <AssetCard key={a.id} asset={a} used={used.has(a.id)} selected={selected.includes(a.id)} watching={monitor.kind === 'asset' && monitor.assetId === a.id} onClick={click} onMenu={menu}
              onDrag={(e) => { const ids = selected.includes(a.id) ? list.filter((x) => selected.includes(x.id)).map((x) => x.id) : [a.id]; beginDrag(e, ids.map((assetId) => ({ kind: 'asset', assetId })), ids.length > 1 ? `${ids.length} 个素材` : a.name); }} />)}
            {!list.length && !tasks.length && <div className={css.none}><Empty>没有符合条件的素材</Empty></div>}
            {marquee && <span className={css.marquee} style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
          </div>
          {selected.length > 1 && <div className={css.selection}><span>已选 {selected.length} 个</span><Button size="s" icon={Plus} variant="primary" onClick={() => add(list.filter((x) => selected.includes(x.id)).map((x) => x.id))}>依次添加</Button><Button size="s" icon={Trash2} onClick={() => void removeAssets(selected)}>删除</Button></div>}
        </>
      )}
      {dropping && <div className={css.drop}><CloudUpload size={30} strokeWidth={1.4} />松开导入{place ? `到「${place}」` : ''}</div>}
    </div>
  );
}

interface CardProps { asset: Asset; used: boolean; selected: boolean; watching: boolean; onClick(e: React.MouseEvent, id: string): void; onMenu(e: React.MouseEvent, id: string): void; onDrag(e: React.DragEvent): void }
const AssetCard = memo(function AssetCard({ asset, used, selected, watching, onClick, onMenu, onDrag }: CardProps) {
  const [at, setAt] = useState<number | null>(null), lost = useMissing(asset), video = asset.type === 'video';
  return (
    <div className={css.asset} data-asset={asset.id} data-selected={selected || undefined} role="option" aria-selected={selected} aria-label={asset.name} tabIndex={0} draggable title={asset.graphic ? `动效：${asset.name}` : asset.name}
      onDragStart={onDrag} onClick={(e) => onClick(e, asset.id)} onDoubleClick={() => add([asset.id])} onContextMenu={(e) => onMenu(e, asset.id)}>
      <div className={css.thumb} data-lost={lost || undefined}
        onPointerMove={video ? (e) => { const b = e.currentTarget.getBoundingClientRect(); setAt(Math.round(Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)) * 16) / 16); } : undefined} onPointerLeave={video ? () => setAt(null) : undefined}>
        <AssetThumb asset={asset} at={at} />
        {asset.graphic && <span className={css.graphic}><Shapes size={10} />动效</span>}
        {used && <span className={css.used}><Check size={10} strokeWidth={3.5} />已添加</span>}
        {lost ? <span className={css.lost}>文件丢失</span> : asset.durationMs > 0 && <span className={css.duration}>{formatDuration(at === null ? asset.durationMs : at * asset.durationMs)}</span>}
        {at !== null && <i className={css.scrub} style={{ left: `${at * 100}%` }} />}
        {watching && <span className={css.watching} aria-hidden />}
        <button type="button" className={css.add} aria-label={`添加${asset.name}`} onClick={(e) => { e.stopPropagation(); add([asset.id]); }} onDoubleClick={(e) => e.stopPropagation()}><Plus size={14} strokeWidth={2.6} /></button>
      </div>
      <p>{asset.name}</p>
      <small>{[asset.width ? `${asset.width}×${asset.height}` : null, asset.fps ? `${Math.round(asset.fps)}fps` : null].filter(Boolean).join(' · ')}</small>
    </div>
  );
});
