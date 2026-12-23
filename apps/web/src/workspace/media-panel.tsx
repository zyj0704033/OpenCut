import type { Asset } from '@opencut/core';
import { AudioLines, Plus } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { beginDrag, insertItems } from '@/app/insert.ts';
import { importFiles, importStore, pickFiles } from '@/app/import.ts';
import { services } from '@/app/services.ts';
import { setMonitor, useEditor } from '@/store';
import { Button, Empty, Progress } from '@/ui';
import css from './workspace.module.css';

function Thumb({ asset }: { asset: Asset }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => { void services().media.getThumbnail(asset, Math.min(1000, asset.durationMs / 2), 160).then((i) => { const c = ref.current; if (c && i) { c.width = i.width; c.height = i.height; c.getContext('2d')!.drawImage(i, 0, 0); } }); }, [asset]);
  return <div className={css.thumb}>{asset.type === 'video' || asset.type === 'image' ? <canvas ref={ref} /> : <AudioLines size={24} />}</div>;
}
export function MediaPanel() {
  const assets = useEditor((s) => s.draft.assets), tasks = importStore((s) => s.tasks);
  const list = Object.values(assets);
  return (
    <div className={css.media} data-testid="media-panel" onDrop={(e) => { e.preventDefault(); e.stopPropagation(); void importFiles([...e.dataTransfer.files]); }}>
      <div style={{ padding: 12 }}><Button block icon={Plus} onClick={() => void pickFiles().then(importFiles)}>导入素材</Button></div>
      {tasks.map((t) => <div key={t.id} style={{ padding: '0 12px 8px' }}>{t.name}<Progress value={t.ratio} /></div>)}
      {!list.length && !tasks.length ? <Empty>把视频、图片、音频拖到这里</Empty> : (
        <div className={css.mediaGrid}>{list.map((a) => (
          <div key={a.id} className={css.asset} data-asset={a.id} draggable onDragStart={(e) => beginDrag(e, [{ kind: 'asset', assetId: a.id }], a.name)} onClick={() => setMonitor({ kind: 'asset', assetId: a.id })} onDoubleClick={() => insertItems([{ kind: 'asset', assetId: a.id }])}><Thumb asset={a} /><p>{a.name}</p></div>
        ))}</div>
      )}
    </div>
  );
}
