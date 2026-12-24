import { TextStyleSchema, ease, type ActiveAnimation, type TextBody, type TextStyle } from '@opencut/core';
import { animationReach, applyAnimation } from '../text/animations.ts';
import type { FontNames, FontUse } from '../text/fonts.ts';
import { fontUses, layoutText, roughWidth, type TextLayout } from '../text/layout.ts';
import { paintText, restState, textPadding, type BlockState, type Canvas2D, type Surface } from '../text/paint.ts';

/** 坐标与尺寸单位：画布短边的 1%。原点为模板中心，构建后自动居中 */
export interface TextNode {
  kind: 'text'; slot: number; layout: TextLayout;
  x: number; y: number; w: number; h: number; rotation: number;
  /** 文字动画 ID（省去 text_anim_ 前缀）、开始时刻与时长 */
  in: Motion; out: Motion; loop: Motion | null;
}
interface Motion { id: string; at: number; ms: number }
export interface DrawState {
  /** 模板开始至今的毫秒 */
  t: number;
  /** 入场进度 0..1 */
  p: number;
  duration: number;
}
export interface ShapeNode {
  kind: 'shape'; x: number; y: number; w: number; h: number; at: number; ms: number; easing: Easing;
  /** 坐标系为模板单位 */
  draw(g: Canvas2D, s: DrawState): void;
}
export type TemplateNode = TextNode | ShapeNode;
type Easing = Parameters<typeof ease>[0];

export interface TextOptions {
  size: number; font?: string; color?: string; at?: number; ms?: number; in?: string; out?: string; loop?: string; loopMs?: number; maxWidth?: number; rotation?: number;
  style?: Partial<TextStyle>;
}
export interface ShapeOptions { at?: number; ms?: number; easing?: Easing }

export interface TemplateDef {
  /** 入场全部完成所需毫秒；片段更短时整体加速 */
  intro: number;
  build(k: Kit): void;
}
const OUTRO = 420;
const DEFAULT_STYLE = TextStyleSchema.parse({});

/** 模板作者用的工具：量文字、摆位置、画图形 */
export class Kit {
  readonly nodes: TemplateNode[] = [];
  readonly uses: FontUse[] = [];
  /** 画布尺寸（模板单位） */
  readonly width: number; readonly height: number;
  private readonly slots: readonly string[];
  private readonly user: TextStyle;
  private readonly canvas: { width: number; height: number };
  private readonly fonts: FontNames; private readonly rough: boolean;
  constructor(body: TextBody, canvas: { width: number; height: number }, fonts: FontNames, rough: boolean) {
    this.rough = rough;
    this.slots = body.template?.slots ?? []; this.user = body.style; this.canvas = canvas; this.fonts = fonts;
    const short = Math.min(canvas.width, canvas.height);
    this.width = (canvas.width / short) * 100; this.height = (canvas.height / short) * 100;
  }
  slot(i: number): string { return this.slots[i] ?? ''; }

