import {
  AssetSchema, TrackSchema, boxBounds, clipBeats, clipBox, clipEnd, clipToSourceTime, describeGraphic, findClip, followHost, getSequence, graphicOf, graphicProblem, makeClip, objectAt, pictureSize, resolveClip, rotatePoint,
  sequenceDuration, sourceToClipTime, sourceToPicture, speechAnchor, stabilizeAt, targetOnCanvas, timelineSpeech,
  type Clip, type Draft, type Graphic, type Track, type VideoClip,
} from '@opencut/core';
import type { LiveReply } from '../../../../../packages/cli/src/live/protocol.ts';
import { captureFrames } from '@/app/capture.ts';
import { services } from '@/app/services.ts';
import { wantedGraphic } from '@/graphics/edits.ts';
import { addGraphic, type PlacedGraphic, type RunCalls } from '@/graphics/place.ts';
import { GraphicError, renderGraphic, renderStills, type GraphicSource } from '@/graphics/service.ts';
import { editor, editorStore, headTime } from '@/store';
import { base64 } from '../assistant/tools.ts';
import { runJob } from '../jobs.ts';
import { paletteOf } from './palette.ts';

type Images = NonNullable<LiveReply['images']>;
const reply = (value: unknown, images?: Images): LiveReply => ({ content: JSON.stringify(value), isError: false, ...(images?.length ? { images } : {}) });
const refuse = (message: string, hint = '', at = ''): LiveReply => ({ content: JSON.stringify({ ok: false, error: { message, ...(at ? { at } : {}), ...(hint ? { hint } : {}) } }), isError: true });
const jpeg = async (b: Blob) => ({ mediaType: 'image/jpeg', base64: await base64(b) });
const number = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const durationOf = (draft: Draft, sequenceId: string): number => sequenceDuration(getSequence(draft, sequenceId)!);
const sceneClips = (draft: Draft, sequenceId: string) => (getSequence(draft, sequenceId)?.tracks ?? []).filter((t) => !t.hidden).flatMap((t) => t.clips.filter((c) => !c.disabled).map((clip) => ({ clip, track: t })));

// ---------- 渲染 ----------

/** 智能体传来的内容，没有写的由草稿补上。explicit 为这次调用里直接写明的参数，其余来自工作区的 graphic.json */
interface Request { graphic: Partial<Graphic> & Pick<Graphic, 'files'>; explicit?: string[]; name: string; atMs?: number; clipId?: string; trackId?: string; previewMs?: number[] }

type Values = Pick<Graphic, 'props' | 'durationMs'>;
/** 各片段交给过智能体、或由它渲染过的参数。它的 graphic.json 不知道用户之后在面板里改了什么 */
const known = new Map<string, Values[]>();
/** 片段编号只在一份草稿里唯一 */
const keyOf = (clipId: string): string => `${editor.draft.id}/${clipId}`;
const learn = (clipId: string, { props, durationMs }: Values): void => { known.set(keyOf(clipId), [...known.get(keyOf(clipId)) ?? [], { props, durationMs }].slice(-20)); };
/** 最近一次看现场的位置 */
let visited: { draftId: string; fromMs: number } | null = null;
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/**
 * 用户在面板里改过、智能体这次又没打算动的参数，沿用用户的值。old 为现在的样子，含还没画完的改动；saved 为草稿里的。
 * 智能体没见过现在的值，或者改动还没画完，就是用户改的；它给的仍是旧值，说明没打算动它。
 */
