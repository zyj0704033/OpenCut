import type { ResourceCatalog } from './catalog/catalog.ts';
import { ROOT, isPictureClip, isTimedClip, isVisualClip, type Clip, type Draft } from './schema/index.ts';
import { describeGraphic, graphicOf, graphicTimings, realignGraphic } from './graphic.ts';
import { motionEnd } from './motion.ts';
import { BEAUTY_LABELS } from './properties.ts';
import { getSequence } from './scene.ts';
import { averageRate, clipEnd, sequenceDuration } from './time.ts';
import { TRACK_LABELS } from './commands/context.ts';

export interface SummaryOptions {
  sequenceId?: string;
  /** 只列出与该时间段相交的片段 */
  fromMs?: number; toMs?: number;
  /** 每条轨道最多列出的片段数，超出部分折叠 */
  maxClipsPerTrack?: number;
  includeAssets?: boolean;
  /** 附上素材描述与逐字稿 */
  includeTranscript?: boolean;
  catalog?: ResourceCatalog;
}

const round = (n: number) => String(Math.round(n * 100) / 100);
const quote = (s: string, max = 40) => `"${s.replace(/\s+/g, ' ').slice(0, max)}${s.length > max ? '…' : ''}"`;

function traits(clip: Clip, label: (id: string) => string): string[] {
  const out: string[] = [];
  if (clip.disabled) out.push('停用');
  if (isTimedClip(clip)) {
    if (!(clip.type === 'video' && clip.freezeMs !== null)) {
      const { startMs, durationMs } = clip.source;
      out.push(`源${startMs}-${startMs + durationMs}`);
      if (clip.speed.mode === 'curve') out.push(`曲线变速≈${round(averageRate(clip))}x`);
      else if (clip.speed.rate !== 1) out.push(`${round(clip.speed.rate)}x`);
    }
    if (clip.reversed) out.push('倒放');
    const a = clip.audio;
    if (a.muted) out.push('静音'); else if (a.volume !== 1) out.push(`音量${round(a.volume)}`);
    if (a.fadeInMs) out.push(`淡入${a.fadeInMs}`);
    if (a.fadeOutMs) out.push(`淡出${a.fadeOutMs}`);
    if (a.pitch) out.push(`变调${round(a.pitch)}`);
    if (a.voiceEffect) out.push(label(a.voiceEffect.resourceId));
    if (a.denoise) out.push('降噪');
  }
  if (clip.type === 'video') { if (clip.freezeMs !== null) out.push(`定格@${clip.freezeMs}`); if (clip.audioDetached) out.push('音频已分离'); }
  if (isVisualClip(clip)) {
    const { x, y, scale, rotation } = clip.transform;
    if (x || y) out.push(`位置(${round(x)},${round(y)})`);
    if (scale !== 1) out.push(`缩放${round(scale)}`);
    if (rotation) out.push(`旋转${round(rotation)}°`);
    if (clip.opacity !== 1) out.push(`不透明${round(clip.opacity)}`);
    if (clip.blendMode !== 'normal') out.push(`混合${clip.blendMode}`);
    if (clip.follow) out.push(`跟随:${clip.follow.motionId}`);
    for (const [slot, name] of [['in', '入场'], ['out', '出场'], ['loop', '循环']] as const) { const a = clip.animations[slot]; if (a) out.push(`${name}:${label(a.resourceId)}`); }
  }
  if (isPictureClip(clip)) {
    const c = clip.crop;
    if (c.left || c.top || c.right || c.bottom || c.angle) out.push('已裁切');
    if (clip.filter) out.push(`滤镜:${label(clip.filter.resourceId)}`);
    if (clip.color) out.push('已调色');
    if (clip.masks.length) out.push(`蒙版:${clip.masks.map((m, i) => `${i ? { add: '+', subtract: '-', intersect: '∩', exclude: '⊕' }[m.mode] : m.mode === 'subtract' ? '-' : ''}${label(m.resourceId)}(${m.id}${m.enabled ? '' : ' 停用'}${m.follow ? ` 跟随${m.follow.motionId}` : ''})`).join('')}`);
    if (clip.chromaKey) out.push('绿幕抠图');
    if (clip.cutout) out.push('智能抠像');
    if ('beauty' in clip && clip.beauty) { const on = Object.entries(clip.beauty).filter(([, v]) => v !== 0); if (on.length) out.push(`美颜:${on.map(([k, v]) => `${BEAUTY_LABELS[k as keyof typeof BEAUTY_LABELS]}${round(v)}`).join('/')}`); }
    if (clip.type === 'video' && clip.stabilize) out.push(`防抖${round(clip.stabilize.strength)}`);
    for (const fx of clip.effects) out.push(`特效:${label(fx.resourceId)}(${fx.id})`);
  }
  const animated = Object.keys(clip.keyframes);
  if (animated.length) out.push(`关键帧:${animated.join('+')}`);
  if (clip.linkId) out.push(clip.linkId);
  if (clip.groupId) out.push(clip.groupId);
  return out;
}

function headline(clip: Clip, draft: Draft, label: (id: string) => string): string {
  switch (clip.type) {
    case 'video': case 'image': case 'audio': return `${clip.type}${graphicOf(draft, clip) ? '(动效)' : ''} ${clip.assetId} ${quote(clip.name || (draft.assets[clip.assetId]?.name ?? '丢失素材'), 24)}`;
    case 'compound': return `compound ${clip.compoundId} ${quote(clip.name, 24)}`;
    case 'text': return `${clip.caption ? `caption(${clip.caption.groupId})` : 'text'} ${quote(clip.text.template ? clip.text.template.slots.join(' / ') : clip.text.content)}`;
    case 'sticker': case 'effect': return `${clip.type} ${label(clip.resourceId)}`;
    case 'filter': return `filter ${label(clip.resourceId)} ${round(clip.intensity)}`;
    case 'adjustment': return 'adjustment';
  }
}