  /** 加一段文字，返回可继续调整 x/y 的节点。slot 为槽位序号或固定文字。空槽位不占位置 */
  text(slot: number | string, o: TextOptions): TextNode {
    const index = typeof slot === 'number' ? slot : -1, content = typeof slot === 'number' ? this.slot(slot) : slot;
    const style: TextStyle = {
      ...DEFAULT_STYLE, fontId: o.font ?? 'font_sans', fontSize: o.size, color: o.color ?? '#ffffff', lineHeight: 1.2,
      maxWidth: o.maxWidth ? o.maxWidth / this.width : 0.9, ...o.style, ...(index >= 0 ? this.overrides(index) : {}),
    };
    // 阴影按字号计，小字的阴影会细到看不见；加浓加宽，压在杂乱的实拍画面上也读得清
    if (style.shadow && style.shadow.blur > 0 && o.size < 6) style.shadow = { ...style.shadow, opacity: Math.max(style.shadow.opacity, 0.85), blur: Math.max(style.shadow.blur, 0.55) };
    const body = { content, style, runs: [] };
    this.uses.push(...fontUses(body));
    const layout = layoutText(body, this.canvas, this.fonts, this.rough ? roughWidth : undefined), u = Math.min(this.canvas.width, this.canvas.height) / 100;
    const at = o.at ?? 0, ms = o.ms ?? 700;
    const node: TextNode = {
      kind: 'text', slot: index, layout, x: 0, y: 0, w: content ? layout.width / u : 0, h: content ? layout.height / u : 0, rotation: o.rotation ?? 0,
      in: { id: o.in ?? 'fade_in', at, ms }, out: { id: o.out ?? 'fade_out', at: 0, ms: OUTRO }, loop: o.loop ? { id: o.loop, at: 0, ms: o.loopMs ?? 2000 } : null,
    };
    this.nodes.push(node);
    return node;
  }
  /** 用户在属性面板改过的样式：字体对全部文字生效，颜色与装饰只改主文字 */
  private overrides(slot: number): Partial<TextStyle> {
    const u = this.user, changed = (key: keyof TextStyle) => JSON.stringify(u[key]) !== JSON.stringify(DEFAULT_STYLE[key]);
    const out: Partial<TextStyle> = {};
    if (changed('fontId')) out.fontId = u.fontId;
    if (slot !== 0) return out;
    for (const key of ['bold', 'italic', 'underline', 'strikethrough', 'letterSpacing', 'strokes', 'shadow', 'glow'] as const) if (changed(key)) Object.assign(out, { [key]: u[key] });
    if (changed('gradient')) out.gradient = u.gradient;
    else if (changed('color')) { out.color = u.color; out.gradient = null; }
    return out;
  }
  /** 画图形，(x, y, w, h) 为它占的外框，用于确定模板范围；插到指定节点之下可传 below */
  shape(x: number, y: number, w: number, h: number, o: ShapeOptions, draw: ShapeNode['draw'], below?: TemplateNode): ShapeNode {
    const node: ShapeNode = { kind: 'shape', x, y, w, h, at: o.at ?? 0, ms: o.ms ?? 500, easing: o.easing ?? { bezier: [0.2, 0.8, 0.2, 1] }, draw };
    this.nodes.splice(below ? this.nodes.indexOf(below) : this.nodes.length, 0, node);
    return node;
  }
}

export interface BuiltTemplate { width: number; height: number; /** 某一时刻的留白：入场飞入时大，停稳后小 */ padding(localMs: number, durationMs: number): { x: number; y: number }; uses: FontUse[]; draw(g: Canvas2D, surface: Surface, localMs: number, durationMs: number): void; /** 退场进度 0..1，由调用方把整个模板一起淡出 */ exit(localMs: number, durationMs: number): number }