function keepUserEdits(clipId: string, old: Graphic, saved: Graphic, next: Values, explicit: readonly string[]): { values: Values; kept: string[] } {
  const versions = known.get(keyOf(clipId)) ?? [], theirs = (key: string, now: unknown, asked: unknown, seen: (v: Values) => unknown) => {
    if (now === undefined || explicit.includes(key) || equal(now, asked)) return false;
    const before = seen(saved), stale = versions.some((v) => equal(seen(v), asked));
    return equal(before, now) ? stale && !versions.some((v) => equal(seen(v), now)) : stale || equal(before, asked);
  };
  const props = Object.fromEntries(Object.keys(next.props).filter((k) => theirs(k, old.props[k], next.props[k], (v) => v.props[k])).map((k) => [k, old.props[k]!])), long = theirs('durationMs', old.durationMs, next.durationMs, (v) => v.durationMs);
  return { values: { props: { ...next.props, ...props }, durationMs: long ? old.durationMs : next.durationMs }, kept: [...Object.entries(props).map(([k, v]) => `${old.params.find((p) => p.key === k)?.label ?? k}（${k}）为 ${JSON.stringify(v).slice(0, 80)}`), ...(long ? [`时长（durationMs）为 ${old.durationMs}`] : [])] };
}

/** 时刻参数落在口播上时，记住它对应哪一句，之后剪辑变动才能重新对齐。时刻以这次给出的为准，旧的对应关系一律重算 */
function anchored(draft: Draft, sequenceId: string, graphic: GraphicSource, at: (valueMs: number) => number): GraphicSource {
  return { ...graphic, params: graphic.params.map(({ anchor: _, ...p }) => {
    const value = graphic.props[p.key], anchor = p.type === 'time' && typeof value === 'number' ? speechAnchor(draft, sequenceId, Math.round(at(value))) : null;
    return anchor ? { ...p, anchor } : p;
  }) };
}
/** 只用于预览和截图的草稿：改动某条时间线的轨道，不提交 */
function retrack(draft: Draft, sequenceId: string, change: (tracks: Track[]) => Track[]): Draft {
  const c = draft.compounds[sequenceId];
  return c ? { ...draft, compounds: { ...draft.compounds, [sequenceId]: { ...c, tracks: change(c.tracks) } } } : { ...draft, tracks: change(draft.tracks) };
}
const swap = (draft: Draft, sequenceId: string, clipId: string, change: (clip: Clip) => Clip): Draft => retrack(draft, sequenceId, (tracks) => tracks.map((t) => ({ ...t, clips: t.clips.map((c) => (c.id === clipId ? change(c) : c)) })));
const hide = (draft: Draft, sequenceId: string, clipId: string): Draft => swap(draft, sequenceId, clipId, (c) => ({ ...c, disabled: true }));
let serial = 0;
/** 静图照正式放上时间线的位置和层次合成，与渲染后看到的一致：文字、字幕仍在它上面 */
async function overlay(images: string[], times: number[], draft: Draft, sequenceId: string, { clip, startMs, durationMs, width, height }: { clip: VideoClip | undefined; startMs: number; durationMs: number; width: number; height: number }): Promise<Images> {
  const { canvas } = draft, fit = Math.min(canvas.width / width, canvas.height / height), out: Images = [];
  for (const [i, data] of images.entries()) {
    const asset = AssetSchema.parse({ id: `asset_still${++serial}`, type: 'image', name: '', source: { kind: 'url', url: `data:image/png;base64,${data}` }, width, height, hasAlpha: true });
    const shown = { ...draft, assets: { ...draft.assets, [asset.id]: asset } }, still = { type: 'image' as const, assetId: asset.id };
    const next = clip ? swap(shown, sequenceId, clip.id, (c) => ({ ...c, ...still, durationMs: Math.max(c.durationMs, durationMs) }) as Clip) : retrack(shown, sequenceId, (tracks) => {
      const at = tracks.findLastIndex((t) => t.type === 'video') + 1, one = makeClip({ ...still, id: 'clip_still', startMs, durationMs, ...(fit > 1.001 ? { transform: { scale: 1 / fit } } : {}) });
      return [...tracks.slice(0, at), TrackSchema.parse({ id: 'track_still', type: 'video', clips: [one] }), ...tracks.slice(at)];
    });
    out.push(...await Promise.all((await captureFrames(next, [times[i]!], { sequenceId, height: 540 })).map(jpeg)));
  }
  return out;
}

