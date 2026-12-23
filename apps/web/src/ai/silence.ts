import { call, clipEnd, findClip, sourceToClipTime } from '@opencut/core';
import { dispatchAll, editorStore, selectedClips } from '@/store';
import { services } from '@/app/services.ts';
import { toast } from '@/ui';

export interface Span { startMs: number; endMs: number }
/** 按短时能量找静音段：门限取整体响度的相对值，保留前后余量避免切掉气口 */
export function findSilences(samples: Float32Array, sampleRate: number, { minMs = 500, padMs = 120 } = {}): Span[] {
  const size = Math.round(sampleRate * 0.02), levels: number[] = [];
  for (let at = 0; at < samples.length; at += size) { let sum = 0; const end = Math.min(samples.length, at + size); for (let i = at; i < end; i++) sum += samples[i]! ** 2; levels.push(Math.sqrt(sum / (end - at))); }
  const loud = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.9)] ?? 0, gate = Math.max(0.003, loud * 0.08);
  const out: Span[] = [];
  for (let i = 0; i < levels.length; i++) {
    if (levels[i]! >= gate) continue;
    let j = i; while (j < levels.length && levels[j]! < gate) j++;
    const startMs = i * 20 + (i ? padMs : 0), endMs = j * 20 - (j < levels.length ? padMs : 0);
    if (endMs - startMs >= minMs) out.push({ startMs, endMs });
    i = j;
  }
  return out;
}
export async function removeSilence(): Promise<void> {
  const [clip] = selectedClips();
  if (clip?.type !== 'video' && clip?.type !== 'audio') return;
  const { draft, sequenceId } = editorStore.getState(), asset = draft.assets[clip.assetId]!;
  const pcm = await services().media.decodeAudio(asset, { sampleRate: 16000, mono: true });
  if (!pcm) { toast.info('该片段没有声音'); return; }
  const ranges = findSilences(pcm.channels[0]!, pcm.sampleRate).map(({ startMs, endMs }) => {
    const [a, b] = [startMs, endMs].map((ms) => clip.startMs + sourceToClipTime(clip, ms)).sort((x, y) => x - y) as [number, number];
    return { startMs: Math.round(Math.max(clip.startMs, a)), endMs: Math.round(Math.min(clipEnd(clip), b)) };
  }).filter((r) => r.endMs - r.startMs > 100);
  if (!ranges.length) { toast.info('没有找到明显的静音段'); return; }
  // 独立的音频（如旁白）只剪它所在的轨道；视频则连同字幕、贴纸一起剪
  const only = clip.type === 'audio' && !clip.linkId ? { trackIds: [findClip(draft, clip.id)!.track.id] } : {};
  const r = dispatchAll([call('delete_ranges', { ranges, sequenceId, ...only })], { label: '智能去静音' });
  if (r.ok) toast.success(`已删除 ${ranges.length} 段静音，共 ${(ranges.reduce((n, x) => n + x.endMs - x.startMs, 0) / 1000).toFixed(1)} 秒`);
}