/** 排好一个模板。返回尺寸为画布像素。rough 用于字体载入之前：只为知道用到哪些字体和大致尺寸 */
export function buildTemplate(def: TemplateDef, body: TextBody, canvas: { width: number; height: number }, fonts: FontNames, rough = false): BuiltTemplate {
  const kit = new Kit(body, canvas, fonts, rough);
  def.build(kit);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const n of kit.nodes) {
    if (!n.w || !n.h) continue;
    // 图形坐标为左上角，文字坐标为中心
    const x = n.kind === 'text' ? n.x - n.w / 2 : n.x, y = n.kind === 'text' ? n.y - n.h / 2 : n.y;
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + n.w); bottom = Math.max(bottom, y + n.h);
  }
  if (left > right) { left = -1; right = 1; top = -1; bottom = 1; }
  // 字号作为整套版式的缩放；版式按竖屏宽度设计，横屏有余地时放大一档
  const zoom = (body.style.fontSize / DEFAULT_STYLE.fontSize) * (canvas.width / canvas.height > 1.3 ? 1.25 : 1), u = Math.min(canvas.width, canvas.height) / 100, cx = (left + right) / 2, cy = (top + bottom) / 2;
  const clock = (localMs: number, durationMs: number) => {
    const speed = Math.max(1, (def.intro + OUTRO) / Math.max(1, durationMs)), t = Math.max(0, localMs) * speed, total = durationMs * speed;
    return { t, total, outP: Math.max(0, Math.min(1, (t - (total - OUTRO)) / OUTRO)) };
  };
  return {
    exit: (localMs, durationMs) => clock(localMs, durationMs).outP,
    width: (right - left) * u * zoom, height: (bottom - top) * u * zoom, uses: kit.uses,
    padding(localMs, durationMs) {
      const { t, outP } = clock(localMs, durationMs);
      let x = 6 * u, y = 6 * u;
      for (const n of kit.nodes) {
        if (n.kind !== 'text') continue;
        const active = [outP > 0 ? n.out.id : t < n.in.at + n.in.ms ? n.in.id : n.loop?.id ?? ''], r = animationReach(active.map((id) => `text_anim_${id}`), n.layout.size, n.layout.width, n.layout.height), ink = textPadding(n.layout) + n.layout.size * 0.5;
        x = Math.max(x, ink + Math.min(canvas.width / 3, r.x)); y = Math.max(y, ink + Math.min(canvas.width / 3, r.y));
      }
      return { x: x * zoom, y: y * zoom };
    },
    draw(g, surface, localMs, durationMs) {
      const { t, total, outP } = clock(localMs, durationMs), k = surface.resolution * u * zoom;
      for (const n of kit.nodes) {
        if (n.kind === 'shape') {
          const raw = Math.max(0, Math.min(1, (t - n.at) / Math.max(1, n.ms))), p = ease(n.easing, raw);
          if (raw <= 0 && n.at > 0) continue;
          g.save();
          g.setTransform(k, 0, 0, k, surface.originX - cx * k, surface.originY - cy * k);
          n.draw(g, { t, p, duration: total });
          g.restore();
          continue;
        }
        if (!n.w || t < n.in.at) continue;
        const states = n.layout.glyphs.map(restState), block: BlockState = { backgroundAlpha: 1, whole: restState() };
        block.whole.rotate = n.rotation;
        const play = (slot: ActiveAnimation['slot'], m: Motion, progress: number, elapsedMs: number) =>
          applyAnimation({ slot, ref: { resourceId: `text_anim_${m.id}`, durationMs: m.ms, params: {} }, progress, elapsedMs, durationMs: m.ms }, n.layout, states, block);
        const e = t - n.in.at;
        if (outP > 0 && n.out.id !== 'fade_out') play('out', n.out, outP, outP * OUTRO);
        else if (e < n.in.ms) play('in', n.in, e / n.in.ms, e);
        else if (n.loop) play('loop', n.loop, ((e - n.in.ms) % n.loop.ms) / n.loop.ms, e - n.in.ms);
        paintText(g, { ...surface, resolution: surface.resolution * zoom, originX: surface.originX + (n.x - cx) * k, originY: surface.originY + (n.y - cy) * k }, n.layout, states, block);
      }
    },
  };
}

// ---------- 常用图形 ----------

export function fillRound(g: Canvas2D, x: number, y: number, w: number, h: number, r: number, fill: string | CanvasGradient): void {
  if (w <= 0 || h <= 0) return;
  g.beginPath(); g.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2)); g.fillStyle = fill; g.fill();
}
/** 只画出路径的前 p 部分 */
export function strokePart(g: Canvas2D, path: Path2D, length: number, p: number, color: string, width: number): void {
  if (p <= 0) return;
  g.lineWidth = width; g.strokeStyle = color; g.setLineDash([length * p, length * 2]); g.stroke(path); g.setLineDash([]);
}
export function line(g: Canvas2D, x1: number, y1: number, x2: number, y2: number, color: string, width: number): void {
  g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.strokeStyle = color; g.lineWidth = width; g.stroke();
}
export function hGradient(g: Canvas2D, x1: number, x2: number, ...colors: string[]): CanvasGradient {
  const l = g.createLinearGradient(x1, 0, x2, 0); colors.forEach((c, i) => l.addColorStop(i / (colors.length - 1), c)); return l;
}
/** 绕某点缩放旋转 */
export function around(g: Canvas2D, x: number, y: number, scale: number, degrees = 0): void { g.translate(x, y); g.rotate((degrees * Math.PI) / 180); g.scale(scale, scale); g.translate(-x, -y); }
/** 设置图形阴影。canvas 的阴影不随坐标系缩放，这里按 1080p 的像素值换算，保证各分辨率一致 */
export function shade(g: Canvas2D, blur: number, dy = 0, dx = 0): void {
  const m = g.getTransform(), k = Math.hypot(m.a, m.b) / 10.8;
  g.shadowBlur = blur * k; g.shadowOffsetX = dx * k; g.shadowOffsetY = dy * k;
}