/** 紧凑的文本时间线，供模型理解草稿。时间一律为毫秒，可直接用于命令参数。 */
export function summarizeDraft(draft: Draft, options: SummaryOptions = {}): string {
  const { sequenceId = ROOT, fromMs = 0, toMs = Infinity, maxClipsPerTrack = 60, includeAssets = true, includeTranscript = false } = options;
  const sequence = getSequence(draft, sequenceId);
  if (!sequence) return `时间线 ${sequenceId} 不存在`;
  const label = (id: string) => { const r = options.catalog?.get(id); return r ? `${id}(${r.name})` : id; };
  const { canvas, settings } = draft;
  const lines = [
    `# ${draft.name}${sequenceId === ROOT ? '' : ` / 复合片段 ${sequenceId}`}`,
    `画布 ${canvas.width}x${canvas.height} (${canvas.ratio}) ${canvas.fps}fps 背景:${canvas.background.type === 'color' ? canvas.background.color : canvas.background.type} | 总长 ${sequenceDuration(sequence)}ms | 主轨磁吸${settings.mainMagnetic ? '开' : '关'} 联动${settings.linkage ? '开' : '关'}`,
    '## 轨道（上层在前；时间为 起-止 ms）',
  ];
  for (const track of [...sequence.tracks].reverse()) {
    const flags = [track.main && '主轨', track.locked && '锁定', track.hidden && '隐藏', track.muted && '静音'].filter(Boolean).join(' ');
    const clips = track.clips.filter((c) => clipEnd(c) > fromMs && c.startMs < toMs);
    lines.push(`[${track.id}] ${TRACK_LABELS[track.type]}${track.name ? ` ${quote(track.name)}` : ''}${flags ? ` (${flags})` : ''}${track.clips.length ? '' : ' 空'}`);
    let previousEnd = track.main ? 0 : null;
    clips.slice(0, maxClipsPerTrack).forEach((clip, i) => {
      if (track.main && previousEnd !== null && clip.startMs > previousEnd && (i > 0 || fromMs === 0)) lines.push(`  (空隙 ${previousEnd}-${clip.startMs})`);
      const extra = traits(clip, label);
      lines.push(`  ${clip.id} ${clip.startMs}-${clipEnd(clip)} ${headline(clip, draft, label)}${extra.length ? ` | ${extra.join(' ')}` : ''}`);
      if (isPictureClip(clip) && clip.transition) lines.push(`  ↳ 转场 ${label(clip.transition.resourceId)} ${clip.transition.durationMs}ms${clip.transition.audioCrossfade ? '' : ' 原声直切'}`);
      const graphic = graphicOf(draft, clip);
      if (graphic) {
        const spoken = graphicTimings(draft, sequenceId, clip).filter((t) => t.spokenMs !== undefined).map((t) => `${t.key} 对应「${t.text}」${t.spokenMs === null ? '（已剪掉）' : `，在 ${t.spokenMs}`}`);
        lines.push(`  ↳ 动效参数 ${describeGraphic(graphic)}${spoken.length ? ` | ${spoken.join('；')}` : ''}${realignGraphic(draft, sequenceId, clip) ? ' | 与口播已错位，需重新对齐' : ''}`);
      }
      previousEnd = clipEnd(clip);
    });
    if (clips.length > maxClipsPerTrack) lines.push(`  … 另有 ${clips.length - maxClipsPerTrack} 个片段，用 fromMs/toMs 查看`);
  }
  if (sequence.markers.length) lines.push('## 标记', ...sequence.markers.map((m) => `  ${m.id} ${m.timeMs}${m.durationMs ? `-${m.timeMs + m.durationMs}` : ''} ${m.name || m.note}`.trimEnd()));
  // 只列目标是谁、在哪段素材里，轨迹数据用 list_motions 按需查看
  const targets = Object.values(draft.motions).filter((m) => m.kind === 'object');
  if (targets.length) lines.push('## 跟踪目标', ...targets.map((m) => `  ${m.id} ${quote(m.name || '未命名')} 素材 ${m.assetId} 源${Math.round(m.startMs)}-${Math.round(motionEnd(m))}`));
  if (includeAssets) {
    lines.push('## 素材');
    const assets = Object.values(draft.assets);
    if (!assets.length) lines.push('  （无）');
    for (const a of assets) {
      const facts = [a.graphic ? 'video(动效)' : a.type, a.durationMs ? `${a.durationMs}ms` : '', a.width ? `${a.width}x${a.height}` : '', a.type === 'video' && !a.graphic ? (a.hasAudio ? '有声' : '无声') : '', a.analysis?.bpm ? `${round(a.analysis.bpm)}BPM ${a.analysis.beatsMs?.length ?? 0}拍` : ''].filter(Boolean).join(' ');
      lines.push(`  ${a.id} ${quote(a.name, 40)} ${facts}${a.analysis?.description ? ` — ${a.analysis.description}` : ''}`);
      if (includeTranscript && a.analysis?.transcript) for (const s of a.analysis.transcript) lines.push(`    ${s.startMs}-${s.endMs} ${s.text}`);
      if (includeTranscript && a.analysis?.shots) for (const s of a.analysis.shots) if (s.description) lines.push(`    镜头 ${s.startMs}-${s.endMs} ${s.description}`);
    }
  }
  return lines.join('\n');
}
