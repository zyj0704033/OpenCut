import { ROOT, type Clip, type Draft, type Motion, type Sequence, type Track } from './schema/index.ts';
import { graphicOf } from './graphic.ts';
import { clipEnd, formatSeconds } from './time.ts';
import { getPropertyMeta } from './properties.ts';
import { CLIP_LABELS, TRACK_LABELS } from './commands/context.ts';

export interface DraftChange {
  kind: 'added' | 'removed' | 'changed';
  entity: 'clip' | 'track' | 'asset' | 'marker' | 'compound' | 'motion' | 'canvas' | 'settings' | 'cover' | 'draft';
  id: string;
  /** 发生变化的字段路径（kind=changed） */
  fields: string[];
  /** 一句话说明，含准确的字段路径与取值，给模型和日志看 */
  text: string;
  /** 给用户看的说明；与 text 相同时省略 */
  summary?: string;
  sequenceId?: string;
}

/** 变化的叶子路径；数组整体比较（带 id 的元素逐个比较） */
function changedFields(a: unknown, b: unknown, prefix = '', out: string[] = []): string[] {
  if (a === b) return out;
  const plainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (plainObject(a) && plainObject(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) changedFields(a[key], b[key], prefix ? `${prefix}.${key}` : key, out);
    return out;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push(prefix);
  return out;
}

const clipName = (c: Clip) => (c.type === 'text' ? `「${c.text.content.replace(/\s+/g, ' ').slice(0, 12)}」` : '');
const span = (c: Clip) => `${formatSeconds(c.startMs)}–${formatSeconds(clipEnd(c))}`;

function read(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), value);
}
function describe(before: unknown, after: unknown, fields: string[]): string {
  const show = (v: unknown) => { const s = v === undefined ? '无' : typeof v === 'object' ? JSON.stringify(v) : String(v); return s.length > 40 ? `${s.slice(0, 37)}…` : s; };
  return fields.slice(0, 6).map((f) => `${f} ${show(read(before, f))}→${show(read(after, f))}`).join('，') + (fields.length > 6 ? ` 等 ${fields.length} 项` : '');
}

/** 没有单独属性定义的字段，按所在部分归类 */
const PARTS: [prefix: string, label: string][] = [
  ['text.content', '文字内容'], ['text.template', '模板文字'], ['text', '文字样式'], ['caption', '字幕高亮'], ['keyframes', '关键帧'], ['speed', '变速'], ['reversed', '倒放'], ['freezeMs', '定格'], ['filter', '滤镜'], ['effects', '特效'],
  ['animations', '动画'], ['transition', '转场'], ['masks', '蒙版'], ['follow', '运动跟踪'], ['stabilize', '防抖'], ['beauty', '美颜'], ['chromaKey', '色度抠图'], ['cutout', '智能抠像'], ['color', '调色'], ['crop', '裁剪'], ['flip', '翻转'], ['background', '背景'], ['audio.voiceEffect', '变声'], ['audio', '声音'], ['transform', '位置大小'],
  ['beatsMs', '节拍点'], ['assetId', '素材'], ['resourceId', '资源'], ['params', '参数'], ['linkId', '联动'], ['groupId', '编组'], ['source', '取用区间'],
];
function summarize(before: Clip, after: Clip, fields: readonly string[]): string {
  const percent = (v: number) => `${Math.round(v * 100)}%`;
  const out = fields.map((f) => {
    const meta = getPropertyMeta(after, f), a = read(before, f), b = read(after, f);
    if (meta?.type === 'number' && typeof a === 'number' && typeof b === 'number') {
      const show = (v: number) => (meta.display === 'percent' || meta.display === 'volume' ? percent(v) : meta.display === 'ms' ? `${v / 1000} 秒` : meta.display === 'degree' ? `${Math.round(v)}°` : String(Math.round(v * 100) / 100));
      return `${meta.label} ${show(a)} → ${show(b)}`;
    }
    if (meta?.type === 'boolean') return `${b ? '开启' : '关闭'}${meta.label}`;
    if (f.startsWith('text.style') || !meta) return PARTS.find(([p]) => f === p || f.startsWith(`${p}.`))?.[1] ?? '其他参数';
    return meta.label;
  });
  return [...new Set(out)].map((x) => (/[→开关]/.test(x) ? x : `修改${x}`)).join('，');
}

