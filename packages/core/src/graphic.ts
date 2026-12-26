import type { Clip, Draft, Graphic, GraphicParam, GraphicValue } from './schema/index.ts';
import { ROOT } from './schema/index.ts';
import { collectAudio, collectVideo, type MediaSegment } from './scene.ts';
import { sourceToRootTime, timelineSpeech, type SpokenLine } from './transcript.ts';
import { clipEnd, clipToSourceTime, frameToMs, sourceToClipTime } from './time.ts';

type VideoClip = Extract<Clip, { type: 'video' }>;

/** 片段由代码渲染而来时，返回它的源码与参数 */
export const graphicOf = (draft: Pick<Draft, 'assets'>, clip: Clip): Graphic | null => (clip.type === 'video' ? draft.assets[clip.assetId]?.graphic ?? null : null);

/** 内容多半已经出齐、还没开始退场的一刻，用作代表画面 */
export const graphicRestMs = (durationMs: number): number => Math.round(durationMs * 0.65);

/** 参数缺值或类型不对时界面使用的值 */
export function graphicDefault(p: GraphicParam): GraphicValue {
  switch (p.type) {
    case 'text': return '';
    case 'boolean': return false;
    case 'color': return '#ffffff';
    case 'select': return p.options?.[0]?.value ?? '';
    case 'table': return [];
    default: return Math.min(p.max ?? Infinity, Math.max(p.min ?? 0, 0));
  }
}
const COLOR = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
/** 值是否符合参数的定义；符合返回 null，否则说明原因 */
function mismatch(p: GraphicParam, v: GraphicValue | undefined): string | null {
  if (v === undefined) return 'props 里没有它的值';
  switch (p.type) {
    case 'text': return typeof v === 'string' ? null : '需为文字';
    case 'boolean': return typeof v === 'boolean' ? null : '需为 true 或 false';
    case 'color': return typeof v === 'string' && COLOR.test(v) ? null : '需为 #RRGGBB 颜色';
    case 'select': return p.options?.some((o) => o.value === v) ? null : `需为 ${p.options?.map((o) => o.value).join('、') || '（没有给出 options）'} 之一`;
    case 'table': {
      if (!p.columns?.length) return '没有给出 columns';
      if (!Array.isArray(v)) return '需为由行组成的数组';
      for (const [i, row] of v.entries()) for (const c of p.columns) { const cell = row[c.key]; if (c.type === 'number' ? typeof cell !== 'number' : typeof cell !== 'string') return `第 ${i + 1} 行的 ${c.key} 需为${c.type === 'number' ? '数字' : '文字'}`; }
      return null;
    }
    default: {
      if (typeof v !== 'number' || !Number.isFinite(v)) return '需为数字';
      if (p.type === 'time' && v < 0) return '需为相对片段开头的毫秒，不能小于 0';
      return (p.min !== undefined && v < p.min) || (p.max !== undefined && v > p.max) ? `需在 ${p.min ?? '−∞'} 到 ${p.max ?? '∞'} 之间` : null;
    }
  }
}
/** 参数定义与取值的问题，渲染前先查一遍；没有问题返回 null */
export function graphicProblem({ params, props }: Pick<Graphic, 'params' | 'props'>): string | null {
  const seen = new Set<string>();
  for (const p of params) {
    if (seen.has(p.key)) return `参数 ${p.key} 重复`;
    seen.add(p.key);
    const why = mismatch(p, props[p.key]);
    if (why) return `参数 ${p.key}（${p.label}）${why}`;
  }
  return null;
}

/** 给模型看的参数与取值，不含源码 */
export function describeGraphic({ params, props }: Graphic): string {
  const show = (v: GraphicValue | undefined) => { const s = JSON.stringify(v) ?? '无'; return s.length > 160 ? `${s.slice(0, 157)}…${Array.isArray(v) ? `（共 ${v.length} 行）` : ''}` : s; };
  return params.map((p) => `${p.key}(${p.label})=${show(props[p.key])}${p.type === 'time' ? 'ms' : p.unit ?? ''}`).join(' ') || '没有可调参数';
}
/** 渲染内容里除源码外的部分，供查询返回 */
export const withoutSource = (g: Graphic): Omit<Graphic, 'files'> & { files: Record<string, string> } => ({ ...g, files: Object.fromEntries(Object.entries(g.files).map(([path, text]) => [path, `（${text.length} 字符）`])) });

