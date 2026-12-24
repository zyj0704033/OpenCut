import { catalog, clipEnd, findClip, sequenceDuration, getSequence, type Clip, type Draft, type DraftChange } from '@opencut/core';

export type ReviewGroup = 'cut' | 'picture' | 'text' | 'sound' | 'other';
export interface ReviewItem {
  group: ReviewGroup; kind: DraftChange['kind']; text: string;
  /** 点击后定位到方案中的哪一刻；已删除的内容没有 */
  timeMs: number | null; clipId: string | null;
}
export interface Review {
  before: { durationMs: number; clips: number }; after: { durationMs: number; clips: number };
  items: ReviewItem[];
  /** 最能看出变化的几个时刻，用来截图 */
  moments: number[];
}
export const GROUP_LABELS: Record<ReviewGroup, string> = { cut: '剪辑', picture: '画面', text: '文字', sound: '声音', other: '其他' };

const nameOf = (draft: Draft, c: Clip): string => (c.type === 'text' ? c.text.template?.slots.join(' / ') ?? c.text.content : 'assetId' in c ? c.name || (draft.assets[c.assetId]?.name ?? '') : 'resourceId' in c ? catalog.get(c.resourceId)?.name ?? '' : c.name).replace(/\s+/g, ' ').trim();
const short = (s: string, n = 14) => (s.length > n ? `${s.slice(0, n)}…` : s);
const label = (id: string) => catalog.get(id)?.name ?? id;

/** 一个片段前后有哪些不同，用人话说 */
function describe(before: Clip, after: Clip): { group: ReviewGroup; text: string }[] {
  const out: { group: ReviewGroup; text: string }[] = [], add = (group: ReviewGroup, text: string) => out.push({ group, text }), a = before as unknown as Record<string, unknown>, b = after as unknown as Record<string, unknown>, differs = (k: string) => a[k] !== b[k] && JSON.stringify(a[k]) !== JSON.stringify(b[k]);
  const res = (v: unknown) => label((v as { resourceId: string }).resourceId);
  if (differs('filter')) add('picture', b.filter ? `滤镜「${res(b.filter)}」` : '去掉滤镜');
  if (differs('transition')) add('picture', !b.transition ? '去掉转场' : a.transition && res(a.transition) === res(b.transition) ? '调整转场' : `转场「${res(b.transition)}」`);
  if (differs('effects')) { const added = (b.effects as { id: string }[]).filter((x) => !(a.effects as { id: string }[]).some((y) => y.id === x.id)); add('picture', added.length ? `特效「${added.map(res).join('、')}」` : '调整特效'); }
  if (differs('animations')) { const list = Object.entries(b.animations as Record<string, unknown>).filter(([k, v]) => v && JSON.stringify(v) !== JSON.stringify((a.animations as Record<string, unknown>)[k])).map(([, v]) => res(v)); add(after.type === 'text' ? 'text' : 'picture', list.length ? `动画「${list.join('、')}」` : '调整动画'); }
  for (const [key, name] of [['color', '调色'], ['cutout', '智能抠像'], ['chromaKey', '绿幕抠图'], ['beauty', '美颜'], ['stabilize', '防抖'], ['masks', '蒙版'], ['crop', '裁剪'], ['follow', '跟随目标'], ['background', '背景']] as const) if (key in b && differs(key)) add('picture', b[key] === null ? `关闭${name}` : name);
  if (differs('speed')) { const s = b.speed as { mode: string; rate: number }; add('cut', s.mode === 'curve' ? '曲线变速' : `变速 ${Math.round(s.rate * 100) / 100}x`); }
  if (differs('reversed')) add('cut', b.reversed ? '倒放' : '恢复正放');
  if (differs('transform') || differs('opacity') || differs('blendMode') || differs('flip')) add(after.type === 'text' ? 'text' : 'picture', '位置大小');
  if (differs('audio')) { const x = a.audio as { volume: number; muted: boolean; denoise: boolean; normalize: boolean }, y = b.audio as typeof x; add('sound', y.muted && !x.muted ? '静音' : x.volume !== y.volume ? `音量 ${Math.round(x.volume * 100)}% → ${Math.round(y.volume * 100)}%` : y.denoise && !x.denoise ? '降噪与响度统一' : '调整声音'); }
  if (differs('keyframes')) { const keys = Object.keys(b.keyframes as object); add(keys.some((k) => k.startsWith('audio.')) ? 'sound' : after.type === 'text' ? 'text' : 'picture', keys.some((k) => k.startsWith('audio.')) ? '音量随内容起伏' : keys.length ? '关键帧动画' : '去掉关键帧'); }
  if (differs('text')) { const x = (before as Extract<Clip, { type: 'text' }>).text, y = (after as Extract<Clip, { type: 'text' }>).text; add('text', x.content !== y.content ? `改为「${short(y.content)}」` : '文字样式'); }
  if (differs('caption')) add('text', '逐词高亮');
  if (differs('beatsMs')) add('sound', '标出节拍');
  if ('assetId' in after && differs('assetId')) add('cut', '更换素材');
  return out;
}

