import { Plus } from 'lucide-react';
import { importFiles, importStore, pickFiles } from '@/app/import.ts';
import { insertItems } from '@/app/insert.ts';
import { clearSelection, editorStore, useEditor } from '@/store';
import { Button, Spinner } from '@/ui';
import css from './timeline.module.css';

/** 可直接放上时间线的本地素材，按导入顺序 */
export const usableAssets = (assets = editorStore.getState().draft.assets): string[] =>
  Object.values(assets).filter((a) => ['video', 'image', 'audio'].includes(a.type) && a.source.kind !== 'resource').map((a) => a.id);
/** 全部放上时间线。之后不留选中，这样按分割只会切主轨，不会连音乐一起切断 */
export const addAll = (): void => { if (insertItems(usableAssets().map((assetId) => ({ kind: 'asset', assetId })), { atMs: 0 })?.ok) clearSelection(); };
export const importHere = (): void => { void pickFiles().then(importFiles); };

/** 空时间线的主轨：告诉用户下一步，并可直接完成它 */
export function EmptyLane() {
  const count = useEditor((s) => usableAssets(s.draft.assets).length), busy = importStore((s) => s.tasks.length > 0);
  return (
    <div className={css.empty} data-no-menu data-testid="empty-lane">
      {busy ? <><Spinner />正在导入素材</>
        : count ? <>把素材拖到这里，或<Button size="s" icon={Plus} variant="primary" onPointerDown={(e) => e.stopPropagation()} onClick={addAll}>{count > 1 ? `按顺序添加全部 ${count} 个素材` : '添加到时间线'}</Button></>
          : <>把视频、图片或音频拖到这里，或<Button size="s" icon={Plus} onPointerDown={(e) => e.stopPropagation()} onClick={importHere}>导入素材</Button></>}
    </div>
  );
}