export async function renderForAgent(args: Record<string, unknown>, run: RunCalls, signal: AbortSignal): Promise<LiveReply> {
  const p = args as unknown as Request, { draft } = editor, { sequenceId } = editorStore.getState(), { canvas } = draft, found = p.clipId === undefined ? null : findClip(draft, p.clipId);
  const old = found && graphicOf(draft, found.clip), clip = found?.clip as VideoClip | undefined;
  if (p.clipId !== undefined && !old) return refuse(found ? `${p.clipId} 不是动效片段` : `片段 ${p.clipId} 不存在`, '用 get_timeline 查看现有片段；要新放一段就去掉 clipId，给出 atMs');
  if (found && found.sequenceId !== sequenceId) return refuse(`${p.clipId} 不在用户现在打开的时间线上`);
  if (!clip && p.atMs === undefined && !p.previewMs) return refuse('缺少 atMs', '写明放在时间线的哪一刻（毫秒）；替换已有动效时给 clipId');
  const base = old ?? { width: canvas.width, height: canvas.height, fps: canvas.fps, durationMs: undefined, props: {}, params: [] }, asked = p.graphic.durationMs ?? base.durationMs;
  if (!asked) return refuse('缺少 durationMs', '写明动效多长（毫秒），放在 graphic.json 或参数里');
  /** 按草稿此刻的样子合成要渲染的内容。渲染要一会儿，其间用户可能又改了参数，写入前要再算一次 */
  const compose = (): { source: GraphicSource; startMs: number; clip: VideoClip | undefined; wanted: Values; kept: string[] } => {
    const now = editor.draft, here = clip && findClip(now, clip.id)?.clip as VideoClip | undefined, saved = here && graphicOf(now, here);
    if (clip && (!here || !saved)) throw new GraphicError('failed', '这段动效在渲染途中被用户删掉或换掉了，没有写入', '用 get_editor_state 看看现在的时间线');
    const wanted: Values = { props: p.graphic.props ?? base.props, durationMs: asked }, { values, kept } = here && saved ? keepUserEdits(here.id, wantedGraphic(here)!, saved, wanted, p.explicit ?? []) : { values: wanted, kept: [] };
    // 预览没写放在哪时，按刚看过现场的那一段来合成
    const startMs = here ? here.startMs : p.atMs ?? (visited?.draftId === now.id ? visited.fromMs : headTime());
    return { startMs, clip: here, wanted, kept, source: anchored(now, sequenceId, {
      engine: 'remotion', files: p.graphic.files, ...values, params: p.graphic.params ?? base.params, width: p.graphic.width ?? base.width, height: p.graphic.height ?? base.height, fps: p.graphic.fps ?? base.fps,
    }, (v) => (here ? startMs + sourceToClipTime(here, v) : startMs + v)) };
  };
  let made = compose();
  const problem = graphicProblem(made.source);
  if (problem) return refuse(problem, '改好 graphic.json 或参数里的 props 与 params');
  try {
    if (p.previewMs) {
      const { source, startMs } = made, { durationMs } = source, times = p.previewMs.map((t) => Math.min(durationMs - 1, Math.max(0, Math.round(t))));
      const r = (await runJob('渲染动效', async (job) => { job.update('绘制检查用的画面'); return renderStills(source, times, { signal: job.signal }); }, { signal, silent: true }))!;
      const images = await overlay(r.images, times.map((t) => Math.round(clip ? startMs + sourceToClipTime(clip, t) : startMs + t)), draft, sequenceId, { clip, startMs, durationMs, width: source.width, height: source.height });
      return reply({ ok: true, preview: `动效第 ${times.join('、')} 毫秒的画面，按放在时间线 ${startMs} 毫秒处合成${clip || p.atMs !== undefined ? '' : '（没有给 atMs，正式渲染时要写明）'}。时间线没有改动`, ...(r.logs?.length ? { logs: r.logs } : {}), seconds: seconds(r.stats?.totalMs) }, images);
    }
    const began = performance.now();
    let placed: PlacedGraphic | undefined, graphic!: Graphic, spent = 0;
    for (let round = 0; !placed; round++) {
      const { source, startMs } = made, r = (await runJob('渲染动效', (job) => renderGraphic(source, { signal: job.signal, onProgress: ({ detail, ratio }) => job.update(detail, ratio) }), { signal, silent: true }))!;
      spent = performance.now() - began;
      const check = () => {
        made = compose();
        if (!equal(made.source.props, source.props) || made.source.durationMs !== source.durationMs) throw new Overtaken();
        // 片段挪动过时，画面不变，只是时刻对应的话变了
        graphic.params = made.source.params;
      };
      ({ graphic } = r);
      try {
        placed = await addGraphic({ file: r.file, graphic, name: p.name, ...(clip ? { clipId: clip.id, confirm: check } : { atMs: startMs }), ...(p.trackId && !clip ? { trackId: p.trackId } : {}) }, { run });
      } catch (e) {
        if (!(e instanceof Overtaken)) throw e;
        if (round >= 2) return refuse(`用户正在面板里改这段动效，没有替换：${made.kept.join('；') || '参数还在变'}`, '等用户改完再试；画面以用户的改动为准');
      }
    }
    const { source, wanted, kept } = made, frames = Math.round(source.durationMs * source.fps / 1000);
    learn(placed.clipId, wanted);
    const now = editor.draft, times = [0.12, 0.5, 0.88].map((k) => Math.round(placed.startMs + placed.durationMs * k)), timed = graphic.params.filter((x) => x.anchor);
    const images = await captureFrames(now, times, { sequenceId, height: 480 }).then((b) => Promise.all(b.map(jpeg)), () => [] as Images);
    return reply({
      ok: true, clipId: placed.clipId, trackId: placed.trackId, startMs: placed.startMs, endMs: placed.startMs + placed.durationMs, replaced: Boolean(clip),
      size: `${graphic.width}x${graphic.height}@${graphic.fps}`, seconds: seconds(spent), framesPerSecond: Math.round((frames * 10_000) / spent) / 10, params: describeGraphic(graphic),
      ...(kept.length ? { keptUserEdits: `用户在面板里改过，已沿用：${kept.join('；')}。确实要改它们时，在 render_graphic 的 props 里直接写明` } : {}),
      ...(timed.length ? { followsSpeech: timed.map((x) => `${x.key} 对应「${x.anchor!.text}」`) } : {}),
      frames: `附图为成片第 ${times.join('、')} 毫秒的画面`,
      next: `看附图：有没有挡住人脸和字幕、文字有没有溢出、时刻准不准；其他时刻用 view_frames 看。要改就改好代码或参数，带上 clipId: "${placed.clipId}" 再渲染，会原位替换`,
    }, images);
  } catch (e) {
    if (!(e instanceof GraphicError)) throw e;
    if (e.kind === 'untrusted') return refuse('这段代码不是在这台电脑上写的，没有运行', '先读一遍源码，告诉用户它做什么；用户同意后加 trust: true 重试');
    return refuse(e.message, e.hint, e.at);
  }
}
/** 渲染途中用户又改了参数，画好的这一版已经过时 */
class Overtaken extends Error {}
const seconds = (ms: number | undefined) => (ms === undefined ? undefined : Math.round(ms / 100) / 10);

