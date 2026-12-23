import { EASING_LABELS, call, catalog, ease, findClip, getPropertyMeta, type Easing } from '@opencut/core';
import { Diamond, Trash2 } from 'lucide-react';
import { dispatchAll, useEditor } from '@/store';
import { IconButton } from '@/ui';
import css from './inspector.module.css';

const EASINGS = Object.keys(EASING_LABELS) as (keyof typeof EASING_LABELS)[];
/** 缓动示意图；回弹类会超出 0..1，按实际范围缩放以免画出格 */
const easingPath = (easing: Easing, size = 28, pad = 6): string => {
  const values = Array.from({ length: 41 }, (_, i) => (i === 40 ? 1 : ease(easing, i / 40))), low = Math.min(0, ...values), span = Math.max(1, ...values) - low, room = size - pad * 2;
  return values.map((v, i) => `${i ? 'L' : 'M'}${(pad + (i / 40) * room).toFixed(1)} ${(size - pad - ((v - low) / span) * room).toFixed(1)}`).join('');
};

/** 时间线上选中关键帧时：缓动、删除。支持多选 */
export function KeyframeSection() {
  const selected = useEditor((s) => s.selectedKeyframes), draft = useEditor((s) => s.draft);
  const found = selected.flatMap((k) => { const clip = findClip(draft, k.clipId)?.clip, frame = clip?.keyframes[k.path]?.find((f) => f.timeMs === k.timeMs); return clip && frame ? [{ ...k, clip, frame }] : []; });
  const first = found[0];
  if (!first) return null;
  const byClip = [...new Set(found.map((f) => f.clipId))], same = found.every((f) => JSON.stringify(f.frame.easing) === JSON.stringify(first.frame.easing)) ? first.frame.easing : null;
  const set = (easing: Easing) => dispatchAll(byClip.map((clipId) => call('update_keyframes', { clipId, keyframes: found.filter((f) => f.clipId === clipId).map((f) => ({ path: f.path, timeMs: f.timeMs, easing })) })), { label: '关键帧缓动' });
  return (
    <div className={css.kf} data-testid="keyframe-section">
      <div className={css.kfHead}>
        <Diamond size={12} />{found.length > 1 ? `${found.length} 个关键帧` : `${getPropertyMeta(first.clip, first.path, catalog)?.label ?? ''} · ${(first.timeMs / 1000).toFixed(2)}s`}<span className={css.spacer} />
        <IconButton size="s" icon={Trash2} label="删除关键帧" onClick={() => dispatchAll(found.map((f) => call('remove_keyframes', { clipId: f.clipId, path: f.path, timeMs: f.timeMs })), { label: '删除关键帧' })} />
      </div>
      <div className={css.easings} role="radiogroup" aria-label="缓动">{EASINGS.map((e) => <button key={e} type="button" role="radio" aria-checked={same === e} data-active={same === e || undefined} onClick={() => set(e)}><svg viewBox="0 0 28 28" preserveAspectRatio="xMidYMid meet"><path d={easingPath(e)} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" /></svg>{EASING_LABELS[e]}</button>)}</div>
    </div>
  );
}
