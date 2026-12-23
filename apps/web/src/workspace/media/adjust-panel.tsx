import { call, type Asset, type CommandCall } from '@opencut/core';
import { Blend, Plus, SlidersHorizontal, Star, Trash2 } from 'lucide-react';
import { beginDrag, insertItems } from '@/app/insert.ts';
import { importFiles, pickFiles } from '@/app/import.ts';
import { dispatch, dispatchAll, editorStore, playbackStore, selectClips, selectedClips, useEditor } from '@/store';
import { Button, openContextMenu, promptDialog, toast } from '@/ui';
import { prefsStore, usePrefs, type ColorPreset } from '../state.ts';
import css from './media.module.css';

const target = () => selectedClips().filter((c) => 'color' in c).map((c) => c.id);
function addAdjustment(): void {
  const r = dispatch('add_adjustment_clip', { atMs: playbackStore.getState().timeMs, sequenceId: editorStore.getState().sequenceId });
  if (r.ok) selectClips([r.result.clipId]);
}
const presetCalls = (clipIds: string[] | string, color: ColorPreset): CommandCall => {
  const { hsl, curves, wheels, ...basic } = color;
  return call('set_color', { clipIds: typeof clipIds === 'string' ? [clipIds] : clipIds, basic, hsl, curves, wheels });
};
/** 有选中的画面则直接套用，否则在播放头处新建调节片段 */
function applyPreset(name: string, color: ColorPreset): void {
  const ids = target();
  if (ids.length) { dispatchAll([presetCalls(ids, color)], { label: `套用预设：${name}` }); return; }
  const r = dispatchAll([call('add_adjustment_clip', { atMs: playbackStore.getState().timeMs, sequenceId: editorStore.getState().sequenceId }), presetCalls('$0.clipId', color)], { label: `套用预设：${name}` });
  if (r.ok) selectClips([(r.results[0] as { clipId: string }).clipId]);
}
function Tile({ name, hint, icon, onAdd, onMenu, drag }: { name: string; hint: string; icon: React.ReactNode; onAdd(): void; onMenu?(e: React.MouseEvent): void; drag?(e: React.DragEvent): void }) {
  return (
    <div className={css.asset} title={hint} role="button" tabIndex={0} aria-label={name} draggable={Boolean(drag)} onDragStart={drag} onDoubleClick={onAdd} onKeyDown={(e) => { if (e.key === 'Enter') onAdd(); }} onContextMenu={onMenu}>
      <div className={css.thumb} data-square>{icon}<button type="button" className={css.add} aria-label={`添加${name}`} onClick={(e) => { e.stopPropagation(); onAdd(); }} onDoubleClick={(e) => e.stopPropagation()}><Plus size={14} strokeWidth={2.6} /></button></div><p>{name}</p>
    </div>
  );
}
export function AdjustPanel() {
  const assets = useEditor((s) => s.draft.assets), luts = Object.values(assets).filter((a) => a.type === 'lut'), presets = usePrefs((s) => s.colorPresets);
  const applyLut = (a: Asset) => {
    if (target().length) { insertItems([{ kind: 'asset', assetId: a.id }]); return; }
    const r = dispatchAll([call('add_adjustment_clip', { atMs: playbackStore.getState().timeMs, sequenceId: editorStore.getState().sequenceId }), { name: 'set_color', params: { clipIds: ['$0.clipId'], lut: { assetId: a.id } } }], { label: `LUT：${a.name}` });
    if (r.ok) selectClips([(r.results[0] as { clipId: string }).clipId]);
  };
  const importLut = () => void pickFiles({ accept: '.cube' }).then(importFiles).then((ids) => { if (ids.length) toast.success(`已导入 ${ids.length} 个 LUT`); });
  return (
    <div className={css.panel}>
      <div className={css.sections}>
        <h3>自定义</h3>
        <div className={css.tiles}><Tile name="自定义调节" hint="在播放头处添加调节片段，作用于下方所有画面" icon={<SlidersHorizontal size={26} strokeWidth={1.4} />} onAdd={addAdjustment} /></div>
        <h3>LUT<Button size="s" variant="ghost" icon={Plus} onClick={importLut}>导入 .cube</Button></h3>
        {luts.length ? <div className={css.tiles}>{luts.map((a) => <Tile key={a.id} name={a.name.replace(/\.cube$/i, '')} hint={`${a.name}\n选中画面后点击添加，或直接拖到片段上`} icon={<Blend size={26} strokeWidth={1.4} />} onAdd={() => applyLut(a)} drag={(e) => beginDrag(e, [{ kind: 'asset', assetId: a.id }], a.name)}
          onMenu={(e) => openContextMenu(e, [{ label: '删除 LUT', icon: Trash2, danger: true, onSelect: () => dispatch('remove_asset', { assetIds: [a.id], force: true }, { label: '删除 LUT' }) }])} />)}</div>
          : <p className={css.note}>导入相机或调色软件生成的 .cube 文件，一键还原风格。</p>}
        <h3>我的预设</h3>
        {presets.length ? <div className={css.tiles}>{presets.map((p) => <Tile key={p.id} name={p.name} hint="点击添加：套用到选中的画面，未选中时新建调节片段" icon={<Star size={24} strokeWidth={1.4} />} onAdd={() => applyPreset(p.name, p.color)}
          onMenu={(e) => openContextMenu(e, [
            { label: '重命名', onSelect: () => void promptDialog('重命名预设', p.name).then((name) => { if (name) prefsStore.setState((s) => ({ colorPresets: s.colorPresets.map((x) => (x.id === p.id ? { ...x, name } : x)) })); }) },
            { label: '删除预设', icon: Trash2, danger: true, onSelect: () => prefsStore.setState((s) => ({ colorPresets: s.colorPresets.filter((x) => x.id !== p.id) })) }])} />)}</div>
          : <p className={css.note}>在右侧「调节」里调好颜色，点「保存预设」，之后所有草稿都能直接套用。</p>}
      </div>
    </div>
  );
}