/**
 * 把几十上百条变化归纳成用户一眼能看懂的清单：同类合并计数，单独的改动写明对象，每一项都能点击定位。
 */
export function reviewChanges(base: Draft, next: Draft, changes: readonly DraftChange[], sequenceId: string): Review {
  const stats = (d: Draft) => { const s = getSequence(d, sequenceId); return { durationMs: s ? sequenceDuration(s) : 0, clips: s ? s.tracks.reduce((n, t) => n + t.clips.length, 0) : 0 }; };
  const before = stats(base), after = stats(next), items: ReviewItem[] = [], bundles = new Map<string, { group: ReviewGroup; kind: DraftChange['kind']; clips: { clip: Clip; text: string; name: string }[]; title(n: number): string }>();
  const collect = (key: string, group: ReviewGroup, kind: DraftChange['kind'], clip: Clip, text: string, title: (n: number) => string, name = '') => { const b = bundles.get(key), entry = { clip, text, name }; if (b) b.clips.push(entry); else bundles.set(key, { group, kind, clips: [entry], title }); };
  let recut = 0, firstCut: Clip | null = null;
  for (const c of changes) {
    if (c.entity !== 'clip') { if (c.entity === 'canvas' || c.entity === 'cover') items.push({ group: c.entity === 'cover' ? 'other' : 'picture', kind: 'changed', text: c.entity === 'cover' ? c.text : `画布 ${next.canvas.ratio === 'custom' ? `${next.canvas.width}×${next.canvas.height}` : next.canvas.ratio}`, timeMs: 0, clipId: null }); continue; }
    const clip = findClip(c.kind === 'removed' ? base : next, c.id)?.clip;
    if (!clip) continue;
    const name = nameOf(c.kind === 'removed' ? base : next, clip);
    // 同一素材剪开重排后片段是新建的，旧片段消失不算删除了内容
    if (c.kind === 'removed' && 'assetId' in clip && clip.type !== 'image' && changes.some((x) => { const now = x.kind === 'added' ? findClip(next, x.id)?.clip : undefined; return now && now.type === clip.type && 'assetId' in now && now.assetId === clip.assetId; })) { recut++; continue; }
    if (c.kind !== 'changed') {
      const verb = c.kind === 'added' ? '新增' : '删除', caption = clip.type === 'text' && clip.caption;
      const [group, unit] = caption ? ['text', '条字幕'] as const : clip.type === 'text' ? ['text', '处文字'] as const : clip.type === 'audio' ? ['sound', '段声音'] as const : clip.type === 'sticker' ? ['picture', '个贴纸'] as const : clip.type === 'video' || clip.type === 'image' || clip.type === 'compound' ? ['cut', '段画面'] as const : ['picture', '段效果'] as const;
      // 分割产生的「新片段」对用户来说是剪切，不是新增
      if (c.kind === 'added' && 'assetId' in clip && clip.type !== 'image' && changes.some((x) => x.kind !== 'added' && x.entity === 'clip' && (() => { const old = findClip(base, x.id)?.clip; return old && 'assetId' in old && old.assetId === clip.assetId && old.type === clip.type; })())) { recut++; firstCut ??= clip; continue; }
      collect(`${c.kind}|${unit}`, group, c.kind, clip, `${verb}${caption ? '字幕' : clip.type === 'text' ? '文字' : clip.type === 'audio' ? '声音' : clip.type === 'sticker' ? '贴纸' : group === 'cut' ? '画面' : '效果'}${name ? `「${short(name)}」` : ''}`, (n) => `${verb} ${n} ${unit}`, name);
      continue;
    }
    const old = findClip(base, c.id)!.clip, parts = describe(old, clip);
    for (const part of parts) collect(`changed|${part.group}|${part.text}`, part.group, 'changed', clip, `${name ? `「${short(name, 10)}」` : clip.id}${part.text}`, (n) => `${n} 个片段：${part.text}`);
    // 只是跟着前面的剪切移动位置，不单独列出
    if (!parts.length && old.durationMs !== clip.durationMs) { recut++; firstCut ??= clip; }
    else if (!parts.length && Math.abs(before.durationMs - after.durationMs) < 1 && old.startMs !== clip.startMs) collect('moved', 'cut', 'changed', clip, `移动「${short(name, 10) || clip.id}」`, (n) => `移动 ${n} 个片段`);
  }
  for (const b of bundles.values()) {
    const { clip, text } = b.clips[0]!, names = [...new Set(b.clips.map((c) => c.name).filter(Boolean))];
    // 两三处时直接写出是哪几处
    const listed = names.length && b.clips.length <= 3 ? names.map((x) => `「${short(x, 10)}」`).join('') : '';
    items.push({ group: b.group, kind: b.kind, text: b.clips.length === 1 ? text : `${b.title(b.clips.length)}${listed}`, timeMs: b.kind === 'removed' ? null : clip.startMs, clipId: b.kind === 'removed' ? null : clip.id });
  }
  if (recut) { const cut = before.durationMs - after.durationMs, first = firstCut as Clip | null; items.push({ group: 'cut', kind: 'changed', text: cut > 100 ? `剪掉 ${(cut / 1000).toFixed(1)} 秒` : `重新剪切 ${recut} 处`, timeMs: first?.startMs ?? 0, clipId: first?.id ?? null }); }
  const order: ReviewGroup[] = ['cut', 'picture', 'text', 'sound', 'other'];
  items.sort((x, y) => order.indexOf(x.group) - order.indexOf(y.group));
  return { before, after, items, moments: pickMoments(next, changes, after.durationMs) };
}

/** 挑几个画面变化最多的时刻：先取变动片段的中间，再去掉挨得太近的 */
function pickMoments(draft: Draft, changes: readonly DraftChange[], total: number, count = 4): number[] {
  const visible = changes.flatMap((c) => { const clip = c.entity === 'clip' && c.kind !== 'removed' ? findClip(draft, c.id)?.clip : undefined; return clip && clip.type !== 'audio' ? [clip] : []; });
  const canvas = changes.some((c) => c.entity === 'canvas');
  if (!total || (!visible.length && !canvas)) return [];
  const spots = [...new Set((canvas || visible.length > 12 ? Array.from({ length: count }, (_, i) => ((i + 0.5) * total) / count) : visible.map((c) => (c.startMs + clipEnd(c)) / 2)).map((t) => Math.round(Math.min(total - 1, t))))].sort((a, b) => a - b), out: number[] = [];
  for (const t of spots) if (!out.length || t - out.at(-1)! > Math.max(300, total / 40)) out.push(t);
  return out.length <= count ? out : Array.from({ length: count }, (_, i) => out[Math.round((i * (out.length - 1)) / (count - 1))]!);
}
