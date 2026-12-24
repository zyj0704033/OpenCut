import { cropFraction, resolveParams, type Beauty, type BlendMode, type Box, type ChromaKey, type Crop, type Cutout, type Flip, type FrameShift, type Mask, type Params, type PictureClip, type ResourceCatalog, type Size } from '@opencut/core';
import { STILL, type Motion } from './animations.ts';
import { beautify, type PictureFace } from './beauty.ts';
import {
  LAYER_VERTEX, blendShader, copyShader, downShader, gaussShader, keyShader, layerShader, matteShader, outlineShader, sourceShader,
} from './composite.ts';
import type { Device, Target, Uniforms } from './device.ts';
import { EFFECTS, effectShader } from './effects.ts';
import { layerMatrix, sourceMatrix } from './geometry.ts';
import { grade, type GradeInput } from './grade.ts';
import { drawnMasks, maskUniforms } from './masks.ts';
import { TRANSITIONS, transitionShader } from './transitions.ts';

/** 可采样的画面：尺寸为转正后的显示尺寸，rotation 为纹理需顺时针转多少度才是正向 */
export interface Surface { texture: WebGLTexture; width: number; height: number; rotation: number }
export interface Quad { surface: Surface; box: Box; scene: Size; motion: Motion; opacity: number; masks: readonly Mask[]; crop: Crop | null; flip: Flip | null; /** 防抖修正，仅直接取用素材时给出 */ shift: FrameShift | null }

const RAW: Pick<Quad, 'crop' | 'flip' | 'shift'> = { crop: null, flip: null, shift: null };
const DIRECTIONS: Record<string, readonly [number, number]> = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1], horizontal: [1, 0], vertical: [0, 1] };
export function parseColor(hex: string): [number, number, number, number] {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return [n(1), n(3), n(5), hex.length > 7 ? n(7) : 1];
}

/** 各种绘制步骤。输入输出都是渲染目标；不释放传入的目标，由调用方管理 */
export class Painter {
  private readonly device: Device;
  private readonly catalog: ResourceCatalog;
  constructor(device: Device, catalog: ResourceCatalog) { this.device = device; this.catalog = catalog; }

  /** 预先编译特效或转场。返回是否可以立即使用 */
  warm(id: string): boolean {
    const names = this.paramNames(id), effect = EFFECTS[id], transition = TRANSITIONS[id];
    const p = effect ? this.device.warm(id, effectShader(effect, names)) : transition ? this.device.warm(id, transitionShader(transition, names)) : null;
    return !p || this.device.isWarm(p);
  }
  private paramNames(id: string): string[] { return (this.catalog.get(id)?.params ?? []).map((p) => p.key); }
  private params(id: string, params: Params): { values: Params; uniforms: Uniforms } {
    const resource = this.catalog.get(id), values = resolveParams(resource, params), uniforms: Uniforms = {};
    for (const def of resource?.params ?? []) {
      const v = values[def.key];
      uniforms[`u_${def.key}`] = def.type === 'color' ? parseColor(String(v)).slice(0, 3) : def.type === 'select' ? Math.max(0, def.options.findIndex((o) => o.value === v)) : Number(v);
    }
    return { values, uniforms };
  }

  // ---------- 基础 ----------

  present(source: Target): void { this.device.pass('copy', copyShader, null, { uTex: source, uAmount: 1, uDither: 0 }); }
  /** 整幅铺底色，原有内容被覆盖 */
  fill(target: Target, color: string): void { const [r, g, b, a] = parseColor(color); this.device.clear(target, [r * a, g * a, b * a, a]); }
  private copy(source: Target, target: Target, amount: number): void { this.device.pass('copy', copyShader, target, { uTex: source, uAmount: amount, uDither: source.format === 'rgba16f' ? 1 : 0 }, { over: true }); }

