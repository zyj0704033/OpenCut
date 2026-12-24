import { MaskSchema, catalog, resolveParams, type Box, type Mask, type Params } from '@opencut/core';
import { motionOf } from './animations.ts';
import { Device, type Target } from './device.ts';
import { EFFECTS } from './effects.ts';
import { FILTERS } from './filters.ts';
import { MASKS } from './masks.ts';
import { Painter, type Surface } from './painter.ts';
import { sampleShader } from './sample.ts';
import { TRANSITIONS } from './transitions.ts';

const SAMPLE_SIZE = 480;
interface Request { id: string; params: Params; progress: number }

/** 资源缩略图：一个共享的小画布，用与正片完全相同的绘制步骤处理示例画面 */
class PreviewStudio {
  private readonly canvas = new OffscreenCanvas(160, 160);
  private readonly device = new Device(this.canvas, () => { this.samples = null; for (const [t, r] of this.last) this.request(t, r); });
  private readonly painter = new Painter(this.device, catalog);
  private samples: [Target, Target] | null = null;
  /** 着色器还在后台编译的请求；同一画布只保留最新的 */
  private readonly pending = new Map<HTMLCanvasElement, Request>();
  private readonly last = new Map<HTMLCanvasElement, Request>();
  private scheduled = false;

  request(target: HTMLCanvasElement, request: Request): boolean {
    const { id } = request;
    if (!(id in FILTERS || id in EFFECTS || id in TRANSITIONS || id in MASKS || (catalog.getOf('animation', id)?.target === 'picture'))) return false;
    this.pending.delete(target);
    if (!this.device.lost && this.painter.warm(id)) this.draw(target, request);
    else { this.pending.set(target, request); this.schedule(); }
    return true;
  }
  get busy(): boolean { return this.pending.size > 0; }
  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => {
      this.scheduled = false;
      // 每次只占用几毫秒，滚动资源面板时不卡
      const until = performance.now() + 10;
      for (const [target, r] of [...this.pending]) {
        if (performance.now() > until) break;
        if (this.device.lost || !this.painter.warm(r.id)) continue;
        this.pending.delete(target); this.draw(target, r);
      }
      if (this.pending.size) this.schedule();
    }, 16);
  }
  private sample(index: 0 | 1): Target {
    // 示例画面常驻显存，不归还给目标池
    this.samples ??= [0, 1].map((n) => { const t = this.device.pinned(SAMPLE_SIZE, SAMPLE_SIZE); this.device.pass('sample', sampleShader, t, { uScene: n, uSize: [SAMPLE_SIZE, SAMPLE_SIZE] }); return t; }) as [Target, Target];
    return this.samples[index];
  }
  private draw(target: HTMLCanvasElement, r: Request): void {
    const { device, painter } = this, w = target.width, h = target.height, resource = catalog.get(r.id), params = resolveParams(resource, r.params);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    const picture = (index: 0 | 1, color = '#000000') => { const t = device.acquire(w, h); painter.fill(t, color); painter.cover(t, surface(this.sample(index)), 0); return t; };
    let out: Target;
    if (r.id in FILTERS) out = painter.grade(picture(0), { color: null, lut: null, filter: { resourceId: r.id, intensity: 1 }, seed: 1 })!;
    else if (r.id in EFFECTS) {
      const { span = 2.4, still = span / 2 } = EFFECTS[r.id]!, base = picture(0);
      out = painter.effect(base, r.id, r.params, Math.max(0, still + (r.progress - 0.5) * span) * 1000, span * 1000) ?? base;
    }
    else if (r.id in TRANSITIONS) out = painter.transition(picture(0), picture(1), r.id, r.params, r.progress === 0.5 ? TRANSITIONS[r.id]!.still ?? 0.5 : r.progress);
    else {
      out = device.acquire(w, h);
      painter.fill(out, '#1b1d22');
      const slot = resource?.kind === 'animation' ? resource.slot : 'in', mask = r.id in MASKS;
      // 动画缩小一圈展示，才能看出它相对画布的运动
      const inset = mask || slot === 'loop' ? 1 : 0.86, box: Box = { cx: w / 2, cy: h / 2, width: w * inset, height: h * inset, rotation: 0 };
      const motion = motionOf(mask ? [] : [{ slot, ref: { resourceId: r.id, durationMs: 1, params }, progress: r.progress }]);
      const shape: Mask | null = mask ? MaskSchema.parse({ id: r.id, resourceId: r.id, x: 0, y: 0, width: r.id === 'mask_mirror' ? 1 : 0.72, height: r.id === 'mask_mirror' ? 0.44 : 0.72, rotation: r.id === 'mask_linear' || r.id === 'mask_mirror' ? -24 : 0, feather: 0, roundness: r.id === 'mask_rectangle' ? 0.2 : 0 }) : null;
      let layer = device.cleared(w, h);
      painter.layer(layer, { surface: surface(this.sample(0)), box, scene: { width: w, height: h }, motion, opacity: 1, masks: shape ? [shape] : [], crop: null, flip: null, shift: null });
      if (motion.blur > 0) layer = painter.blur(layer, motion.blur * Math.min(w, h));
      painter.blend(out, layer, 'normal', 1);
    }
    painter.present(out);
    device.endFrame(w * h * 4);
    const g = target.getContext('2d');
    if (!g) return;
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'copy';
    g.drawImage(this.canvas, 0, 0);
    g.globalCompositeOperation = 'source-over';
    this.last.delete(target); this.last.set(target, r);
    if (this.last.size > 120) this.last.delete(this.last.keys().next().value!);
  }
}
const surface = (t: Target): Surface => ({ texture: t.texture, width: t.width, height: t.height, rotation: 0 });

let studio: PreviewStudio | null = null;
/** 立即绘制；首次用到的着色器在后台编译，完成后自动补画 */
export function drawPreview(id: string, params: Params, target: HTMLCanvasElement, progress: number): boolean {
  studio ??= new PreviewStudio();
  return studio.request(target, { id, params, progress });
}
/** 是否还有等待编译的缩略图，供测试使用 */
export const previewBusy = (): boolean => studio?.busy ?? false;
