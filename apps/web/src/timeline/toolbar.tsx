import { ChevronsLeftRight, ZoomIn, ZoomOut } from 'lucide-react';
import { Fragment, memo } from 'react';
import { actionsFor, getAction, runAction } from '@/app/registry.ts';
import { formatKeys } from '@/app/shortcuts.ts';
import type { ActionDef } from '@/contracts';
import { headTime, useEditor, usePlayback, useUi, timelineDuration } from '@/store';
import { IconButton, Slider } from '@/ui';
import { Coach } from './coach.tsx';
import { HEAD_W, zoomRange } from './geometry.ts';
import { prefs, view, zoomTo } from './view.ts';
import css from './timeline.module.css';

/** 固定排布的按钮；其他区域登记到 timelineToolbar 的动作排在其后 */
const TOOLS = ['timeline.select', 'timeline.blade'], EDIT = ['edit.undo', 'edit.redo'], CLIP = ['timeline.split', 'timeline.trimLeft', 'timeline.trimRight', 'edit.delete'], MORE = ['timeline.marker', 'timeline.freeze', 'timeline.reverse', 'workspace.crop', 'player.mirror', 'player.turn'];
const TOGGLES = ['timeline.magnet', 'timeline.snap', 'timeline.linkage', 'timeline.previewAxis'];

function ActionButton({ action }: { action: ActionDef }) {
  const checked = action.checked?.();
  return <IconButton icon={action.icon!} label={action.title} keys={action.keys?.[0] && formatKeys(action.keys[0])} active={checked} disabled={action.enabled?.() === false} data-action={action.id} onClick={() => { runAction(action.id); }} />;
}
const buttons = (ids: readonly string[]) => ids.map((id) => getAction(id)).filter((a) => a !== undefined && a.icon !== undefined).map((a) => <ActionButton key={a!.id} action={a!} />);

export const Toolbar = memo(function Toolbar() {
  // 动作的可用状态取决于这些数据；播放中每帧变化的时间只在落入不同片段时才需要更新，因此按剪切区间取样
  useEditor((s) => s.committed); useEditor((s) => s.selectedClipIds); useEditor((s) => s.selectedTransition); useEditor((s) => s.selectedKeyframes); useEditor((s) => s.history); useEditor((s) => s.held); useEditor((s) => s.sequenceId);
  usePlayback((s) => (s.playing ? Math.floor(s.timeMs / 500) : headTime(s)));
  useUi((s) => s.snapping); prefs(); view((s) => s.tool);
  const fixed = new Set([...TOOLS, ...EDIT, ...CLIP, ...MORE, ...TOGGLES]), extra = actionsFor('timelineToolbar').filter((a) => !fixed.has(a.id) && a.icon);
  const left = [TOOLS, EDIT, CLIP, MORE];
  return (
    <div className={css.toolbar} role="toolbar" aria-label="时间线工具栏">
      {left.map((ids, i) => <Fragment key={i}>{i > 0 && <i className={css.gap} />}{buttons(ids)}</Fragment>)}
      {extra.length > 0 && <><i className={css.gap} />{extra.map((a) => <ActionButton key={a.id} action={a} />)}</>}
      <span className={css.spacer} />
      <Coach />
      <span className={css.spacer} />
      {buttons(TOGGLES)}
      <i className={css.gap} />
      <Zoom />
    </div>
  );
});

function Zoom() {
  const px = useUi((s) => s.pxPerSecond), durationMs = useEditor(timelineDuration), width = view((s) => s.viewWidth) - HEAD_W, { min, max } = zoomRange(durationMs, width);
  const scale = { toPosition: (v: number) => Math.log(v / min) / Math.log(max / min), toValue: (p: number) => min * (max / min) ** p };
  const keysOf = (id: string) => { const k = getAction(id)?.keys?.[0]; return k ? formatKeys(k) : undefined; };
  return (
    <div className={css.zoom}>
      <IconButton icon={ZoomOut} label="缩小时间线" keys={keysOf('timeline.zoomOut')} onClick={() => runAction('timeline.zoomOut')} />
      <Slider label="时间线缩放" value={Math.min(max, Math.max(min, px))} min={min} max={max} step={0.001} scale={scale} onPreview={(v) => zoomTo(v)} onCommit={(v) => zoomTo(v)} />
      <IconButton icon={ZoomIn} label="放大时间线" keys={keysOf('timeline.zoomIn')} onClick={() => runAction('timeline.zoomIn')} />
      <IconButton icon={ChevronsLeftRight} label="缩放到全部内容" keys={keysOf('timeline.fit')} onClick={() => runAction('timeline.fit')} />
    </div>
  );
}
