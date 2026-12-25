import {
  buildScene, clipBox, forEachLayer, isPictureClip,
  type Asset, type Background, type Box, type Clip, type Draft, type Face, type PictureClip, type Scene, type SceneItem, type SceneLayer, type StickerClip, type TextClip,
} from '@opencut/core';
import type { FaceRequest, FrameRequest, MatteRequest, MediaFrame, RenderOptions, Renderer, RendererDeps } from '@/contracts';
import { motionOf, type Motion } from './animations.ts';
import { isBeautified, placeFaces } from './beauty.ts';
import { Device, type Target } from './device.ts';
import type { GradeInput } from './grade.ts';
import { readCube, type Lut } from './lut.ts';
import { Painter, parseColor, type Surface } from './painter.ts';
import { reportProblem } from './problems.ts';
import { coverIndex, settle, visibleScene } from './visibility.ts';

type ContentLayer = SceneLayer<TextClip | StickerClip>;
type PictureLayer = SceneLayer<PictureClip>;
/** 一个图层所需的外部输入，在绘制开始前全部上传好 */
interface Inputs { frames: Map<SceneLayer, Surface | null>; mattes: Map<SceneLayer, Surface>; faces: Map<SceneLayer, readonly Face[]>; background: Map<string, Surface>; luts: Map<string, Lut> }
interface Job { layer: SceneLayer; request: FrameRequest; matte: Omit<MatteRequest, 'frame'> | null; faces: Omit<FaceRequest, 'frame'> | null }

const isContent = (l: SceneLayer): l is ContentLayer => l.clip.type === 'text' || l.clip.type === 'sticker';
const isPicture = (l: SceneLayer): l is PictureLayer => isPictureClip(l.clip);
const emptyInputs = (): Inputs => ({ frames: new Map(), mattes: new Map(), faces: new Map(), background: new Map(), luts: new Map() });
const RESTORE_TIMEOUT_MS = 8000;
/** 遮挡即将结束时提前解码下面的画面，露出时不卡顿 */
const REVEAL_MS = 1500;

