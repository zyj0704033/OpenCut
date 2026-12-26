import { catalog, clipEnd, collectAudio, formatSeconds, getSequence, isPictureClip, isVisualClip, resolveClip, sequenceDuration, summarizeDraft, type Clip, type Draft } from '@opencut/core';

export interface EditorSituation {
  sequenceId: string; headMs: number; selectedClipIds: readonly string[];
  /** 选中的转场，以前一个片段表示 */
  selectedTransition?: string | null;
  lastEdit?: { label: string; byAssistant: boolean } | null;
  /** 播放器正在单独查看的素材 */
  viewingAsset?: string | null;
}
const NAMES: Record<Clip['type'], string> = { video: '视频', image: '图片', audio: '音频', compound: '复合片段', text: '文字', sticker: '贴纸', effect: '特效', filter: '滤镜', adjustment: '调节' };
const title = (draft: Draft, c: Clip): string => {
  const name = c.type === 'text' ? c.text.template?.slots.join(' / ') ?? c.text.content : 'assetId' in c ? c.name || draft.assets[c.assetId]?.name : 'resourceId' in c ? catalog.get(c.resourceId)?.name : c.name;
  return `${c.id}(${NAMES[c.type]}${name ? ` ${name.replace(/\s+/g, ' ').slice(0, 20)}` : ''})`;
};
const n = (v: number) => Math.round(v * 100) / 100;

/** 有人声但还没有逐字稿的素材：提醒模型先识别，而不是凭空猜内容 */
function unheard(draft: Draft, sequenceId: string): string[] {
  const ids = new Set(collectAudio(draft, sequenceId).filter((s) => s.gainAt((s.startMs + s.endMs) / 2) > 0.001).map((s) => s.assetId));
  return [...ids].filter((id) => { const a = draft.assets[id]; return a && a.source.kind !== 'resource' && !a.analysis?.transcript?.length; });
}

/** 随每条用户消息附上的编辑现场：时间线、选中了什么、播放头停在哪、画面上此刻有什么 */
export function describeSituation(draft: Draft, at: EditorSituation): string {
  const sequence = getSequence(draft, at.sequenceId), clips = sequence?.tracks.flatMap((t) => t.clips.map((c) => ({ c, t }))) ?? [];
  const selected = clips.filter(({ c }) => at.selectedClipIds.includes(c.id)), under = clips.filter(({ c, t }) => !t.hidden && !c.disabled && c.startMs <= at.headMs && clipEnd(c) > at.headMs);
  const place = (c: Clip) => {
    if (!isVisualClip(c)) return '';
    const { x, y, scale } = resolveClip(draft, at.sequenceId, c, Math.min(clipEnd(c) - 1, Math.max(c.startMs, at.headMs))).transform;
    return ` 位置(${n(x)},${n(y)}) 缩放${n(scale)}`;
  };
  const silent = unheard(draft, at.sequenceId), beats = clips.filter(({ c }) => c.type === 'audio' && draft.assets[c.assetId]?.analysis?.beatsMs?.length).map(({ c }) => c.id);
  const lines = [
    '<草稿状态>', summarizeDraft(draft, { catalog, sequenceId: at.sequenceId, maxClipsPerTrack: 80 }), '## 编辑现场',
    `草稿编号：${draft.id}`,
    `当前时间线：${at.sequenceId}${at.sequenceId === 'root' ? '' : '（复合片段内部，命令要传 sequenceId）'}；播放头：${Math.round(at.headMs)}ms（${formatSeconds(at.headMs)}），全长 ${sequence ? sequenceDuration(sequence) : 0}ms`,
    `选中：${selected.map(({ c, t }) => `${title(draft, c)} ${c.startMs}-${clipEnd(c)} 轨道 ${t.id}${place(c)}`).join('；') || '无'}`,
    `播放头处从下到上：${under.map(({ c }) => title(draft, c)).join('、') || '空'}`,
    ...(at.selectedTransition ? [`选中的转场：在 ${at.selectedTransition} 之后`] : []),
    ...(at.viewingAsset ? [`播放器正在单独查看素材 ${at.viewingAsset}`] : []),
    ...(silent.length ? [`有声音但还没有逐字稿的素材：${silent.join(', ')}（需要知道说了什么时先用 analyze_assets 识别）`] : []),
    ...(beats.length ? [`自带节拍、可直接用 set_beats 取得拍点的音乐：${beats.join(', ')}`] : []),
    ...(at.lastEdit ? [`最近一次操作：${at.lastEdit.label}（${at.lastEdit.byAssistant ? '助手' : '用户'}）`] : []),
    '</草稿状态>',
  ];
  return lines.join('\n');
}
/** 时间线上是否有画面，值得附上一帧 */
export const hasPicture = (draft: Draft, sequenceId: string): boolean => getSequence(draft, sequenceId)?.tracks.some((t) => !t.hidden && t.clips.some((c) => isPictureClip(c) || c.type === 'text')) ?? false;