// ---------- 时刻与口播对齐 ----------

const cache = new WeakMap<Draft, Map<string, { segments: MediaSegment[]; lines: SpokenLine[] }>>();
/** 同一份草稿反复查询时只算一次。执行命令途中的可变草稿不缓存 */
function heard(draft: Draft, sequenceId: string) {
  let known = cache.get(draft);
  const found = known?.get(sequenceId);
  if (found) return found;
  const made = { segments: [...collectAudio(draft, sequenceId), ...collectVideo(draft, sequenceId)], lines: timelineSpeech(draft, sequenceId).lines };
  if (Object.isFrozen(draft)) { if (!known) cache.set(draft, (known = new Map())); known.set(sequenceId, made); }
  return made;
}
/** 素材里的这一刻现在位于时间线何处；有多处时取离 nearMs 最近的，已被剪掉则为 null */
function placeOf(draft: Draft, sequenceId: string, assetId: string, sourceMs: number, nearMs: number): number | null {
  const at = heard(draft, sequenceId).segments.flatMap((s) => {
    if (s.assetId !== assetId) return [];
    const a = s.sourceAt(s.startMs), b = s.sourceAt(s.endMs);
    return sourceMs < Math.min(a, b) - 1 || sourceMs > Math.max(a, b) + 1 || a === b ? [] : [sourceToRootTime(s, sourceMs)];
  });
  return at.length ? at.reduce((x, y) => (Math.abs(y - nearMs) < Math.abs(x - nearMs) ? y : x)) : null;
}
/** 时间线某一刻正在说什么，作为时刻参数的 anchor；附近没有说话时为 null */
export function speechAnchor(draft: Draft, sequenceId: string, timeMs: number): NonNullable<GraphicParam['anchor']> | null {
  const { segments, lines } = heard(draft, sequenceId), away = (x: { startMs: number; endMs: number }) => Math.max(0, x.startMs - timeMs, timeMs - x.endMs);
  const line = lines.filter((l) => away(l) <= 400).sort((a, b) => away(a) - away(b))[0];
  const s = line && segments.find((x) => x.assetId === line.assetId && timeMs >= x.startMs - 1 && timeMs <= x.endMs + 1);
  if (!s) return null;
  // 从这一刻的词起取一小段，看得出是哪句话的哪个位置
  const from = line.words.findIndex((w) => w.endMs > timeMs), text = from > 0 ? line.words.slice(from).map((w) => w.text).join('') : line.text;
  return { assetId: line.assetId, sourceMs: Math.max(0, Math.round(s.sourceAt(timeMs))), text: text.trim().slice(0, 80) };
}

const timedSource = (clip: VideoClip): boolean => clip.freezeMs === null;
export interface GraphicTiming {
  key: string; label: string; text: string;
  valueMs: number;
  /** 画面里的这一刻现在位于时间线何处 */
  atMs: number;
  /** 对应的那句话现在位于何处；没有对应时为 undefined，已被剪掉为 null */
  spokenMs: number | null | undefined;
}
export function graphicTimings(draft: Draft, sequenceId: string, clip: Clip): GraphicTiming[] {
  const g = graphicOf(draft, clip);
  if (!g || clip.type !== 'video' || !timedSource(clip)) return [];
  return g.params.filter((p) => p.type === 'time').map((p) => {
    const value = g.props[p.key], valueMs = typeof value === 'number' ? value : 0, atMs = Math.round(clip.startMs + sourceToClipTime(clip, valueMs));
    return { key: p.key, label: p.label, text: p.anchor?.text ?? '', valueMs, atMs, spokenMs: p.anchor ? round(placeOf(draft, sequenceId, p.anchor.assetId, p.anchor.sourceMs, atMs)) : undefined };
  });
}
const round = (v: number | null) => (v === null ? null : Math.round(v));

