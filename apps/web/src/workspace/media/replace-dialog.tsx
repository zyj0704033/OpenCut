import type { Asset, Clip } from '@opencut/core';
import { Plus } from 'lucide-react';
import { importFiles, pickFiles } from '@/app/import.ts';
import { dispatch, editorStore, selectClips, useEditor } from '@/store';
import { Button, Dialog, Empty, openDialog } from '@/ui';
import { formatDuration } from '../lib/export-plan.ts';
import { AssetThumb } from './asset-thumb.tsx';
import css from './media.module.css';

const kindsFor = (clip: Clip): Asset['type'][] | null => (clip.type === 'video' || clip.type === 'image' ? ['video', 'image'] : clip.type === 'audio' ? ['audio'] : null);
export const canReplace = (clip: Clip | undefined): boolean => clip !== undefined && kindsFor(clip) !== null;

/** 换掉片段的素材，位置、时长、动画、关键帧和效果都保留 */
function ReplaceDialog({ clip, onClose }: { clip: Clip; onClose(): void }) {
  const kinds = kindsFor(clip)!, sound = kinds[0] === 'audio', assets = useEditor((s) => s.draft.assets);
  const list = Object.values(assets).filter((a) => kinds.includes(a.type) && a.folder !== '模板占位' && a.source.kind !== 'resource').sort((a, b) => b.addedAtMs - a.addedAtMs);
  const use = (assetId: string) => { if (dispatch('replace_clip_asset', { clipId: clip.id, assetId }, { label: '替换片段' }).ok) { selectClips([clip.id]); onClose(); } };
  const upload = async () => { const [id] = await importFiles(await pickFiles({ accept: sound ? 'audio/*' : 'video/*,image/*,.mkv,.mov', multiple: false })); if (id && kinds.includes(editorStore.getState().draft.assets[id]!.type)) use(id); };
  return (
    <Dialog title="替换片段" width={620} onClose={onClose} footer={<><span className={css.replaceNote}>位置、时长、动画和效果保持不变；素材不够长时片段会缩短</span><Button icon={Plus} variant="primary" onClick={() => void upload()}>从电脑选择</Button></>}>
      {list.length ? <div className={css.replaceGrid} role="listbox" aria-label="可用素材">
        {list.map((a) => <button key={a.id} type="button" role="option" aria-selected={'assetId' in clip && clip.assetId === a.id} title={a.name} onClick={() => use(a.id)}><span className={css.thumb}><AssetThumb asset={a} />{a.durationMs > 0 && <span className={css.duration}>{formatDuration(a.durationMs)}</span>}</span><span>{a.name}</span></button>)}
      </div> : <Empty>媒体面板里还没有{sound ? '音频' : '视频或图片'}，从电脑选择一个</Empty>}
    </Dialog>
  );
}
export function openReplace(clip: Clip): void { openDialog((close) => <ReplaceDialog clip={clip} onClose={close} />); }
