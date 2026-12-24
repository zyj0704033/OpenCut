import {
  ROOT, call, canvasSizeForAspect, catalog, clipBox, clipToSourceTime, cropFraction, executeCommands, RATIO_VALUES, sourceToClipTime,
  type Asset, type Canvas, type Clip, type Draft, type ImageClip, type RawCall, type VideoClip,
} from '@opencut/core';
import { services } from '@/app/services.ts';
import { breathe, type JobContext } from '../jobs.ts';
import { median, simplify, smooth, steady, type Sample } from '../lib/tracks.ts';
import { measureLook, pickReference, solveLook, type Look, type LookValues, type Reference } from '../lib/look.ts';
import { callAi } from '../worker/client.ts';
import { assetOf, breatheEvery, cacheKey, Notice, readCache, requireClips, sampleFrames, smallSize, writeCache, type FeatureContext, type FeatureResult } from './common.ts';

export const isFootage = (c: Clip): c is VideoClip | ImageClip => c.type === 'video' || c.type === 'image';

// ---------- 智能调色 ----------

/** 用正式渲染器画出只有这个片段原始画面的草稿，量出效果再修正，因此与调色着色器的具体公式无关 */
class ColorProbe {
  private readonly canvas = new OffscreenCanvas(16, 16);
  private readonly copy = new OffscreenCanvas(16, 16);
  private readonly frames = services().media.createFrameSource();
  private readonly renderer = (({ render, content, mattes, faces, files }) => render.createRenderer(this.canvas, { frames: this.frames, content, mattes, faces, files, catalog }))(services());
  dispose(): void { this.renderer.dispose(); this.frames.dispose(); }

  /** 返回「给定调色取值 → 画面观感」的函数 */
  clip(draft: Draft, clip: VideoClip | ImageClip): (values: LookValues) => Promise<Look> {
    const asset = assetOf(draft, clip), { width, height } = smallSize(asset, 160);
    const main = draft.tracks.find((t) => t.main)!;
    const bare = { ...clip, startMs: 0, transform: { x: 0, y: 0, scale: 1, stretchX: 1, stretchY: 1, rotation: 0 }, opacity: 1, animations: { in: null, out: null, loop: null }, masks: [], follow: null, beauty: null, chromaKey: null, cutout: null, filter: null, effects: [], keyframes: {}, transition: null, background: null, color: null, linkId: null, groupId: null, disabled: false } as VideoClip | ImageClip;
    const f = cropFraction(clip.crop), size = { width: Math.max(16, Math.round(width * f.width)), height: Math.max(16, Math.round(height * f.height)) };
    const base: Draft = { ...draft, canvas: { ...draft.canvas, ratio: 'custom', width: size.width * 8, height: size.height * 8 }, tracks: [{ ...main, hidden: false, locked: false, clips: [bare] }], markers: [], cover: null };
    const { canvas, copy, renderer } = this;
    copy.width = size.width; copy.height = size.height;
    const g = copy.getContext('2d', { willReadFrequently: true })!;
    renderer.resize(size.width, size.height);
    const times = clip.type === 'video' && clip.freezeMs === null ? [0.12, 0.5, 0.88].map((p) => clip.durationMs * p) : [0];
    let reference: Reference | undefined;
    return async (values) => {
      const r = executeCommands(base, [call('set_color', { clipIds: [clip.id], basic: values })], catalog);
      if (!r.ok) throw new Error(r.error.message);
      const shots: Uint8ClampedArray[] = [];
      for (const t of times) {
        await renderer.render(r.draft, ROOT, t);
        g.drawImage(canvas, 0, 0);
        shots.push(g.getImageData(0, 0, size.width, size.height).data);
        // 渲染在主线程，逐次让出，处理期间界面仍可操作
        await breathe();
      }
      // 第一次量的是未调整的原图
      reference ??= pickReference(shots);
      return measureLook(shots, reference);
    };
  }
}
export async function autoColor(ctx: FeatureContext, p: { clipIds?: string[] | undefined; strength?: number }): Promise<FeatureResult> {
  const clips = requireClips(ctx, p.clipIds, isFootage, '视频或图片'), calls: RawCall[] = [], notes: string[] = [];
  ctx.job.update('分析画面', 0);
  await breathe();
  const probe = new ColorProbe();
  try {
    for (const [i, clip] of clips.entries()) {
      const values = await solveLook(probe.clip(ctx.draft, clip), p.strength ?? 0.75, (r) => { ctx.job.signal.throwIfAborted(); ctx.job.update(`分析画面 ${i + 1}/${clips.length}`, (i + r) / clips.length); });
      calls.push(call('set_color', { clipIds: [clip.id], basic: values }));
      notes.push(`${clip.id}: ${Object.entries(values).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' ') || '无需调整'}`);
    }
  } finally { probe.dispose(); }
  return { calls, summary: `已为 ${clips.length} 个片段智能调色`, label: '智能调色', data: notes };
}

