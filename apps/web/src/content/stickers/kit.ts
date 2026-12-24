import type { Params } from '@opencut/core';
import { fontEpoch, type FontUse } from '../text/fonts.ts';
import type { Canvas2D } from '../text/paint.ts';

export type { Canvas2D };
/** 坐标系：高 100、宽 100×宽高比，原点居中。t 为循环相位 0..1，静态贴纸恒为 0 */
export interface Art {
  /** 循环周期毫秒，0 为静态 */
  period: number;
  /** 自动加一圈白边（die-cut 贴纸感），数值为厚度 */
  outline?: number;
  fonts?: FontUse[];
  /** 铺满画布的边框与氛围：尺寸跟随画布比例，单位改为短边的 1% */
  fill?: boolean;
  /** half 为画面半宽半高 */
  draw(g: Canvas2D, t: number, params: Params, half: { w: number; h: number }): void;
}
export const TAU = Math.PI * 2;
export const sin = (t: number) => Math.sin(TAU * t), cos = (t: number) => Math.cos(TAU * t);
export const clamp = (v: number) => Math.max(0, Math.min(1, v));
export const mod = (v: number) => ((v % 1) + 1) % 1;
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** 相位区间 [from, from+len] 内的 0..1 进度 */
export const seg = (t: number, from: number, len: number) => clamp((t - from) / len);
export const outCubic = (t: number) => 1 - (1 - t) ** 3;
export const outBack = (t: number) => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2;
export const rand = (a: number, b = 0) => { let h = Math.imul(a + 7, 374761393) ^ Math.imul(b + 3, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

type Paint = string | CanvasGradient;
export interface Ink { fill?: Paint; stroke?: Paint; width?: number }
/** 画一条路径并填充/描边 */
export function shape(g: Canvas2D, path: (g: Canvas2D) => void, ink: Paint | Ink): void {
  const i: Ink = typeof ink === 'object' && !(ink instanceof CanvasGradient) ? ink : { fill: ink as Paint };
  g.beginPath(); path(g);
  if (i.fill) { g.fillStyle = i.fill; g.fill(); }
  if (i.stroke) { g.strokeStyle = i.stroke; g.lineWidth = i.width ?? 2; g.stroke(); }
}
export const circle = (g: Canvas2D, x: number, y: number, r: number, ink: Paint | Ink) => shape(g, (c) => c.arc(x, y, Math.max(0, r), 0, TAU), ink);
export const ellipse = (g: Canvas2D, x: number, y: number, rx: number, ry: number, ink: Paint | Ink, rot = 0) => shape(g, (c) => c.ellipse(x, y, Math.max(0, rx), Math.max(0, ry), rot, 0, TAU), ink);
export const rect = (g: Canvas2D, x: number, y: number, w: number, h: number, r: number | number[], ink: Paint | Ink) => shape(g, (c) => c.roundRect(x, y, w, h, r), ink);
export const poly = (g: Canvas2D, points: readonly (readonly [number, number])[], ink: Paint | Ink) => shape(g, (c) => { points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath(); }, ink);
export const lines = (g: Canvas2D, points: readonly (readonly [number, number])[], color: Paint, width: number) => shape(g, (c) => points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))), { stroke: color, width });
export const curve = (g: Canvas2D, d: string, ink: Paint | Ink) => { const p = new Path2D(d), i: Ink = typeof ink === 'object' && !(ink instanceof CanvasGradient) ? ink : { fill: ink as Paint }; if (i.fill) { g.fillStyle = i.fill; g.fill(p); } if (i.stroke) { g.strokeStyle = i.stroke; g.lineWidth = i.width ?? 2; g.stroke(p); } };
export function vertical(g: Canvas2D, y1: number, y2: number, ...colors: string[]): CanvasGradient { const l = g.createLinearGradient(0, y1, 0, y2); colors.forEach((c, i) => l.addColorStop(i / (colors.length - 1), c)); return l; }
export function horizontal(g: Canvas2D, x1: number, x2: number, ...colors: string[]): CanvasGradient { const l = g.createLinearGradient(x1, 0, x2, 0); colors.forEach((c, i) => l.addColorStop(i / (colors.length - 1), c)); return l; }
export function radial(g: Canvas2D, x: number, y: number, r: number, ...colors: string[]): CanvasGradient { const l = g.createRadialGradient(x, y, 0, x, y, r); colors.forEach((c, i) => l.addColorStop(i / (colors.length - 1), c)); return l; }
/** 局部坐标系 */
export function at(g: Canvas2D, x: number, y: number, draw: () => void, o: { rotate?: number; scale?: number; sx?: number; sy?: number; alpha?: number } = {}): void {
  g.save(); g.translate(x, y); if (o.rotate) g.rotate(o.rotate); const s = o.scale ?? 1; g.scale(Math.max(1e-4, s * (o.sx ?? 1)), Math.max(1e-4, s * (o.sy ?? 1))); if (o.alpha !== undefined) g.globalAlpha *= clamp(o.alpha); draw(); g.restore();
}
export const starPath = (r: number, inner = 0.45, n = 5) => (g: Canvas2D) => { for (let i = 0; i < n * 2; i++) { const a = (i / (n * 2)) * TAU - Math.PI / 2, k = i % 2 ? r * inner : r; g.lineTo(Math.cos(a) * k, Math.sin(a) * k); } g.closePath(); };
/** 四角星光 */
export const sparkPath = (r: number) => (g: Canvas2D) => { g.moveTo(0, -r); g.quadraticCurveTo(r * 0.12, -r * 0.12, r, 0); g.quadraticCurveTo(r * 0.12, r * 0.12, 0, r); g.quadraticCurveTo(-r * 0.12, r * 0.12, -r, 0); g.quadraticCurveTo(-r * 0.12, -r * 0.12, 0, -r); g.closePath(); };
export const heartPath = (s: number) => (g: Canvas2D) => { g.moveTo(0, s * 0.88); g.bezierCurveTo(-s * 0.4, s * 0.55, -s, s * 0.15, -s, -s * 0.32); g.bezierCurveTo(-s, -s * 0.78, -s * 0.62, -s * 0.88, -s * 0.5, -s * 0.88); g.bezierCurveTo(-s * 0.2, -s * 0.88, 0, -s * 0.62, 0, -s * 0.46); g.bezierCurveTo(0, -s * 0.62, s * 0.2, -s * 0.88, s * 0.5, -s * 0.88); g.bezierCurveTo(s * 0.62, -s * 0.88, s, -s * 0.78, s, -s * 0.32); g.bezierCurveTo(s, s * 0.15, s * 0.4, s * 0.55, 0, s * 0.88); g.closePath(); };
export function heart(g: Canvas2D, x: number, y: number, s: number, c1 = '#ff7a9c', c2 = '#f0214f', o: Parameters<typeof at>[4] = {}): void {
  at(g, x, y, () => { shape(g, heartPath(s), vertical(g, -s, s, c1, c2)); ellipse(g, -s * 0.52, -s * 0.48, s * 0.2, s * 0.13, '#ffffffb0', -0.7); }, o);
}
/** 逐笔画出的线条：只描路径的前 p 部分 */
export function drawn(g: Canvas2D, d: string, length: number, p: number, color: string, width: number): void {
  if (p <= 0) return;
  g.save(); g.lineCap = g.lineJoin = 'round'; g.setLineDash([length * p, length * 3]); g.strokeStyle = color; g.lineWidth = width; g.stroke(new Path2D(d)); g.restore();
}
/** 手绘类贴纸：前段画出，停留，末尾淡出 */
export const sketchPhase = (t: number) => ({ p: outCubic(seg(t, 0, 0.35)), alpha: 1 - seg(t, 0.92, 0.08), wobble: Math.floor(t * 12) });
export const textAt = (g: Canvas2D, text: string, x: number, y: number, size: number, font: string, ink: Ink, weight = 400) => { g.font = `${weight} ${size}px ${font}${fontEpoch()}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round'; if (ink.stroke) { g.strokeStyle = ink.stroke; g.lineWidth = ink.width ?? 4; g.strokeText(text, x, y); } if (ink.fill) { g.fillStyle = ink.fill; g.fillText(text, x, y); } };
export const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