/** 动效重新渲染后，说清改了哪些参数 */
function graphicChange(before: Pick<Draft, 'assets'>, after: Pick<Draft, 'assets'>, a: Clip, b: Clip): string | null {
  const x = graphicOf(before, a), y = graphicOf(after, b);
  if (!x || !y || x === y) return null;
  const short = (v: unknown) => { const s = v === undefined ? '无' : JSON.stringify(v); return s.length > 60 ? `${s.slice(0, 57)}…` : s; };
  const changed = y.params.filter((p) => JSON.stringify(x.props[p.key]) !== JSON.stringify(y.props[p.key])).map((p) => `${p.label} ${short(x.props[p.key])} → ${short(y.props[p.key])}`);
  return `更新动效${changed.length ? `（${changed.join('，')}）` : JSON.stringify(x.files) === JSON.stringify(y.files) ? '' : '的代码'}`;
}
function diffSequence(sequenceId: string, before: Sequence, after: Sequence, out: DraftChange[], drafts: readonly [Draft, Draft]): void {
  if (before.tracks === after.tracks && before.markers === after.markers) return;
  const index = (tracks: Track[]) => new Map(tracks.flatMap((t) => t.clips.map((c) => [c.id, { clip: c, track: t }] as const)));
  const oldTracks = new Map(before.tracks.map((t) => [t.id, t])), newTracks = new Map(after.tracks.map((t) => [t.id, t]));
  for (const t of after.tracks) {
    const old = oldTracks.get(t.id);
    if (!old) { out.push({ kind: 'added', entity: 'track', id: t.id, fields: [], sequenceId, text: `新建${TRACK_LABELS[t.type]}轨 ${t.id}` }); continue; }
    const { clips: _a, ...x } = old, { clips: _b, ...y } = t;
    const fields = changedFields(x, y);
    if (fields.length) out.push({ kind: 'changed', entity: 'track', id: t.id, fields, sequenceId, text: `轨道 ${t.id}：${describe(x, y, fields)}` });
  }
  for (const t of before.tracks) if (!newTracks.has(t.id)) out.push({ kind: 'removed', entity: 'track', id: t.id, fields: [], sequenceId, text: `删除${TRACK_LABELS[t.type]}轨 ${t.id}` });

  const oldClips = index(before.tracks), newClips = index(after.tracks);
  for (const [id, { clip, track }] of newClips) {
    const old = oldClips.get(id);
    const label = `${CLIP_LABELS[clip.type]} ${id}${clipName(clip)}`;
    if (!old) { out.push({ kind: 'added', entity: 'clip', id, fields: [], sequenceId, text: `新增${label}，${span(clip)}，轨道 ${track.id}` }); continue; }
    if (old.clip === clip && old.track.id === track.id) continue;
    const fields = changedFields(old.clip, clip);
    if (old.track.id !== track.id) fields.unshift('trackId');
    if (!fields.length) continue;
    const parts: string[] = [];
    if (fields.includes('trackId')) parts.push(`移到轨道 ${track.id}`);
    if (fields.includes('startMs') || fields.includes('durationMs')) parts.push(`${span(old.clip)} → ${span(clip)}`);
    const graphic = graphicChange(...drafts, old.clip, clip);
    if (graphic) parts.push(graphic);
    const rest = fields.filter((f) => !(graphic && f === 'assetId') && !['trackId', 'startMs', 'durationMs', 'source.startMs', 'source.durationMs'].includes(f));
    if (rest.length) parts.push(describe(old.clip, clip, rest));
    if (!parts.length) parts.push(describe(old.clip, clip, fields));
    const text = `${label}：${parts.join('；')}`, plain = rest.length ? `${label}：${[...parts.slice(0, -1), summarize(old.clip, clip, rest)].join('；')}` : text;
    out.push({ kind: 'changed', entity: 'clip', id, fields, sequenceId, text, ...(plain === text ? {} : { summary: plain }) });
  }
  for (const [id, { clip }] of oldClips) if (!newClips.has(id)) out.push({ kind: 'removed', entity: 'clip', id, fields: [], sequenceId, text: `删除${CLIP_LABELS[clip.type]} ${id}${clipName(clip)}，原 ${span(clip)}` });
  byId('marker', '标记', before.markers, after.markers, out, sequenceId);
}