/** 取回源码，由本机一侧写进工作区 */
export function sourceForAgent(clipId: string): LiveReply {
  const { draft } = editor, found = findClip(draft, clipId), graphic = found && graphicOf(draft, found.clip);
  if (!graphic) return refuse(found ? `${clipId} 不是动效片段` : `片段 ${clipId} 不存在`, '用 get_timeline 查看，动效片段会标明参数');
  learn(clipId, graphic);
  return reply({ graphic, name: draft.assets[(found.clip as VideoClip).assetId]!.name, startMs: found.clip.startMs });
}

// ---------- 做动效需要知道的现场 ----------

const MAX_SPAN = 60_000, r3 = (v: number) => Math.round(v * 1000) / 1000;
type Rect = { x: number; y: number; w: number; h: number };
const rect = (b: { left: number; top: number; right: number; bottom: number }): Rect => ({ x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.right - b.left), h: Math.round(b.bottom - b.top) });

export async function contextForAgent(args: Record<string, unknown>, signal: AbortSignal): Promise<LiveReply> {
  const { draft } = editor, { sequenceId } = editorStore.getState(), { canvas } = draft, total = durationOf(draft, sequenceId);
  const target = typeof args.clipId === 'string' ? findClip(draft, args.clipId)?.clip : undefined;
  if (args.clipId !== undefined && !target) return refuse(`片段 ${String(args.clipId)} 不存在`);
  const fromMs = Math.round(number(args.fromMs) ?? target?.startMs ?? headTime()), toMs = Math.round(number(args.toMs) ?? (target ? clipEnd(target) : fromMs + 5000));
  if (toMs <= fromMs) return refuse('时间范围无效', 'toMs 应大于 fromMs');
  if (toMs - fromMs > MAX_SPAN) return refuse('范围太长', '一次最多看 60 秒，请缩小到要做动效的那一段');
  visited = { draftId: draft.id, fromMs };
  const rel = (ms: number) => Math.round(ms - fromMs), within = (a: number, b: number) => b > fromMs && a < toMs, clips = sceneClips(draft, sequenceId).filter(({ clip }) => within(clip.startMs, clipEnd(clip)));
  const { lines, missing } = timelineSpeech(draft, sequenceId), speech = lines.filter((l) => within(l.startMs, l.endMs));

  const at = (k: number) => Math.min(Math.max(0, total - 1), Math.round(fromMs + (toMs - fromMs) * k)), count = Math.min(4, Math.max(1, Math.round(number(args.frames) ?? 3)));
  const times = [...new Set(Array.from({ length: count }, (_, i) => at((i + 0.5) / count)))];
  // 正在重做的那段动效不算背景
  const scene = target && graphicOf(draft, target) ? hide(draft, sequenceId, target.id) : draft, covering = clips.filter(({ clip }) => clip !== target);
  const shots = total ? await captureFrames(scene, times, { sequenceId, height: 480, type: 'image/png' }) : [];
  signal.throwIfAborted();
  const [images, palette] = await Promise.all([Promise.all(shots.map((b) => ruled(b, canvas))), paletteFrom(shots)]);
  const faces = await Promise.race([facesAt(draft, sequenceId, covering.map((c) => c.clip), times), new Promise<null>((ok) => { setTimeout(() => ok(null), 20_000); })]).catch(() => null);

  const occupied = covering.flatMap(({ clip }) => {
    if (clip.type !== 'text' && clip.type !== 'sticker' && !graphicOf(draft, clip)) return [];
    const mid = Math.max(clip.startMs, Math.min(clipEnd(clip) - 1, (Math.max(fromMs, clip.startMs) + Math.min(toMs, clipEnd(clip))) / 2)), shown = resolveClip(draft, sequenceId, clip, mid);
    const size = clip.type === 'video' ? pictureSize(draft, clip) : services().content.measure(draft, shown as Extract<Clip, { type: 'text' | 'sticker' }>);
    const text = clip.type === 'text' ? clip.text.content.slice(0, 60) : clip.type === 'video' ? `动效 ${draft.assets[clip.assetId]?.name ?? ''}` : '';
    return [{ clipId: clip.id, type: clip.type === 'text' && clip.caption ? 'caption' : clip.type === 'video' ? 'graphic' : clip.type, ...(text ? { text } : {}), fromMs: rel(clip.startMs), toMs: rel(clipEnd(clip)), ...rect(boxBounds(clipBox(shown as Extract<Clip, { type: 'video' }>, canvas, size))) }];
  });
  const tracks = Object.values(draft.motions).flatMap((m) => {
    if (m.kind !== 'object') return [];
    const follow = { motionId: m.id, clipId: '' }, step = Math.max(1000 / canvas.fps, (toMs - fromMs) / 48), points = [];
    for (let t = fromMs; t < toMs; t += step) {
      const host = followHost(draft, sequenceId, follow, t);
      if (!host || t < host.startMs || t >= clipEnd(host)) continue;
      const a = targetOnCanvas(draft, sequenceId, follow, t), box = objectAt(m, clipToSourceTime(host, t - host.startMs)), asset = draft.assets[host.assetId];
      if (!a || !box || !asset?.width || !asset.height) continue;
      const side = a.size * Math.min(canvas.width, canvas.height), shape = Math.sqrt((box.width * asset.width) / Math.max(1e-6, box.height * asset.height));
      points.push({ ms: rel(t), x: r3(a.x + 0.5), y: r3(a.y + 0.5), w: r3(side * shape / canvas.width), h: r3(side / shape / canvas.height) });
    }
    return points.length > 1 ? [{ motionId: m.id, name: m.name, points }] : [];
  });
  const beats = clips.flatMap(({ clip }) => (clip.type === 'audio' ? clipBeats(draft, clip) : [])).filter((b) => b >= fromMs && b < toMs).map(rel);
  return reply({
    about: '所有 ms 都相对 fromMs，把动效放在 atMs = fromMs 时可直接当参数用。x、y、w、h 为画布像素，左上角为原点；tracks 里的例外，为占画布宽高的 0..1（中心点与宽高），可直接交给 kit 的 trackAt',
    canvas: { width: canvas.width, height: canvas.height, fps: canvas.fps }, fromMs, toMs, durationMs: toMs - fromMs, timelineEndMs: total,
    speech: speech.map((l) => ({ text: l.text, ms: rel(l.startMs), endMs: rel(l.endMs), ...(l.words.length ? { words: l.words.map((w) => [w.text, rel(w.startMs)]) } : {}) })),
    ...(missing.length ? { noTranscript: `${missing.join('、')} 还没有逐字稿，运行智能工具 analyze_assets 后才有逐词时间` } : {}),
    ...(beats.length ? { beats: beats.slice(0, 160) } : {}),
    clips: covering.filter(({ clip }) => clip.type === 'video' || clip.type === 'image' || clip.type === 'compound').map(({ clip, track }) => ({ clipId: clip.id, type: clip.type, name: 'assetId' in clip ? draft.assets[clip.assetId]?.name : clip.name, ...(track.main ? { main: true } : {}), fromMs: rel(clip.startMs), toMs: rel(clipEnd(clip)) })),
    occupied, faces: faces ? { atMs: faces.ms.map(rel), boxes: faces.boxes.map((f) => ({ ...f, atMs: rel(f.atMs) })) } : '这次没能找出人脸，请直接看附图',
    ...(tracks.length ? { tracks } : {}),
    ...(palette ? { palette } : {}),
    ...(target ? { target: { clipId: target.id, params: graphicOf(draft, target) ? describeGraphic(graphicOf(draft, target)!) : undefined } } : {}),
    frames: shots.length ? `附图依次为第 ${times.map(rel).join('、')} 毫秒，网格每格为画布宽高的 10%，边上标着像素` : '时间线上还没有画面',
  }, images);
}