  /** 高斯模糊，sigma 为源像素。先逐级缩小再模糊，代价与半径无关；结果可能小于原图，采样时自然放大 */
  blur(source: Target, sigma: number, threshold = 0): Target {
    const { device } = this;
    let current = source, s = sigma;
    const next = (t: Target) => { if (current !== source) device.release(current); current = t; };
    if (threshold > 0 || s > 4) do {
      const t = device.acquire(Math.ceil(current.width / 2), Math.ceil(current.height / 2), 'rgba16f');
      device.pass('down', downShader, t, { uTex: current, uThreshold: current === source ? threshold : 0 });
      next(t); s /= 2;
    } while (s > 4 && Math.min(current.width, current.height) > 8);
    for (const step of [[1 / current.width, 0], [0, 1 / current.height]]) {
      const t = device.acquire(current.width, current.height, 'rgba16f');
      device.pass('gauss', gaussShader, t, { uTex: current, uStep: step, uSigma: Math.max(0.3, s) });
      next(t);
    }
    return current;
  }
  /** 把 top 混合到 base 上。普通模式就地绘制，其余返回新目标并释放 base */
  blend(base: Target, top: Target, mode: BlendMode | string, amount: number): Target {
    if (mode === 'normal') { this.copy(top, base, amount); return base; }
    const out = this.device.acquire(base.width, base.height);
    this.device.pass(`blend:${mode}`, blendShader(mode as BlendMode), out, { uBase: base, uTex: top, uAmount: amount });
    this.device.release(base);
    return out;
  }
  /** 铺满目标（居中裁切），blur 0..1 为模糊程度。crop 等仅在直接取用素材时给出 */
  cover(target: Target, surface: Surface, blur: number, from: Pick<Quad, 'crop' | 'flip' | 'shift'> = RAW): void {
    const { device } = this, k = blur <= 0 ? 1 : blur < 0.15 ? 0.5 : 0.25, w = target.width * k, h = target.height * k, t = blur > 0 ? device.cleared(w, h) : target;
    const f = from.crop ? cropFraction(from.crop) : { width: 1, height: 1 }, width = surface.width * f.width, height = surface.height * f.height;
    // 模糊会让边缘透出底色，略微放大避开
    const scale = Math.max(w / width, h / height) * (blur > 0 ? 1.06 : 1), size: Size = { width: width * scale, height: height * scale };
    this.layerPass(t, surface, layerMatrix({ cx: w / 2, cy: h / 2, ...size, rotation: 0 }, STILL, { width: w, height: h }), [size.width, size.height], 1, [], from, STILL);
    if (blur <= 0) return;
    const b = this.blur(t, (0.006 + blur * 0.06) * Math.min(w, h));
    this.copy(b, target, 1);
    device.release(b, t);
  }

  // ---------- 图层 ----------

  private layerPass(target: Target, surface: Surface, matrix: number[], size: [number, number], opacity: number, masks: readonly Mask[], from: Pick<Quad, 'crop' | 'flip' | 'shift'>, motion: Motion): void {
    const drawn = masks.length ? drawnMasks(masks) : masks, moving = motion.reveal !== 0 || motion.flash !== 0 || motion.split !== 0, key = `layer${drawn.length ? '+mask' : ''}${moving ? '+move' : ''}`;
    this.device.pass(key, layerShader(drawn.length > 0, moving), target, {
      uTex: surface.texture, uMatrix: matrix, uMargin: [2 / Math.max(1, size[0]), 2 / Math.max(1, size[1])], uSize: size, uOpacity: opacity,
      uSource: sourceMatrix(surface, from.crop, from.flip, surface.rotation, from.shift),
      ...(moving ? { uFlash: Math.min(1, Math.max(-1, motion.flash)), uSplit: motion.split, uReveal: motion.reveal, uRevealAmount: motion.revealAmount, uRevealAngle: motion.revealAngle } : {}),
      ...(drawn.length ? maskUniforms(drawn) : {}),
    }, { vertex: LAYER_VERTEX, over: true });
  }
  layer(target: Target, q: Quad): void {
    if (q.opacity * q.motion.opacity <= 0 || q.motion.scaleX === 0 || q.motion.scaleY === 0) return;
    const k = target.width / q.scene.width;
    this.layerPass(target, q.surface, layerMatrix(q.box, q.motion, q.scene), [q.box.width * k, q.box.height * k], q.opacity * Math.min(1, Math.max(0, q.motion.opacity)), q.masks, q, q.motion);
  }
  /** 取素材画到片段自己的坐标系：防抖、裁剪、旋转、翻转、转正 */
  source(surface: Surface, clip: Pick<PictureClip, 'crop' | 'flip'>, target: Target, shift: FrameShift | null = null): void {
    this.device.pass('source', sourceShader, target, { uTex: surface.texture, uSource: sourceMatrix(surface, clip.crop, clip.flip, surface.rotation, shift) });
  }
  chromaKey(source: Target, key: ChromaKey): Target {
    const out = this.device.acquire(source.width, source.height);
    this.device.pass('key', keyShader, out, { uTex: source, uKey: parseColor(key.color).slice(0, 3), uSimilarity: key.similarity, uSmoothness: key.smoothness, uSpill: key.spill });
    return out;
  }
  /** size 为素材显示尺寸（未裁剪），遮罩与之对齐 */
  cutout(source: Target, matte: Surface, clip: Pick<PictureClip, 'crop' | 'flip'>, cutout: Cutout, size: Size, shift: FrameShift | null = null): Target {
    const { device } = this, unit = Math.min(source.width, source.height);
    // 扩张与羽化都由「模糊后重新取阈值」得到，边缘平滑且连续可调
    const radius = Math.abs(cutout.expand) * 0.03 + cutout.feather * 0.025, soft = radius > 0;
    const upright = device.acquire(source.width, source.height);
    device.pass('source', sourceShader, upright, { uTex: matte.texture, uSource: sourceMatrix(size, null, null, 0) });
    const mask = soft ? this.blur(upright, Math.max(0.5, radius * unit)) : upright;
    const share = soft ? (cutout.feather * 0.025) / radius : 0, out = device.acquire(source.width, source.height);
    device.pass('matte', matteShader, out, {
      uTex: source, uMatte: mask, uInvert: cutout.invert ? 1 : 0, uSource: sourceMatrix(size, clip.crop, clip.flip, 0, shift),
      uCenter: 0.5 - Math.sign(cutout.expand) * 0.42 * (1 - share), uWidth: soft ? 0.06 + 0.42 * share : 0,
    });
    device.release(upright, mask);
    return out;
  }
  outline(source: Target, outline: NonNullable<Cutout['outline']>): Target {
    const out = this.device.acquire(source.width, source.height), unit = Math.min(source.width, source.height);
    this.device.pass('outline', outlineShader, out, { uTex: source, uSize: [source.width, source.height], uRadius: outline.width * unit * (outline.style === 'glow' ? 2.2 : 1), uColor: parseColor(outline.color), uStyle: { solid: 0, dashed: 1, glow: 2 }[outline.style] });
    return out;
  }