function byId(entity: DraftChange['entity'], label: string, a: { id: string; name: string }[], b: { id: string; name: string }[], out: DraftChange[], sequenceId?: string): void {
  if (a === b) return;
  const old = new Map(a.map((x) => [x.id, x])), next = new Map(b.map((x) => [x.id, x]));
  const extra = sequenceId === undefined ? {} : { sequenceId };
  for (const x of b) {
    const o = old.get(x.id);
    if (!o) out.push({ kind: 'added', entity, id: x.id, fields: [], text: `新增${label} ${x.id} ${x.name}`.trim(), ...extra });
    else if (o !== x) { const fields = changedFields(o, x); if (fields.length) out.push({ kind: 'changed', entity, id: x.id, fields, text: `${label} ${x.id}：${describe(o, x, fields)}`, ...extra }); }
  }
  for (const x of a) if (!next.has(x.id)) out.push({ kind: 'removed', entity, id: x.id, fields: [], text: `删除${label} ${x.id} ${x.name}`.trim(), ...extra });
}

/** 只说明增删改，数据本身不展开 */
function diffMotions(a: Draft['motions'], b: Draft['motions'], out: DraftChange[]): void {
  if (a === b) return;
  const title = (m: Motion) => (m.kind === 'camera' ? `素材 ${m.assetId} 的镜头分析 ${m.id}` : `跟踪目标 ${m.id}${m.name ? `「${m.name}」` : ''}`);
  for (const id in b) {
    const old = a[id], m = b[id]!;
    if (!old) out.push({ kind: 'added', entity: 'motion', id, fields: [], text: `新增${title(m)}` });
    else if (old !== m) { const fields = (Object.keys(m) as (keyof Motion)[]).filter((k) => JSON.stringify(old[k]) !== JSON.stringify(m[k])); if (fields.length) out.push({ kind: 'changed', entity: 'motion', id, fields, text: fields.includes('data') ? `更新${title(m)}` : `${title(old)}改为「${m.name}」` }); }
  }
  for (const id in a) if (!b[id]) out.push({ kind: 'removed', entity: 'motion', id, fields: [], text: `删除${title(a[id]!)}` });
}

/** 两个草稿版本之间的变化清单，供 AI 方案预览、历史记录和审阅。依赖结构共享，未变部分直接跳过。 */
export function diffDrafts(before: Draft, after: Draft): DraftChange[] {
  const out: DraftChange[] = [];
  if (before === after) return out;
  if (before.name !== after.name) out.push({ kind: 'changed', entity: 'draft', id: after.id, fields: ['name'], text: `草稿改名为「${after.name}」` });
  for (const [key, label] of [['canvas', '画布'], ['settings', '剪辑设置'], ['cover', '封面']] as const) {
    const fields = changedFields(before[key], after[key]);
    if (fields.length) out.push({ kind: 'changed', entity: key, id: key, fields, text: `${label}：${key === 'cover' ? (after.cover ? '已更新' : '已移除') : describe(before[key], after[key], fields)}` });
  }
  byId('asset', '素材', Object.values(before.assets), Object.values(after.assets), out);
  diffMotions(before.motions, after.motions, out);
  diffSequence(ROOT, before, after, out, [before, after]);
  for (const c of Object.values(after.compounds)) {
    const old = before.compounds[c.id];
    if (!old) out.push({ kind: 'added', entity: 'compound', id: c.id, fields: [], text: `新建复合内容 ${c.id}（${c.tracks.reduce((n, t) => n + t.clips.length, 0)} 个片段）` });
    else if (old !== c) {
      if (old.name !== c.name) out.push({ kind: 'changed', entity: 'compound', id: c.id, fields: ['name'], text: `复合内容 ${c.id} 改名为「${c.name}」` });
      diffSequence(c.id, old, c, out, [before, after]);
    }
  }
  for (const id of Object.keys(before.compounds)) if (!after.compounds[id]) out.push({ kind: 'removed', entity: 'compound', id, fields: [], text: `删除复合内容 ${id}` });
  return out;
}