// ---------- 智能转比例 ----------

export interface Subject { timeMs: number; x: number; y: number; width: number; height: number; /** 主体在水平方向的分布，等分为若干段 */ profile: number[] }
const BINS = 48;
/** 遮罩 → 主体框与重心，归一化 0..1；没有明显主体返回 null */
export function subjectOf(mask: Uint8Array, width: number, height: number, timeMs: number): Subject | null {
  const cols = new Float64Array(width), rows = new Float64Array(height);
  let total = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const v = mask[y * width + x]!; if (v < 128) continue; cols[x]! += v; rows[y]! += v; total += v; }
  if (total < width * height * 255 * 0.006) return null;
  // 去掉两端各 4%，不受零星误检影响
  const edge = (list: Float64Array, share: number) => { let s = 0; for (let i = 0; i < list.length; i++) { s += list[i]!; if (s >= total * share) return i; } return list.length - 1; };
  const [l, r, t, b] = [edge(cols, 0.04) / width, (edge(cols, 0.96) + 1) / width, edge(rows, 0.04) / height, (edge(rows, 0.96) + 1) / height];
  let cx = 0;
  const profile = new Array<number>(BINS).fill(0);
  for (let x = 0; x < width; x++) { cx += ((x + 0.5) / width) * cols[x]!; profile[Math.floor((x * BINS) / width)]! += cols[x]! / total; }
  return { timeMs, x: (cx / total + (l + r) / 2) / 2, y: (t + b) / 2, width: r - l, height: b - t, profile: profile.map((v) => Math.round(v * 1000) / 1000) };
}
/**
 * 各时刻镜头应对准的横坐标。window 为能看到的宽度：主体放得下就取其中心；
 * 放不下（多个人分散在两侧）时对准最主要的那个，而不是停在两人中间的空处，并尽量跟住同一个人。
 */
export function followSubjects(subjects: readonly Subject[], window: number): number[] {
  let previous: number | null = null;
  return subjects.map((s) => {
    let best = s.x;
    if (s.width > window) {
      let top = -1;
      for (let k = 0; k < BINS; k++) {
        const c = (k + 0.5) / BINS;
        let score = 0;
        for (let i = 0; i < BINS; i++) score += s.profile[i]! * Math.max(0, 1 - Math.abs((i + 0.5) / BINS - c) / (window / 2));
        if (previous !== null && Math.abs(c - previous) < window / 4) score *= 1.25;
        if (score > top) { top = score; best = c; }
      }
    }
    previous = best;
    return best;
  });
}
async function trackSubject(asset: Asset, timesMs: readonly number[], job: JobContext, progress: (r: number) => void): Promise<Subject[]> {
  const key = cacheKey('subject2', asset, timesMs[0]!, timesMs.at(-1)!, timesMs.length), known = await readCache<Subject[]>(key);
  if (known) return known;
  const k = 256 / Math.max(asset.width, asset.height), fit = (v: number) => Math.max(32, Math.round((v * k) / 32) * 32), size = { width: fit(asset.width), height: fit(asset.height) };
  const run = async (target: 'person' | 'foreground') => {
    const out: Subject[] = [];
    await sampleFrames(asset, timesMs, size, job, async (pixels, timeMs, i) => {
      const image = await createImageBitmap(pixels);
      const r = await callAi('matte', { image, target }, { signal: job.signal, transfer: [image], onProgress: (p) => { if (p.phase !== 'run') job.worker('识别主体')(p); } });
      const s = subjectOf(r.mask, r.width, r.height, timeMs);
      if (s) out.push(s);
      progress((i + 1) / timesMs.length);
    });
    return out;
  };
  let found = await run('person');
  // 画面里没有人就跟踪最突出的主体
  if (found.length < timesMs.length * 0.3) { const other = await run('foreground'); if (other.length > found.length) found = other; }
  await writeCache(key, found);
  return found;
}

