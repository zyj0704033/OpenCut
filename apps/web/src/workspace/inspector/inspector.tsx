import { CLIP_LABELS, getSequence } from '@opencut/core';
import { SlidersHorizontal } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { getInspectorTabs } from '@/app/registry.ts';
import { uiStore, useEditor, useSelectedClips, useUi } from '@/store';
import { Empty, Tabs } from '@/ui';
import { AssetInspector, DraftInspector } from './draft.tsx';
import { KeyframeSection } from './keyframes.tsx';
import { TransitionInspector } from './transition.tsx';
import css from './inspector.module.css';

export function Inspector() {
  const clips = useSelectedClips(), active = useUi((s) => s.inspectorTab), transition = useEditor((s) => s.selectedTransition), tabs = getInspectorTabs(clips);
  const asset = useEditor((s) => (s.monitor.kind === 'asset' ? s.draft.assets[s.monitor.assetId] : undefined));
  const locked = useEditor((s) => clips.length > 0 && (getSequence(s.draft, s.sequenceId)?.tracks.some((t) => t.locked && t.clips.some((c) => c.id === clips[0]!.id)) ?? false));
  const current = tabs.find((t) => t.id === active) ?? tabs[0], scroll = useRef<HTMLDivElement>(null), kinds = [...new Set(clips.map((c) => c.type))];
  // 同类片段之间切换时保留滚动位置，便于逐个调同一项
  const kind = kinds.join();
  useEffect(() => { scroll.current?.scrollTo({ top: 0 }); }, [kind, current?.id]);
  if (!clips.length) {
    if (transition) return <><Head title="转场" /><div className={css.scroll}><TransitionInspector key={transition} clipId={transition} /></div></>;
    if (asset) return <><Head title="素材" /><div className={css.scroll}><AssetInspector key={asset.id} asset={asset} /></div></>;
    return <><Head title="草稿" /><div className={css.scroll}><DraftInspector /></div></>;
  }
  if (!current) return <Empty icon={SlidersHorizontal}>{clips.length > 1 ? '选中的内容没有可以一起调整的参数' : '该片段没有可调参数'}</Empty>;
  return (
    <>
      <Tabs value={current.id} tabs={tabs} onChange={(id) => uiStore.getState().set({ inspectorTab: id })} />
      {locked && <div className={css.multi}>轨道已锁定，解锁后才能修改</div>}
      {clips.length > 1 && <div className={css.multi}>已选中 <b>{clips.length}</b> 个{kinds.length === 1 ? CLIP_LABELS[kinds[0]!] : ''}片段，修改会同时生效</div>}
      <div ref={scroll} className={css.scroll} data-testid="inspector-body"><KeyframeSection /><current.component key={`${current.id}-${clips.map((c) => c.id).join()}`} clips={clips} /></div>
    </>
  );
}
const Head = ({ title }: { title: string }) => <Tabs value="only" tabs={[{ id: 'only', title }]} onChange={() => undefined} />;
