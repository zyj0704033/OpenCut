import type { ResourceKind } from '@opencut/core';
import { Type } from 'lucide-react';
import { useState } from 'react';
import { presentText } from '@/app/insert.ts';
import { dispatch, editorStore, headTime, selectClips } from '@/store';
import { Button, ResourceBrowser, Tabs } from '@/ui';
import { contentThumb } from './content-thumb.tsx';
import css from './content.module.css';

const EFFECT: ResourceKind[] = ['effect'], TRANSITION: ResourceKind[] = ['transition'], FILTER: ResourceKind[] = ['filter'], STICKER: ResourceKind[] = ['sticker'];
export const EffectsPanel = () => <ResourceBrowser kinds={EFFECT} />;
export const TransitionsPanel = () => <ResourceBrowser kinds={TRANSITION} />;
export const FiltersPanel = () => <ResourceBrowser kinds={FILTER} />;
export const StickersPanel = () => <ResourceBrowser kinds={STICKER} thumbnail={contentThumb} minCardWidth={72} />;

function addText(vertical: boolean): void {
  const r = dispatch('add_text', { content: '默认文本', atMs: headTime(), sequenceId: editorStore.getState().sequenceId, ...(vertical ? { style: { direction: 'vertical' } } : {}) });
  if (r.ok) { selectClips([r.result.clipId]); presentText(r.result.clipId); }
}
type TabId = 'textTemplate' | 'textStyle' | 'font';
const TABS: { id: TabId; title: string }[] = [{ id: 'textTemplate', title: '文字模板' }, { id: 'textStyle', title: '花字' }, { id: 'font', title: '字体' }];
const KINDS: Record<TabId, ResourceKind[]> = { textTemplate: ['textTemplate'], textStyle: ['textStyle'], font: ['font'] };
export function TextPanel() {
  const [tab, setTab] = useState<TabId>('textTemplate');
  return (
    <div className={css.panel}>
      <div className={css.head} style={{ paddingTop: 10, paddingBottom: 4 }}><Button icon={Type} onClick={() => addText(false)}>默认文本</Button><Button onClick={() => addText(true)}>竖排文本</Button></div>
      <Tabs<TabId> value={tab} tabs={TABS} onChange={setTab} />
      <ResourceBrowser key={tab} kinds={KINDS[tab]} thumbnail={contentThumb} minCardWidth={tab === 'textTemplate' ? 104 : 72} />
    </div>
  );
}