const SAMPLE_MS = 400;
export async function autoReframe(ctx: FeatureContext, p: { ratio: string; clipIds?: string[] | undefined }): Promise<FeatureResult> {
  const aspect = RATIO_VALUES[p.ratio];
  if (!aspect) throw new Notice(`不支持的比例 ${p.ratio}`);
  if (ctx.sequenceId !== ROOT) throw new Notice('请先回到主时间线');
  const clips = requireClips(ctx, p.clipIds, isFootage, '视频或图片').filter((c) => p.clipIds || ctx.draft.tracks.find((t) => t.main)!.clips.some((x) => x.id === c.id));
  if (!clips.length) throw new Notice('主轨上没有视频或图片');
  const canvas = { ...ctx.draft.canvas, ...canvasSizeForAspect(aspect) } as Canvas;
  const calls: RawCall[] = [call('set_canvas', { ratio: p.ratio as Canvas['ratio'] })];
  let followed = 0, moving = 0;
  for (const [i, clip] of clips.entries()) {
    const asset = assetOf(ctx.draft, clip);
    // 用默认位置算出「完整放入」的大小，再放大到铺满
    const neutral = { ...clip, transform: { x: 0, y: 0, scale: 1, stretchX: 1, stretchY: 1, rotation: 0 } }, box = clipBox(neutral, canvas, { width: asset.width, height: asset.height });
    const scale = Math.max(canvas.width / box.width, canvas.height / box.height), w = (box.width * scale) / canvas.width, h = (box.height * scale) / canvas.height;
    const still = clip.type === 'image' || clip.freezeMs !== null;
    const count = still ? 1 : Math.max(2, Math.min(240, Math.ceil(clip.durationMs / SAMPLE_MS) + 1));
    const locals = Array.from({ length: count }, (_, k) => (count === 1 ? 0 : (clip.durationMs * k) / (count - 1)));
    const sources = clip.type === 'image' ? [0] : clip.freezeMs !== null ? [clip.freezeMs] : [...new Set(locals.map((t) => Math.round(Math.min(clip.source.startMs + clip.source.durationMs - 1, Math.max(0, clipToSourceTime(clip, t))))))].sort((a, b) => a - b);
    const subjects = w > 1.01 || h > 1.01 ? await trackSubject(asset, sources, ctx.job, (r) => ctx.job.update(`跟踪主体 ${i + 1}/${clips.length}`, (i + r) / clips.length)) : [];
    if (subjects.length) followed++;
    const f = cropFraction(clip.crop), { left, top } = clip.crop;
    const local = (s: Subject) => (still ? 0 : Math.round(sourceToClipTime(clip as VideoClip, s.timeMs)));
    const axis = (size: number, pick: (s: Subject) => number, flip: boolean): Sample[] => {
      const limit = Math.max(0, (size - 1) / 2);
      const raw = subjects.map((s): Sample => { const c = pick(s) - 0.5; return { timeMs: local(s), value: Math.max(-limit, Math.min(limit, -(flip ? -c : c) * size)) }; }).sort((a, b) => a.timeMs - b.timeMs);
      if (limit < 0.005) return [{ timeMs: 0, value: 0 }];
      if (!raw.length) return [{ timeMs: 0, value: 0 }];
      return simplify(smooth(steady(median(raw), 0.07), 500), 0.012);
    };
    const centers = new Map(followSubjects(subjects, f.width / w).map((c, k) => [subjects[k]!, c]));
    const x = axis(w, (s) => (centers.get(s)! - left) / f.width, clip.flip.horizontal);
    // 纵向裁切时以头部附近为准，不把头切掉
    const y = axis(h, (s) => (s.y - s.height / 2 + s.height * Math.min(0.5, (0.5 * f.height) / Math.max(0.01, s.height * h)) - top) / f.height, clip.flip.vertical);
    for (const path of ['transform.x', 'transform.y', 'transform.scale']) if (clip.keyframes[path]) calls.push(call('remove_keyframes', { clipId: clip.id, path }));
    calls.push(call('set_properties', { clipIds: [clip.id], properties: { 'transform.scale': round(scale), 'transform.x': round(x[0]!.value), 'transform.y': round(y[0]!.value), 'transform.rotation': 0, 'transform.stretchX': 1, 'transform.stretchY': 1 } }));
    const keyframes = ([['transform.x', x], ['transform.y', y]] as const).flatMap(([path, list]) => (Math.max(...list.map((s) => s.value)) - Math.min(...list.map((s) => s.value)) > 0.02 ? list.map((s) => ({ path, timeMs: s.timeMs, value: round(s.value), easing: 'easeInOut' as const })) : []));
    if (keyframes.length) { moving++; calls.push(call('add_keyframes', { clipId: clip.id, keyframes })); }
  }
  return { calls, summary: `画布已改为 ${p.ratio}，${followed ? `${followed} 个片段跟随主体构图${moving ? `（${moving} 个有镜头移动）` : ''}` : '画面已居中铺满'}`, label: `智能转为 ${p.ratio}` };
}
const round = (v: number) => Math.round(v * 10000) / 10000;