/** 叠上标尺，方便说清位置 */
async function ruled(shot: Blob, canvas: { width: number; height: number }): Promise<Images[number]> {
  const image = await createImageBitmap(shot), { width, height } = image, c = new OffscreenCanvas(width, height), g = c.getContext('2d')!;
  g.drawImage(image, 0, 0);
  image.close();
  g.font = '600 11px sans-serif'; g.lineWidth = 1; g.textBaseline = 'top';
  const label = (text: string, x: number, y: number) => { g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.75)'; g.strokeText(text, x, y); g.fillStyle = '#fff'; g.fillText(text, x, y); g.lineWidth = 1; };
  for (let i = 1; i < 10; i++) for (const [ink, shift] of [['rgba(0,0,0,.28)', 1], ['rgba(255,255,255,.34)', 0]] as const) {
    const x = Math.round(width * i / 10) + 0.5 + shift, y = Math.round(height * i / 10) + 0.5 + shift;
    g.strokeStyle = ink; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, height); g.moveTo(0, y); g.lineTo(width, y); g.stroke();
  }
  for (let i = 2; i < 10; i += 2) { label(String(Math.round(canvas.width * i / 10)), width * i / 10 + 3, 2); label(String(Math.round(canvas.height * i / 10)), 3, height * i / 10 + 2); }
  return jpeg(await c.convertToBlob({ type: 'image/jpeg', quality: 0.82 }));
}
async function paletteFrom(shots: Blob[]) {
  if (!shots.length) return null;
  return paletteOf(await Promise.all(shots.map(async (b) => { const i = await createImageBitmap(b, { resizeWidth: 96, resizeHeight: 96, resizeQuality: 'medium' }), g = new OffscreenCanvas(96, 96).getContext('2d')!; g.drawImage(i, 0, 0); i.close(); return g.getImageData(0, 0, 96, 96); })));
}
/** 各时刻占画面最大的那段视频里的人脸，换算到画布像素 */
async function facesAt(draft: Draft, sequenceId: string, clips: Clip[], times: number[]): Promise<{ ms: number[]; boxes: (Rect & { atMs: number })[] } | null> {
  const { canvas } = draft, frames = services().media.createFrameSource(), boxes: (Rect & { atMs: number })[] = [];
  try {
    for (const t of times) {
      const [clip] = clips.filter((c): c is VideoClip => c.type === 'video' && !draft.assets[c.assetId]?.graphic && c.startMs <= t && clipEnd(c) > t).map((c) => ({ c, box: clipBox(resolveClip(draft, sequenceId, c, t), canvas, pictureSize(draft, c)) })).sort((a, b) => b.box.width * b.box.height - a.box.width * a.box.height).map((x) => x.c);
      const asset = clip && draft.assets[clip.assetId];
      if (!clip || !asset) continue;
      const sourceMs = clip.freezeMs ?? clipToSourceTime(clip, t - clip.startMs), frame = await frames.getFrame({ asset, sourceMs, stream: 'agent-context' });
      if (!frame) continue;
      const shown = resolveClip(draft, sequenceId, clip, t), size = pictureSize(draft, clip), box = clipBox(shown, canvas, size), shift = stabilizeAt(draft, clip, sourceMs);
      for (const face of await services().faces.getFaces({ clipId: clip.id, asset, sourceMs, frame })) {
        const b = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
        for (let i = 0; i + 1 < face.points.length; i += 2) {
          const p = sourceToPicture({ x: face.points[i]!, y: face.points[i + 1]! }, shown, size, shift), q = rotatePoint({ x: p.x * box.width, y: p.y * box.height }, box.rotation), x = box.cx + q.x, y = box.cy + q.y;
          b.left = Math.min(b.left, x); b.right = Math.max(b.right, x); b.top = Math.min(b.top, y); b.bottom = Math.max(b.bottom, y);
        }
        boxes.push({ atMs: t, ...rect(b) });
      }
    }
    return { ms: times, boxes };
  } finally { frames.dispose(); }
}
