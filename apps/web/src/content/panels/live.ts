import { call, type RawCall, type TextClip, type TextRun, type TextStylePatch } from '@opencut/core';
import { cancelPreview, commitPreview, dispatchAll, preview } from '@/store';

type Calls = readonly RawCall[];
let frame = 0, queued: (() => Calls) | null = null, active = false;
const drop = () => { if (frame) cancelAnimationFrame(frame); frame = 0; queued = null; };
/** 滑杆拖动：每帧最多预览一次，松手合成一步历史 */
export function live<T>(build: (v: T) => Calls, label: string): { onPreview(v: T): void; onCommit(v: T): void } {
  return {
    onPreview(v) { queued = () => build(v); frame ||= requestAnimationFrame(() => { frame = 0; const f = queued; queued = null; if (f) { active = true; preview(f()); } }); },
    onCommit(v) { drop(); active = false; if (preview(build(v)).ok) commitPreview({ label }); else { cancelPreview(); dispatchAll(build(v), { label }); } },
  };
}
/** 面板卸载时放弃没有提交的预览 */
export function abandonLive(): void { drop(); if (active) { active = false; cancelPreview(); } }

export interface StyleTarget { clips: readonly TextClip[]; /** 应用到整组字幕 */ groupId: string | null; range: { start: number; end: number } | null }
const RANGED = new Set(['fontId', 'fontSize', 'color', 'gradient', 'bold', 'italic', 'underline', 'strikethrough', 'strokes']);
/** 选中部分文字时只改这一段；只能整体生效的属性仍改全部 */
export function styleCalls(target: StyleTarget, style: TextStylePatch, presetId?: string): RawCall[] {
  const where = target.groupId ? { captionGroupId: target.groupId } : { clipIds: target.clips.map((c) => c.id) }, ranged = target.range && !target.groupId && !presetId && Object.keys(style).every((k) => RANGED.has(k));
  return [call('set_text_style', { ...where, style, ...(presetId ? { presetId } : {}), ...(ranged ? { range: target.range! } : {}) })];
}
export const runAt = (runs: readonly TextRun[], at: number): TextRun['style'] | undefined => runs.find((r) => r.start <= at && r.end > at)?.style;