export class WebglRenderer implements Renderer {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private readonly deps: RendererDeps;
  private readonly device: Device;
  private readonly painter: Painter;
  private readonly luts = new Map<string, { lut: Lut | null; ready: Promise<Lut | null> }>();
  private readonly listeners = new Set<() => void>();
  private queue: Promise<void> = Promise.resolve();
  private size = { width: 2, height: 2 };
  private warmed: Draft | null = null;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas, deps: RendererDeps) {
    this.canvas = canvas; this.deps = deps;
    this.device = new Device(canvas, () => { this.warmed = null; for (const l of this.listeners) l(); });
    this.painter = new Painter(this.device, deps.catalog);
  }
  /** 只记录尺寸，下次绘制时才改画布：改画布会清空画面，提前改会闪烁 */
  resize(width: number, height: number): void { this.size = { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) }; }

  render(draft: Draft, sequenceId: string, timeMs: number, options: RenderOptions = {}): Promise<void> {
    const run = async () => {
      if (this.disposed) return;
      await this.available();
      const full = settle(buildScene(draft, sequenceId, timeMs), options), inputs = emptyInputs();
      // 打开草稿的第一帧只编译它自己用到的着色器，其余的排在其后，画面因此更早出现
      if (this.warmed) this.warm(draft);
      const solid = (l: SceneLayer) => !this.seeThrough(l), known = this.translucent.size;
      let scene = visibleScene(full, options.hiddenClipIds, solid);
      await this.gather(draft, scene, options, inputs);
      // 旧草稿没有记下素材带透明：解出画面才知道，补画它下面的内容
      if (scene !== full && this.translucent.size > known) { scene = visibleScene(full, options.hiddenClipIds, solid); await this.gather(draft, scene, options, inputs); }
      // 盖住画面的素材丢失或损坏时，改画它下面的内容
      if (scene !== full && this.jobs(scene).some((j) => !inputs.frames.get(j.layer))) { scene = visibleScene(full, options.hiddenClipIds, () => false); await this.gather(draft, scene, options, inputs); }
      if (!this.disposed) { this.draw(draft, scene, options, inputs); this.warm(draft); }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }
  /** 等齐一个画面需要的全部输入 */
  private async gather(draft: Draft, scene: Scene, options: RenderOptions, inputs: Inputs): Promise<void> {
    const content: ContentLayer[] = [], jobs: Promise<unknown>[] = [];
    visit(scene, (l) => { if (isContent(l)) content.push(l); });
    if (content.length) jobs.push(this.deps.content.prepare(draft, content));
    for (const job of this.jobs(scene, options)) jobs.push(this.load(job, inputs));
    for (const request of this.backgrounds(draft, scene)) jobs.push(this.deps.frames.getFrame(request).then((f) => { const s = f && this.uploadFrame(request, f); if (s) inputs.background.set(request.asset.id, s); }));
    for (const id of lutIds(scene)) jobs.push(this.loadLut(draft, id).then((lut) => { if (lut) inputs.luts.set(id, lut); }));
    await Promise.all(jobs);
  }
  private async load({ layer, request, matte, faces }: Job, inputs: Inputs): Promise<void> {
    const frame = await this.deps.frames.getFrame(request);
    // 帧在同一解码流的下一次请求前才有效，拿到即上传
    if (!frame || this.disposed) return;
    const surface = this.uploadFrame(request, frame);
    inputs.frames.set(layer, surface);
    if (!surface) return;
    // 两者都会立即从这一帧取走所需的小图，之后各自计算
    const [mask, found] = await Promise.all([matte && this.deps.mattes.getMatte({ ...matte, frame }), faces && this.deps.faces.getFaces({ ...faces, frame })]);
    if (found) inputs.faces.set(layer, found);
    const uploaded = mask && this.device.upload(`matte:${request.stream}`, mask.key, mask.source, mask);
    if (uploaded) inputs.mattes.set(layer, { texture: uploaded, width: mask.width, height: mask.height, rotation: 0 });
  }

  renderNow(draft: Draft, sequenceId: string, timeMs: number, options: RenderOptions = {}): boolean {
    if (this.disposed || this.device.lost) return false;
    const full = settle(buildScene(draft, sequenceId, timeMs), options), uploaded = (l: SceneLayer) => l.asset !== null && !this.seeThrough(l) && this.device.latest(`frame:${l.clip.id}`, owner(l.asset)) !== null;
    const scene = visibleScene(full, options.hiddenClipIds, uploaded), inputs = emptyInputs(), content: ContentLayer[] = [];
    if (scene !== full) {
      const cover = full.items[coverIndex(full, options.hiddenClipIds, uploaded)];
      if (cover?.kind === 'layer' && cover.layer.clip.durationMs - cover.layer.localMs < REVEAL_MS) for (const { request } of this.jobs({ ...full, items: full.items.slice(0, full.items.indexOf(cover)) })) this.deps.frames.peekFrame(request);
    }
    let ready = true;
    this.warm(draft);
    visit(scene, (l) => { if (isContent(l)) content.push(l); });
    if (content.length) void this.deps.content.prepare(draft, content).catch(() => undefined);
    for (const { layer, request, matte, faces } of this.jobs(scene, options)) {
      const known = this.seeThrough(layer), frame = this.deps.frames.peekFrame(request);
      const surface = frame ? this.uploadFrame(request, frame) : this.previous(request);
      if (!frame || !surface) ready = false;
      // 刚发现它带透明，下面的内容这一次没画
      if (!known && this.seeThrough(layer)) ready = false;
      inputs.frames.set(layer, surface);
      if (faces && frame) { const found = this.deps.faces.peekFaces({ ...faces, frame }); if (found) inputs.faces.set(layer, found); else ready = false; }
      if (!matte || !frame) continue;
      const mask = this.deps.mattes.peekMatte({ ...matte, frame });
      const texture = mask ? this.device.upload(`matte:${request.stream}`, mask.key, mask.source, mask) : this.device.latest(`matte:${request.stream}`, '')?.texture;
      if (texture) inputs.mattes.set(layer, { texture, width: mask?.width ?? 1, height: mask?.height ?? 1, rotation: 0 });
      if (!mask) ready = false;
    }
    for (const request of this.backgrounds(draft, scene)) {
      const f = this.deps.frames.peekFrame(request), s = f && this.uploadFrame(request, f);
      if (s) inputs.background.set(request.asset.id, s); else ready = false;
    }
    for (const id of lutIds(scene)) { void this.loadLut(draft, id); const l = this.luts.get(lutKey(draft, id))?.lut; if (l) inputs.luts.set(id, l); else ready = false; }
    this.draw(draft, scene, options, inputs);
    return ready;
  }

  // ---------- 输入 ----------

  /** 同一片段在画面中出现多次且时刻不同（复合片段被复用时），各用一条解码流 */
  private jobs(scene: Scene, options: RenderOptions = {}): Job[] {
    const jobs: Job[] = [], seen = new Map<string, number[]>();
    visit(scene, (layer) => {
      const { clip, asset, sourceMs } = layer;
      if ((clip.type !== 'video' && clip.type !== 'image') || !asset) return;
      const times = seen.get(clip.id) ?? [];
      let n = times.indexOf(sourceMs);
      if (n < 0) n = times.push(sourceMs) - 1;
      seen.set(clip.id, times);
      jobs.push({
        layer, request: { asset, sourceMs, stream: n ? `${clip.id}#${n}` : clip.id },
        faces: !options.bypassLooks && isBeautified(clip.beauty) ? { clipId: clip.id, asset, sourceMs } : null,
        matte: clip.cutout ? { clipId: clip.id, target: clip.cutout.target, asset, sourceMs } : null,
      });
    });
    return jobs;
  }
  private backgrounds(draft: Draft, scene: Scene): FrameRequest[] {
    return backgroundsOf(draft, scene).flatMap((background) => {
      const asset = background.type === 'image' ? draft.assets[background.assetId] : undefined;
      return asset ? [{ asset, sourceMs: 0, stream: `background:${asset.id}` }] : [];
    });
  }
  /** 解码后才发现带透明通道的视频 */
  private readonly translucent = new Set<string>();
  private seeThrough({ asset }: SceneLayer): boolean { return asset?.type === 'video' && (asset.hasAlpha === true || (this.translucent.size > 0 && this.translucent.has(owner(asset)))); }
  private uploadFrame(request: FrameRequest, f: MediaFrame): Surface | null {
    if (request.asset.type === 'video' && !request.asset.hasAlpha && typeof VideoFrame !== 'undefined' && f.source instanceof VideoFrame && /A/.test(f.source.format ?? '')) this.translucent.add(owner(request.asset));
    const texture = this.device.upload(`frame:${request.stream}`, `${owner(request.asset)}|${f.key}`, f.source, sourceSize(f), owner(request.asset));
    if (texture) this.shapes.set(request.stream, { width: f.width, height: f.height, rotation: f.rotation });
    return texture && { texture, width: f.width, height: f.height, rotation: f.rotation };
  }
  private readonly shapes = new Map<string, { width: number; height: number; rotation: number }>();
  /** 新帧还没解出来时保持上一帧，避免闪黑 */
  private previous(request: FrameRequest): Surface | null {
    const last = this.device.latest(`frame:${request.stream}`, owner(request.asset)), shape = this.shapes.get(request.stream);
    return last && shape ? { texture: last.texture, ...shape } : null;
  }
  private loadLut(draft: Draft, assetId: string): Promise<Lut | null> {
    const key = lutKey(draft, assetId), asset = draft.assets[assetId];
    if (!asset) return Promise.resolve(null);
    let entry = this.luts.get(key);
    if (!entry) {
      entry = { lut: null, ready: this.deps.files.get(asset).then(async (b) => {
        const r = b ? readCube(await b.text()) : { error: '文件已丢失，请重新导入' };
        if ('lut' in r) return r.lut;
        reportProblem(key, `LUT「${asset.name}」没有生效：${r.error}`);
        return null;
      }).catch(() => null) };
      this.luts.set(key, entry);
      const e = entry;
      void e.ready.then((l) => { e.lut = l; });
    }
    return entry.ready;
  }
  /** 草稿变化时，提前在后台编译用到的着色器，播放到该处时不卡顿 */
  private warm(draft: Draft): void {
    if (this.warmed === draft) return;
    this.warmed = draft;
    for (const tracks of [draft.tracks, ...Object.values(draft.compounds).map((c) => c.tracks)]) for (const t of tracks) for (const c of t.clips) {
      if (c.type === 'effect') this.painter.warm(c.resourceId);
      else if (isPictureClip(c)) { if (c.transition) this.painter.warm(c.transition.resourceId); for (const e of c.effects) this.painter.warm(e.resourceId); }
    }
  }
  private async available(): Promise<void> {
    if (!this.device.lost) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(new Error('显卡设备已断开，请重试')); }, RESTORE_TIMEOUT_MS);
      const off = this.onRestored(() => { clearTimeout(timer); off(); resolve(); });
    });
  }

  // ---------- 绘制 ----------

  private draw(draft: Draft, scene: Scene, options: RenderOptions, inputs: Inputs): void {
    if (this.device.lost) return;
    const { canvas, size } = this;
    if (canvas.width !== size.width || canvas.height !== size.height) { canvas.width = size.width; canvas.height = size.height; }
    try {
      const screen = this.compose(draft, scene, options, inputs, true);
      if (screen.framebuffer) this.painter.present(screen);
    } finally { this.pictures.clear(); this.device.endFrame(size.width * size.height * 4); }
  }
  /** final 为整幅成片：不再有步骤要读回画面后，其余内容直接画到画布，省去最后的整幅拷贝 */
  private compose(draft: Draft, scene: Scene, options: RenderOptions, inputs: Inputs, final = false): Target {
    const { device, painter } = this, { width, height } = this.size, main = scene.background ? mainTransition(draft, scene) : null;
    const reader = final ? scene.items.findLastIndex((i) => readsBack(i, main, options)) : scene.items.length;
    let target = reader < 0 ? device.screen() : device.acquire(width, height);
    if (main || !scene.background) device.clear(target, scene.background ? [0, 0, 0, 1] : [0, 0, 0, 0]);
    else this.background(draft, scene, scene.background, scene.backgroundLayer, options, inputs, target);
    for (const [index, item] of scene.items.entries()) {
      if (item.kind === 'transition') {
        // 主轨转场时整幅画面（连同各自的背景）一起运动；画中画只有片段自身参与
        const [from, to] = [item.from, item.to].map((l) => {
          if (item !== main) return this.paint(draft, scene, l, options, inputs, device.cleared(width, height), 'normal');
          const t = device.acquire(width, height);
          this.background(draft, scene, backgroundOf(draft, l), l, options, inputs, t);
          return this.paint(draft, scene, l, options, inputs, t);
        }) as [Target, Target];
        const { resourceId, params } = item.transition, host = (item.progress < 0.5 ? item.from : item.to).clip, mode = item !== main && isPictureClip(host) ? host.blendMode : 'normal';
        const mixed = painter.transition(from, to, resourceId, params, item.progress, mode === 'normal' ? target : undefined);
        device.release(from, to);
        if (mixed !== target) { target = painter.blend(target, mixed, mode, 1); device.release(mixed); }
        continue;
      }
      const { layer } = item, { clip } = layer;
      if (options.hiddenClipIds?.has(clip.id)) continue;
      if (clip.type === 'effect' || clip.type === 'filter' || clip.type === 'adjustment') {
        if (options.bypassLooks) continue;
        const into = index === reader ? device.screen() : undefined;
        const next = clip.type === 'effect' ? painter.effect(target, clip.resourceId, clip.params, layer.localMs, clip.durationMs, into)
          : painter.grade(target, this.gradeOf(draft, layer, clip.type === 'filter' ? null : clip.color, clip.type === 'filter' ? clip : null, inputs), into);
        if (next) { device.release(target); target = next; }
      } else target = this.paint(draft, scene, layer, options, inputs, target);
    }
    return target;
  }
  private background(draft: Draft, scene: Scene, background: Background, layer: SceneLayer | null, options: RenderOptions, inputs: Inputs, target: Target): void {
    const { painter, device } = this;
    if (background.type === 'color') { const [r, g, b, a] = parseColor(background.color); device.clear(target, [r * a, g * a, b * a, a]); return; }
    device.clear(target, [0, 0, 0, 1]);
    if (background.type === 'image') { const s = inputs.background.get(background.assetId); if (s) painter.cover(target, s, 0); return; }
    if (!layer || !isPicture(layer)) return;
    const { clip } = layer, frame = inputs.frames.get(layer);
    // 没有调色等处理时直接取素材去模糊；有处理时与正文共用同一份画面
    if (frame && this.isRaw(layer, options, inputs)) { painter.cover(target, frame, background.amount, { crop: clip.crop, flip: clip.flip, shift: layer.stabilize }); return; }
    const picture = this.picture(draft, scene, layer, options, inputs);
    if (!picture) return;
    this.pictures.set(layer, picture);
    painter.cover(target, { texture: picture.texture, width: picture.width, height: picture.height, rotation: 0 }, background.amount);
  }
  private gradeOf(draft: Draft, layer: SceneLayer, color: GradeInput['color'], filter: GradeInput['filter'], inputs: Inputs): GradeInput {
    const id = color?.lut?.assetId, lut = id ? inputs.luts.get(id) : undefined;
    return { color, filter, lut: id && lut ? { key: lutKey(draft, id), lut } : null, seed: Math.floor(layer.localMs / 41) % 997 };
  }

  /** 画面可以直接取自素材，不需要先处理到中间图 */
  private isRaw(layer: PictureLayer, options: RenderOptions, inputs: Inputs): boolean {
    const { clip } = layer;
    if (layer.children || clip.chromaKey || clip.cutout) return false;
    return options.bypassLooks === true || !(clip.color || clip.filter || clip.effects.some((e) => e.enabled) || inputs.faces.get(layer)?.length);
  }
  /** 画虚化背景时处理好的片段画面，留给随后的正文使用 */
  private readonly pictures = new Map<SceneLayer, Target>();
  /** 片段自身的画面：取素材 → 防抖裁剪翻转 → 抠图 → 美颜 → 调色 → 特效。尺寸为它在输出中所占的像素 */
  private picture(draft: Draft, scene: Scene, layer: PictureLayer, options: RenderOptions, inputs: Inputs): Target | null {
    const done = this.pictures.get(layer);
    if (done) { this.pictures.delete(layer); return done; }
    const { painter, device } = this, { clip } = layer;
    const inner = layer.children ? this.compose(draft, layer.children, options, inputs) : null;
    const source: Surface | null = inner ? { texture: inner.texture, width: scene.width, height: scene.height, rotation: 0 } : inputs.frames.get(layer) ?? null;
    if (!source) return null;
    const box = clipBox(clip, scene, source), k = this.size.width / scene.width, limit = Math.max(this.size.width, this.size.height) * 1.5;
    const long = Math.max(1, box.width * k, box.height * k);
    // 缩放动画中每帧尺寸都不同：取整到档位，避免反复申请显存
    const wanted = 'transform.scale' in clip.keyframes || clip.follow ? Math.ceil(long / 128) * 128 : long, shrink = Math.min(wanted, Math.max(limit, 1)) / long;
    let current = device.acquire(Math.max(2, box.width * k * shrink), Math.max(2, box.height * k * shrink));
    painter.source(source, clip, current, layer.stabilize);
    device.release(inner);
    const step = (next: Target | null) => { if (next) { device.release(current); current = next; } };
    if (clip.chromaKey) step(painter.chromaKey(current, clip.chromaKey));
    const matte = clip.cutout && inputs.mattes.get(layer);
    if (clip.cutout && matte) step(painter.cutout(current, matte, clip, clip.cutout, source, layer.stabilize));
    if (!options.bypassLooks) {
      const faces = inputs.faces.get(layer);
      if (faces?.length && clip.type !== 'compound' && clip.beauty) step(painter.beauty(current, placeFaces(faces, clip, source, layer.stabilize, current), clip.beauty));
      if (clip.color || clip.filter) step(painter.grade(current, this.gradeOf(draft, layer, clip.color, clip.filter, inputs)));
      for (const e of clip.effects) if (e.enabled) step(painter.effect(current, e.resourceId, e.params, layer.localMs, clip.durationMs));
    }
    if (clip.cutout?.outline && matte) step(painter.outline(current, clip.cutout.outline));
    return current;
  }
  /** 把一个图层画到目标上，返回新的目标（特殊混合模式需要换一张） */
  private paint(draft: Draft, scene: Scene, layer: SceneLayer, options: RenderOptions, inputs: Inputs, target: Target, mode = 'blendMode' in layer.clip ? layer.clip.blendMode : 'normal'): Target {
    const { painter, device } = this, { clip } = layer;
    if (options.hiddenClipIds?.has(clip.id)) return target;
    const motion = motionOf(layer.animations);
    let surface: Surface | null = null, box: Box, owned: Target | null = null, direct = false;
    if (isContent(layer)) {
      const raster = this.deps.content.render(draft, layer, this.size);
      if (!raster) return target;
      const texture = device.upload(`content:${clip.id}`, raster.key, raster.source, raster), t = layer.clip.transform;
      if (!texture) return target;
      surface = { texture, width: raster.width, height: raster.height, rotation: 0 };
      const flip = layer.clip.type === 'sticker' ? layer.clip.flip : { horizontal: false, vertical: false };
      const width = (raster.width / raster.resolution) * t.scale * t.stretchX, height = (raster.height / raster.resolution) * t.scale * t.stretchY, a = (t.rotation * Math.PI) / 180;
      // 内容框中心不一定在位图中心；翻转后偏移也随之镜像
      const dx = (0.5 - raster.originX / raster.width) * width * (flip.horizontal ? -1 : 1), dy = (0.5 - raster.originY / raster.height) * height * (flip.vertical ? -1 : 1);
      box = { cx: scene.width * (0.5 + t.x) + dx * Math.cos(a) - dy * Math.sin(a), cy: scene.height * (0.5 + t.y) + dx * Math.sin(a) + dy * Math.cos(a), width, height, rotation: t.rotation };
    } else if (isPicture(layer)) {
      const c = layer.clip, frame = inputs.frames.get(layer);
      if (frame && this.isRaw(layer, options, inputs)) { surface = frame; direct = true; box = clipBox(c, scene, frame); }
      else {
        owned = this.picture(draft, scene, layer, options, inputs);
        if (!owned) return target;
        box = clipBox(c, scene, layer.children ? scene : frame!);
        surface = { texture: owned.texture, width: owned.width, height: owned.height, rotation: 0 };
      }
    } else return target;
    const opacity = 'opacity' in clip ? clip.opacity : 1, picture = isPictureClip(clip) ? clip : null;
    const quad = { surface, box, scene, motion, opacity, masks: picture?.masks ?? [], crop: direct ? picture!.crop : null, shift: direct ? layer.stabilize : null, flip: direct || clip.type === 'sticker' ? (clip as PictureClip | StickerClip).flip : null };
    if (mode === 'normal' && motion.blur <= 0) painter.layer(target, quad);
    else {
      let own = device.cleared(target.width, target.height);
      painter.layer(own, quad);
      if (motion.blur > 0) { const s = painter.blur(own, motion.blur * Math.min(box.width, box.height) * (this.size.width / scene.width)); device.release(own); own = s; }
      target = painter.blend(target, own, mode, 1);
      device.release(own);
    }
    device.release(owned);
    return target;
  }

  readPixel(x: number, y: number): [number, number, number, number] {
    const { gl } = this.device, h = gl.drawingBufferHeight, w = gl.drawingBufferWidth;
    const out = this.device.readPixel(Math.min(w - 1, Math.max(0, Math.floor(x))), h - 1 - Math.min(h - 1, Math.max(0, Math.floor(y))));
    return [out[0]!, out[1]!, out[2]!, out[3]!];
  }
  onRestored(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  dispose(): void { if (this.disposed) return; this.disposed = true; this.listeners.clear(); this.device.dispose(); }
}

