import {
  buildScene, clipBox, forEachLayer, isPictureClip,
  type Background, type Box, type Clip, type Draft, type PictureClip, type Scene, type SceneItem, type SceneLayer, type StickerClip, type TextClip,
} from '@opencut/core';
import type { FrameRequest, MatteRequest, MediaFrame, RenderOptions, Renderer, RendererDeps } from '@/contracts';
import { motionOf, type Motion } from './animations.ts';
import { Device, type Target } from './device.ts';
import type { GradeInput } from './grade.ts';
import { parseCube, type Lut } from './lut.ts';
import { Painter, type Surface } from './painter.ts';

type ContentLayer = SceneLayer<TextClip | StickerClip>;
type PictureLayer = SceneLayer<PictureClip>;
/** 一个图层所需的外部输入，在绘制开始前全部上传好 */
interface Inputs { frames: Map<SceneLayer, Surface | null>; mattes: Map<SceneLayer, Surface>; background: Map<string, Surface>; luts: Map<string, Lut> }
interface Job { layer: SceneLayer; request: FrameRequest; matte: Omit<MatteRequest, 'frame'> | null }

const isContent = (l: SceneLayer): l is ContentLayer => l.clip.type === 'text' || l.clip.type === 'sticker';
const isPicture = (l: SceneLayer): l is PictureLayer => isPictureClip(l.clip);
const emptyInputs = (): Inputs => ({ frames: new Map(), mattes: new Map(), background: new Map(), luts: new Map() });
const RESTORE_TIMEOUT_MS = 8000;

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
      const scene = buildScene(draft, sequenceId, timeMs), inputs = emptyInputs(), content: ContentLayer[] = [], jobs: Promise<unknown>[] = [];
      this.warm(draft);
      visit(scene, (l) => { if (isContent(l)) content.push(l); });
      if (content.length) jobs.push(this.deps.content.prepare(draft, content));
      for (const job of this.jobs(scene)) jobs.push(this.load(job, inputs));
      for (const request of this.backgrounds(draft, scene)) jobs.push(this.deps.frames.getFrame(request).then((f) => { const s = f && this.uploadFrame(request, f); if (s) inputs.background.set(request.asset.id, s); }));
      for (const id of lutIds(scene)) jobs.push(this.loadLut(draft, id).then((lut) => { if (lut) inputs.luts.set(id, lut); }));
      await Promise.all(jobs);
      if (!this.disposed) this.draw(draft, scene, options, inputs);
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }
  private async load({ layer, request, matte }: Job, inputs: Inputs): Promise<void> {
    const frame = await this.deps.frames.getFrame(request);
    // 帧在同一解码流的下一次请求前才有效，拿到即上传
    if (!frame || this.disposed) return;
    const surface = this.uploadFrame(request, frame);
    inputs.frames.set(layer, surface);
    if (!matte || !surface) return;
    const mask = await this.deps.mattes.getMatte({ ...matte, frame });
    const uploaded = mask && this.device.upload(`matte:${request.stream}`, mask.key, mask.source, mask);
    if (uploaded) inputs.mattes.set(layer, { texture: uploaded, width: mask.width, height: mask.height, rotation: 0 });
  }

  renderNow(draft: Draft, sequenceId: string, timeMs: number, options: RenderOptions = {}): boolean {
    if (this.disposed || this.device.lost) return false;
    const scene = buildScene(draft, sequenceId, timeMs), inputs = emptyInputs(), content: ContentLayer[] = [];
    let ready = true;
    this.warm(draft);
    visit(scene, (l) => { if (isContent(l)) content.push(l); });
    if (content.length) void this.deps.content.prepare(draft, content).catch(() => undefined);
    for (const { layer, request, matte } of this.jobs(scene)) {
      const frame = this.deps.frames.peekFrame(request);
      const surface = frame ? this.uploadFrame(request, frame) : this.previous(request);
      if (!frame || !surface) ready = false;
      inputs.frames.set(layer, surface);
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
  private jobs(scene: Scene): Job[] {
    const jobs: Job[] = [], seen = new Map<string, number[]>();
    visit(scene, (layer) => {
      const { clip, asset, sourceMs } = layer;
      if ((clip.type !== 'video' && clip.type !== 'image') || !asset) return;
      const times = seen.get(clip.id) ?? [];
      let n = times.indexOf(sourceMs);
      if (n < 0) n = times.push(sourceMs) - 1;
      seen.set(clip.id, times);
      jobs.push({ layer, request: { asset, sourceMs, stream: n ? `${clip.id}#${n}` : clip.id }, matte: clip.cutout ? { clipId: clip.id, target: clip.cutout.target, assetId: asset.id, sourceMs } : null });
    });
    return jobs;
  }
  private backgrounds(draft: Draft, scene: Scene): FrameRequest[] {
    return backgroundsOf(draft, scene).flatMap((background) => {
      const asset = background.type === 'image' ? draft.assets[background.assetId] : undefined;
      return asset ? [{ asset, sourceMs: 0, stream: `background:${asset.id}` }] : [];
    });
  }
  private owner(r: FrameRequest): string { return JSON.stringify(r.asset.source); }
  private uploadFrame(request: FrameRequest, f: MediaFrame): Surface | null {
    const texture = this.device.upload(`frame:${request.stream}`, `${this.owner(request)}|${f.key}`, f.source, sourceSize(f), this.owner(request));
    if (texture) this.shapes.set(request.stream, { width: f.width, height: f.height, rotation: f.rotation });
    return texture && { texture, width: f.width, height: f.height, rotation: f.rotation };
  }
  private readonly shapes = new Map<string, { width: number; height: number; rotation: number }>();
  /** 新帧还没解出来时保持上一帧，避免闪黑 */
  private previous(request: FrameRequest): Surface | null {
    const last = this.device.latest(`frame:${request.stream}`, this.owner(request)), shape = this.shapes.get(request.stream);
    return last && shape ? { texture: last.texture, ...shape } : null;
  }
  private loadLut(draft: Draft, assetId: string): Promise<Lut | null> {
    const key = lutKey(draft, assetId), asset = draft.assets[assetId];
    if (!asset) return Promise.resolve(null);
    let entry = this.luts.get(key);
    if (!entry) {
      entry = { lut: null, ready: this.deps.files.get(asset).then(async (b) => (b ? parseCube(await b.text()) : null)).catch(() => null) };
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
      this.painter.present(this.compose(draft, scene, options, inputs));
    } finally { this.device.endFrame(size.width * size.height * 4); }
  }
  private compose(draft: Draft, scene: Scene, options: RenderOptions, inputs: Inputs): Target {
    const { device, painter } = this;
    const blank = () => device.cleared(this.size.width, this.size.height), main = scene.background ? mainTransition(draft, scene) : null;
    let target = blank();
    if (main) painter.fill(target, '#000000');
    else if (scene.background) this.background(draft, scene, scene.background, scene.backgroundLayer, options, inputs, target);
    for (const item of scene.items) {
      if (item.kind === 'transition') {
        // 主轨转场时整幅画面（连同各自的背景）一起运动；画中画只有片段自身参与
        const [from, to] = [item.from, item.to].map((l) => {
          const t = blank();
          if (item !== main) return this.paint(draft, scene, l, options, inputs, t, 'normal');
          this.background(draft, scene, backgroundOf(draft, l), l, options, inputs, t);
          return this.paint(draft, scene, l, options, inputs, t);
        }) as [Target, Target];
        const mixed = painter.transition(from, to, item.transition.resourceId, item.transition.params, item.progress), host = (item.progress < 0.5 ? item.from : item.to).clip;
        device.release(from, to);
        target = painter.blend(target, mixed, item !== main && isPictureClip(host) ? host.blendMode : 'normal', 1);
        device.release(mixed);
        continue;
      }
      const { layer } = item, { clip } = layer;
      if (options.hiddenClipIds?.has(clip.id)) continue;
      if (clip.type === 'effect' || clip.type === 'filter' || clip.type === 'adjustment') {
        if (options.bypassLooks) continue;
        const next = clip.type === 'effect' ? painter.effect(target, clip.resourceId, clip.params, layer.localMs, clip.durationMs)
          : painter.grade(target, this.gradeOf(draft, layer, clip.type === 'filter' ? null : clip.color, clip.type === 'filter' ? clip : null, inputs));
        if (next) { device.release(target); target = next; }
      } else target = this.paint(draft, scene, layer, options, inputs, target);
    }
    return target;
  }
  private background(draft: Draft, scene: Scene, background: Background, layer: SceneLayer | null, options: RenderOptions, inputs: Inputs, target: Target): void {
    const { painter, device } = this;
    painter.fill(target, background.type === 'color' ? background.color : '#000000');
    if (background.type === 'image') { const s = inputs.background.get(background.assetId); if (s) painter.cover(target, s, 0); }
    if (background.type !== 'blur') return;
    const picture = layer && isPicture(layer) ? this.picture(draft, scene, layer, options, inputs) : null;
    if (picture) painter.cover(target, { texture: picture.texture, width: picture.width, height: picture.height, rotation: 0 }, background.amount);
    device.release(picture);
  }
  private gradeOf(draft: Draft, layer: SceneLayer, color: GradeInput['color'], filter: GradeInput['filter'], inputs: Inputs): GradeInput {
    const id = color?.lut?.assetId, lut = id ? inputs.luts.get(id) : undefined;
    return { color, filter, lut: id && lut ? { key: lutKey(draft, id), lut } : null, seed: Math.floor(layer.localMs / 41) % 997 };
  }

  /** 片段自身的画面：取素材 → 裁剪翻转 → 抠图 → 调色 → 特效。尺寸为它在输出中所占的像素 */
  private picture(draft: Draft, scene: Scene, layer: PictureLayer, options: RenderOptions, inputs: Inputs): Target | null {
    const { painter, device } = this, { clip } = layer;
    const inner = layer.children ? this.compose(draft, layer.children, options, inputs) : null;
    const source: Surface | null = inner ? { texture: inner.texture, width: scene.width, height: scene.height, rotation: 0 } : inputs.frames.get(layer) ?? null;
    if (!source) return null;
    const box = clipBox(clip, scene, source), k = this.size.width / scene.width, limit = Math.max(this.size.width, this.size.height) * 1.5;
    const shrink = Math.min(1, limit / Math.max(1, box.width * k, box.height * k));
    let current = device.acquire(Math.max(2, box.width * k * shrink), Math.max(2, box.height * k * shrink));
    painter.source(source, clip, current);
    device.release(inner);
    const step = (next: Target | null) => { if (next) { device.release(current); current = next; } };
    if (clip.chromaKey) step(painter.chromaKey(current, clip.chromaKey));
    const matte = clip.cutout && inputs.mattes.get(layer);
    if (clip.cutout && matte) step(painter.cutout(current, matte, clip, clip.cutout, source));
    if (!options.bypassLooks) {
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
      const looks = !options.bypassLooks && (c.color || c.filter || c.effects.some((e) => e.enabled));
      if (frame && !looks && !c.chromaKey && !c.cutout && !layer.children) { surface = frame; direct = true; box = clipBox(c, scene, frame); }
      else {
        owned = this.picture(draft, scene, layer, options, inputs);
        if (!owned) return target;
        box = clipBox(c, scene, layer.children ? scene : frame!);
        surface = { texture: owned.texture, width: owned.width, height: owned.height, rotation: 0 };
      }
    } else return target;
    const opacity = 'opacity' in clip ? clip.opacity : 1, picture = isPictureClip(clip) ? clip : null;
    const quad = { surface, box, scene, motion, opacity, mask: picture?.masks.find((m) => m.enabled) ?? null, crop: direct ? picture!.crop : null, flip: direct || clip.type === 'sticker' ? (clip as PictureClip | StickerClip).flip : null };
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
    const { gl } = this.device, out = new Uint8Array(4), h = gl.drawingBufferHeight, w = gl.drawingBufferWidth;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(Math.min(w - 1, Math.max(0, Math.floor(x))), h - 1 - Math.min(h - 1, Math.max(0, Math.floor(y))), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return [out[0]!, out[1]!, out[2]!, out[3]!];
  }
  onRestored(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  dispose(): void { if (this.disposed) return; this.disposed = true; this.listeners.clear(); this.device.dispose(); }
}

type TransitionItem = Extract<SceneItem, { kind: 'transition' }>;
const backgroundOf = (draft: Draft, l: SceneLayer): Background => ('background' in l.clip ? l.clip.background : null) ?? draft.canvas.background;
/** 正在进行的主轨转场。只有主轨片段决定画布背景，因此以轨道归属判断 */
function mainTransition(draft: Draft, scene: Scene): TransitionItem | null {
  const main = new Set([draft.tracks, ...Object.values(draft.compounds).map((c) => c.tracks)].flatMap((tracks) => tracks.filter((t) => t.main).map((t) => t.id)));
  return scene.items.find((i): i is TransitionItem => i.kind === 'transition' && main.has(i.trackId)) ?? null;
}
/** 当前画面用到的背景 */
function backgroundsOf(draft: Draft, scene: Scene): Background[] {
  if (!scene.background) return [];
  const t = mainTransition(draft, scene);
  return t ? [backgroundOf(draft, t.from), backgroundOf(draft, t.to)] : [scene.background];
}
function visit(scene: Scene, fn: (l: SceneLayer) => void): void { forEachLayer(scene, fn); }
const lutKey = (draft: Draft, id: string) => JSON.stringify(draft.assets[id]?.source ?? id);
function lutIds(scene: Scene): Set<string> {
  const ids = new Set<string>();
  visit(scene, ({ clip }: { clip: Clip }) => { if ('color' in clip && clip.color?.lut) ids.add(clip.color.lut.assetId); });
  return ids;
}
/** 上传用的原始像素尺寸（未旋转） */
const sourceSize = (f: MediaFrame) => (f.rotation % 180 ? { width: f.height, height: f.width } : { width: f.width, height: f.height });
export type { Motion };
