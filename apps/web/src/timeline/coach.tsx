import type { HistoryEntry } from '@opencut/core';
import { useEffect, useState, type ReactNode } from 'react';
import { getAction } from '@/app/registry.ts';
import { formatKeys } from '@/app/shortcuts.ts';
import { editorStore, useEditor } from '@/store';
import { prefs } from './view.ts';
import css from './timeline.module.css';

const Key = ({ action, last }: { action: string; last?: boolean }) => <kbd>{formatKeys(getAction(action)!.keys!.at(last ? -1 : 0)!)}</kbd>;
const did = (names: readonly string[]) => (e: HistoryEntry) => e.origin === 'user' && e.commands.some((c) => names.includes(c.name));
interface Step { text: ReactNode; /** 要点的按钮 */ target?: string; done?(entry: HistoryEntry): boolean }
/** 第一次剪辑的三步。每步由用户真正做到才前进 */
const STEPS: Step[] = [
  { text: <>点标尺选好位置，按 <Key action="timeline.split" /> 剪一刀</>, target: '[role=toolbar] [data-action="timeline.split"]', done: did(['split_clips']) },
  { text: <>点选不要的那段，按 <Key action="edit.delete" last /> 删掉，后面会自动接上</>, target: '[role=toolbar] [data-action="edit.delete"]', done: did(['delete_clips', 'trim_clip']) },
  { text: <>第一刀完成！左上角可加文字、音乐和转场，满意后点右上角「导出」</> },
];

/** 新手提示：放在工具栏空处，不遮挡、不打断。跳过或走完后不再出现 */
export function Coach() {
  const index = prefs((s) => s.coach), hasClips = useEditor((s) => s.draft.tracks.some((t) => t.clips.length > 0));
  // 只在从空白开始、内容还很少的草稿里出现；示例和模板不需要
  const fresh = useEditor((s) => s.history.entries.length > 0 && s.draft.tracks.reduce((n, t) => n + t.clips.length, 0) <= 6);
  const step = index === null ? undefined : STEPS[index], show = Boolean(step) && hasClips && fresh;
  useEffect(() => {
    if (!show) return undefined;
    let seen = editorStore.getState().history.entries.at(-1)?.id ?? 0;
    return editorStore.subscribe((s) => {
      const last = s.history.entries.at(-1), now = prefs.getState().coach;
      if (!last || last.id <= seen || now === null) return;
      seen = last.id;
      if (STEPS[now]?.done?.(last)) prefs.setState({ coach: now + 1 });
    });
  }, [show]);
  if (!show) return null;
  const end = () => prefs.setState({ coach: null });
  return (
    <div className={css.coach} role="status" data-testid="coach">
      <i aria-label={`第 ${index! + 1} 步，共 ${STEPS.length} 步`}>{STEPS.map((_, i) => <b key={i} data-on={i <= index! || undefined} />)}</i>
      <span>{step!.text}</span>
      <button type="button" onClick={end}>{step!.done ? '跳过' : '知道了'}</button>
      {step!.target && <Ring key={index} selector={step!.target} />}
    </div>
  );
}
/** 圈出要点的按钮 */
function Ring({ selector }: { selector: string }) {
  const [box, setBox] = useState<DOMRect | null>(null);
  useEffect(() => {
    const place = () => setBox(document.querySelector(selector)?.getBoundingClientRect() ?? null);
    place();
    const observer = new ResizeObserver(place);
    observer.observe(document.querySelector('[role=toolbar]')!); observer.observe(document.body);
    return () => observer.disconnect();
  }, [selector]);
  return box && <span className={css.coachTarget} style={{ left: box.left, top: box.top, width: box.width, height: box.height }} />;
}