type TransitionItem = Extract<SceneItem, { kind: 'transition' }>;
const backgroundOf = (draft: Draft, l: SceneLayer): Background => ('background' in l.clip ? l.clip.background : null) ?? draft.canvas.background;
const mainTracks = new WeakMap<Draft, ReadonlySet<string>>();
/** 正在进行的主轨转场。只有主轨片段决定画布背景，因此以轨道归属判断 */
function mainTransition(draft: Draft, scene: Scene): TransitionItem | null {
  const item = scene.items.find((i): i is TransitionItem => i.kind === 'transition');
  if (!item) return null;
  let main = mainTracks.get(draft);
  if (!main) mainTracks.set(draft, (main = new Set([draft.tracks, ...Object.values(draft.compounds).map((c) => c.tracks)].flatMap((tracks) => tracks.filter((t) => t.main).map((t) => t.id)))));
  return scene.items.find((i): i is TransitionItem => i.kind === 'transition' && main.has(i.trackId)) ?? null;
}
/** 这一步要读回已画好的画面（整幅特效、特殊混合），它之前不能直接画到画布上 */
function readsBack(item: SceneItem, main: TransitionItem | null, options: RenderOptions): boolean {
  const special = (l: SceneLayer) => 'blendMode' in l.clip && l.clip.blendMode !== 'normal';
  if (item.kind === 'transition') return item !== main && (special(item.from) || special(item.to));
  const { clip } = item.layer;
  return clip.type === 'effect' || clip.type === 'filter' || clip.type === 'adjustment' ? !options.bypassLooks : special(item.layer);
}
/** 当前画面用到的背景 */
function backgroundsOf(draft: Draft, scene: Scene): Background[] {
  if (!scene.background) return [];
  const t = mainTransition(draft, scene);
  return t ? [backgroundOf(draft, t.from), backgroundOf(draft, t.to)] : [scene.background];
}
function visit(scene: Scene, fn: (l: SceneLayer) => void): void { forEachLayer(scene, fn); }
const sources = new WeakMap<Asset, string>();
/** 素材内容的标识。草稿中的对象不会就地改变，每个只需算一次 */
function owner(asset: Asset): string {
  let key = sources.get(asset);
  if (key === undefined) sources.set(asset, (key = JSON.stringify(asset.source)));
  return key;
}
const lutKey = (draft: Draft, id: string) => { const asset = draft.assets[id]; return asset ? owner(asset) : id; };
function lutIds(scene: Scene): Set<string> {
  const ids = new Set<string>();
  visit(scene, ({ clip }: { clip: Clip }) => { if ('color' in clip && clip.color?.lut) ids.add(clip.color.lut.assetId); });
  return ids;
}
/** 上传用的原始像素尺寸（未旋转） */
const sourceSize = (f: MediaFrame) => (f.rotation % 180 ? { width: f.height, height: f.width } : { width: f.width, height: f.height });
export type { Motion };