  /** 没有人脸或各项为零时返回 null，画面保持不变 */
  beauty(source: Target, faces: readonly PictureFace[], beauty: Beauty): Target | null { return beautify(this.device, (s, sigma) => this.blur(s, sigma), source, faces, beauty); }

  // ---------- 调色、特效、转场 ----------

  /** into 给出时直接画到该目标（尺寸须相同） */
  grade(source: Target, input: GradeInput, into?: Target): Target | null { return grade(this.device, (s, sigma, t) => this.blur(s, sigma, t), source, input, into); }

  /** 不认识的特效返回 null，画面保持不变 */
  effect(source: Target, id: string, params: Params, localMs: number, durationMs: number, into?: Target): Target | null {
    const def = EFFECTS[id];
    if (!def) return null;
    const { device } = this, { values, uniforms } = this.params(id, params);
    if (values.intensity === 0) return null;
    const soft = def.soft?.(values), blurred = soft ? this.blur(source, soft.sigma * Math.min(source.width, source.height), soft.threshold) : null;
    const rate = typeof values.speed === 'number' ? 0.2 + values.speed * 1.6 : 1, out = into ?? device.acquire(source.width, source.height), seconds = Math.max(0, localMs) / 1000;
    device.pass(id, effectShader(def, this.paramNames(id)), out, {
      ...uniforms, uTex: source, ...(blurred ? { uSoft: blurred } : {}), uSize: [source.width, source.height],
      uTime: seconds * rate, uProgress: Math.min(1, Math.max(0, localMs / Math.max(1, durationMs))), uLength: durationMs / 1000,
    });
    device.release(blurred);
    return out;
  }
  /** 不认识的转场按叠化处理。onto 给出时叠加到它上面，省去中间图 */
  transition(from: Target, to: Target, id: string, params: Params, progress: number, onto?: Target): Target {
    const { device } = this, known = id in TRANSITIONS ? id : 'transition_dissolve', def = TRANSITIONS[known]!, { values, uniforms } = this.params(known, params);
    const blurred = def.soft ? [from, to].map((t) => this.blur(t, def.soft! * Math.min(t.width, t.height))) as [Target, Target] : null, out = onto ?? device.acquire(from.width, from.height);
    device.pass(known, transitionShader(def, this.paramNames(known)), out, {
      ...uniforms, uFrom: from, uTo: to, ...(blurred ? { uFromSoft: blurred[0], uToSoft: blurred[1] } : {}), uSize: [from.width, from.height],
      uDir: DIRECTIONS[String(values.direction ?? 'left')] ?? DIRECTIONS.left!, uProgress: Math.min(1, Math.max(0, progress)),
    }, { over: Boolean(onto) });
    if (blurred) device.release(...blurred);
    return out;
  }
}