/** 片段只露出画面的一部分时，按露出的部分重做，出入场才完整。没有剪短返回 null */
export function trimmedGraphic(draft: Draft, clip: Clip): { fromMs: number; durationMs: number } | null {
  const g = graphicOf(draft, clip), full = clip.type === 'video' ? draft.assets[clip.assetId]!.durationMs : 0;
  if (!g || clip.type !== 'video' || !timedSource(clip) || clip.reversed || clip.speed.mode !== 'constant') return null;
  const { startMs, durationMs } = clip.source, slack = 2 * frameToMs(1, Math.min(g.fps, draft.canvas.fps));
  return full - durationMs > slack && durationMs >= 2 * slack ? { fromMs: startMs, durationMs } : null;
}

export interface GraphicChange {
  props: Record<string, GraphicValue>;
  /** 渲染时长；缺省不变 */
  durationMs?: number;
  /** 渲染后片段露出全部画面 */
  whole?: boolean;
  /** 先把片段移到这一刻 */
  startMs?: number;
}
/** 前后相差在此以内听不出错位 */
const TOLERANCE_MS = 60;
/**
 * 口播剪辑变动后，让时刻重新对准原来的话。没有错位返回 null。
 * 话还在片段范围内时只改参数；已经在范围外（前面剪掉一大段）时先移动片段。被剪短的片段同时按现在的长度重做。
 */
export function realignGraphic(draft: Draft, sequenceId: string, clip: Clip): GraphicChange | null {
  const g = graphicOf(draft, clip);
  if (!g || clip.type !== 'video' || !timedSource(clip)) return null;
  const anchored = graphicTimings(draft, sequenceId, clip).filter((t): t is GraphicTiming & { spokenMs: number } => typeof t.spokenMs === 'number');
  if (!anchored.length) return null;
  const magnetic = sequenceId === ROOT && draft.settings.mainMagnetic && draft.tracks.some((t) => t.main && t.clips.some((c) => c.id === clip.id));
  const outside = anchored.some((t) => t.spokenMs < clip.startMs - TOLERANCE_MS || t.spokenMs > clipEnd(clip) + TOLERANCE_MS);
  const startMs = outside && !magnetic ? Math.max(0, clip.startMs + anchored[0]!.spokenMs - anchored[0]!.atMs) : clip.startMs;
  const cut = trimmedGraphic(draft, clip), durationMs = cut?.durationMs ?? g.durationMs, props: GraphicChange['props'] = {};
  const shift = (ms: number) => Math.round(Math.min(durationMs, Math.max(0, ms - (cut?.fromMs ?? 0))));
  let moved = false;
  for (const t of anchored) {
    const value = shift(clipToSourceTime(clip, t.spokenMs - startMs));
    if (Math.abs(value - shift(t.valueMs)) > TOLERANCE_MS) { props[t.key] = value; moved = true; }
  }
  if (!moved && Math.abs(startMs - clip.startMs) <= TOLERANCE_MS) return null;
  const place = Math.abs(startMs - clip.startMs) > TOLERANCE_MS ? { startMs: Math.round(startMs) } : {};
  // 移过去就对准了，画面不用重做
  if (!moved) return { props: {}, ...place };
  return { ...fitted(g, cut), ...place, props: { ...fitted(g, cut).props, ...props } };
}
function fitted(g: Graphic, cut: { fromMs: number; durationMs: number } | null): GraphicChange {
  if (!cut) return { props: {} };
  const times = cut.fromMs ? g.params.filter((p) => p.type === 'time' && typeof g.props[p.key] === 'number').map((p) => [p.key, Math.max(0, (g.props[p.key] as number) - cut.fromMs)] as const) : [];
  return { props: Object.fromEntries(times), durationMs: cut.durationMs, whole: true };
}
/** 片段被剪短后，按现在的长度重做所需的改动 */
export function refitGraphic(draft: Draft, clip: Clip): GraphicChange | null {
  const cut = trimmedGraphic(draft, clip);
  return cut && fitted(graphicOf(draft, clip)!, cut);
}
