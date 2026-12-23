import { findClip, isPictureClip, isTimedClip, isVisualClip, type Clip } from '@opencut/core';
import { useState } from 'react';
import { dispatch, editorStore, selectedClips } from '@/store';
import { Button, Checkbox, Dialog, openDialog } from '@/ui';
import css from './timeline.module.css';

const GROUPS = [
  { id: 'transform', label: '位置大小', on: isVisualClip }, { id: 'crop', label: '裁剪', on: isPictureClip }, { id: 'blend', label: '不透明度与混合', on: isVisualClip }, { id: 'color', label: '调节', on: (c: Clip) => 'color' in c && c.color !== null },
  { id: 'filter', label: '滤镜', on: (c: Clip) => isPictureClip(c) && c.filter !== null }, { id: 'effects', label: '特效', on: (c: Clip) => isPictureClip(c) && c.effects.length > 0 },
  { id: 'animations', label: '动画', on: (c: Clip) => isVisualClip(c) && Boolean(c.animations.in ?? c.animations.out ?? c.animations.loop) }, { id: 'mask', label: '蒙版', on: (c: Clip) => isPictureClip(c) && c.mask !== null },
  { id: 'chromaKey', label: '色度抠图', on: (c: Clip) => isPictureClip(c) && c.chromaKey !== null }, { id: 'cutout', label: '智能抠像', on: (c: Clip) => isPictureClip(c) && c.cutout !== null },
  { id: 'background', label: '画布背景', on: (c: Clip) => isPictureClip(c) && c.background !== null }, { id: 'textStyle', label: '文字样式', on: (c: Clip) => c.type === 'text' }, { id: 'audio', label: '声音', on: isTimedClip },
] as const;
type GroupId = (typeof GROUPS)[number]['id'];

/** 已复制且仍在草稿中的单个片段，作为属性来源 */
export function sourceForAttributes(): Clip | null {
  const { clipboard, draft } = editorStore.getState(), copied = clipboard?.items.length === 1 ? clipboard.items[0]!.clip : undefined, source = copied && findClip(draft, copied.id)?.clip;
  return source && selectedClips().some((c) => c.id !== source.id) ? source : null;
}
export function pasteAttributes(): void {
  const source = sourceForAttributes();
  if (source) openDialog((close) => <PasteAttributes source={source} targets={selectedClips().filter((c) => c.id !== source.id)} close={close} />);
}
function PasteAttributes({ source, targets, close }: { source: Clip; targets: Clip[]; close(): void }) {
  const groups = GROUPS.filter((g) => g.on(source)), [chosen, setChosen] = useState<GroupId[]>(groups.map((g) => g.id));
  const apply = () => { dispatch('copy_attributes', { fromClipId: source.id, toClipIds: targets.map((c) => c.id), groups: chosen }, { label: '粘贴属性' }); close(); };
  return (
    <Dialog title="粘贴属性" width={360} onClose={close} footer={<><Button onClick={close}>取消</Button><Button variant="primary" disabled={!chosen.length} onClick={apply}>应用到 {targets.length} 个片段</Button></>}>
      <div className={css.checks}>{groups.map((g) => <Checkbox key={g.id} checked={chosen.includes(g.id)} onChange={(v) => setChosen(v ? [...chosen, g.id] : chosen.filter((x) => x !== g.id))}>{g.label}</Checkbox>)}</div>
    </Dialog>
  );
}
