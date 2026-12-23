import { ease, type ActiveAnimation, type Easing } from '@opencut/core';

/** 动画在某一刻对片段造成的临时改变，叠加在片段自身变换之上 */
export interface Motion {
  /** 位移，以片段外接框的宽高为 1 */
  x: number; y: number;
  scaleX: number; scaleY: number;
  /** 角度，顺时针；X/Y 为三维翻转 */
  rotation: number; rotationX: number; rotationY: number; skew: number;
  /** 旋转缩放的支点，相对画面中心，边缘 ±0.5 */
  pivotX: number; pivotY: number;
  opacity: number;
  /** 模糊，片段短边的比例 */
  blur: number;
  /** 正为闪白，负为压暗 */
  flash: number;
  /** 红蓝通道错位，占宽度比例 */
  split: number;
  /** 揭示方式：0 无 1 擦除 2 圆形 3 中间向两侧 4 百叶窗 5 时钟 6 方块 7 溶解；amount 为已露出的比例 */
  reveal: number; revealAmount: number; revealAngle: number;
}
export const STILL: Readonly<Motion> = {
  x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, rotationX: 0, rotationY: 0, skew: 0, pivotX: 0, pivotY: 0,
  opacity: 1, blur: 0, flash: 0, split: 0, reveal: 0, revealAmount: 1, revealAngle: 0,
};
type Change = Partial<Motion> & { /** 等比缩放 */ scale?: number };
/** p 为 0..1：入场表示已进入的程度（1 为完全就位），循环表示周期内相位 */
type Animate = (p: number) => Change;

const E = (easing: Easing) => (p: number) => ease(easing, p);
const out = E('easeOut'), back = E('backOut'), bounce = E('bounceOut'), elastic = E('elasticOut'), soft = E('easeInOut');
const sin = (p: number, cycles = 1) => Math.sin(p * Math.PI * 2 * cycles);
/** 前 part 时间内快速淡入，避免小尺寸片段凭空出现 */
const show = (p: number, part = 0.35) => Math.min(1, p / part);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const RIGHT = 0, DOWN = Math.PI / 2, LEFT = Math.PI, UP = -Math.PI / 2;

const slide = (dx: number, dy: number): Animate => (p) => ({ x: dx * (1 - out(p)), y: dy * (1 - out(p)), opacity: show(p) });
const reveal = (kind: number, angle = 0): Animate => (p) => ({ reveal: kind, revealAmount: 0.5 - 0.5 * Math.cos(p * Math.PI), revealAngle: angle });

/** 入场。同一套定义反向播放即得出场 */
const enter: Record<string, Animate> = {
  fade: (p) => ({ opacity: p }),
  zoom_in: (p) => ({ scale: mix(0.3, 1, out(p)), opacity: show(p, 0.4) }),
  zoom_down: (p) => ({ scale: mix(1.9, 1, out(p)), opacity: show(p, 0.4) }),
  gentle_zoom: (p) => ({ scale: mix(1.18, 1, out(p)), opacity: show(p, 0.6) }),
  slide_right: slide(-1, 0), slide_left: slide(1, 0), slide_down: slide(0, -1), slide_up: slide(0, 1),
  bounce: (p) => ({ scale: Math.max(0.01, back(p)), opacity: show(p, 0.2) }),
  elastic: (p) => ({ scale: Math.max(0.01, elastic(p)), opacity: show(p, 0.15) }),
  drop: (p) => ({ y: -(1 - bounce(p)), opacity: show(p, 0.15) }),
  rotate: (p) => ({ rotation: -180 * (1 - out(p)), scale: mix(0.2, 1, out(p)), opacity: show(p) }),
  swing: (p) => ({ rotation: -70 * (1 - back(p)), pivotX: -0.5, pivotY: 0.5, opacity: show(p, 0.25) }),
  pendulum: (p) => ({ rotation: 38 * Math.cos(p * Math.PI * 3.5) * (1 - p) ** 1.5, pivotY: -0.5, opacity: show(p, 0.25) }),
  flip_x: (p) => ({ rotationY: -100 * (1 - out(p)), opacity: show(p, 0.3) }),
  flip_y: (p) => ({ rotationX: 100 * (1 - out(p)), opacity: show(p, 0.3) }),
  fold: (p) => ({ rotationX: -95 * (1 - back(p)), pivotY: -0.5, opacity: show(p, 0.2) }),
  whirl: (p) => ({ rotation: 540 * (1 - out(p)), scale: mix(0.05, 1, out(p)), blur: 0.03 * (1 - p), opacity: show(p) }),
  blur: (p) => ({ blur: 0.09 * (1 - soft(p)) ** 1.5, scale: mix(1.12, 1, soft(p)), opacity: show(p, 0.5) }),
  whip: (p) => ({ x: -1.15 * (1 - out(p)), blur: 0.045 * (1 - p) ** 1.5, skew: -22 * (1 - out(p)), opacity: show(p, 0.2) }),
  shake: (p) => ({ x: sin(p, 5) * 0.075 * (1 - p), opacity: show(p, 0.2), scale: mix(1.08, 1, p) }),
  flash: (p) => ({ flash: (1 - p) ** 1.6, scale: mix(1.12, 1, out(p)), opacity: show(p, 0.08) }),
  glitch: (p) => { const k = Math.floor(p * 12), r = (n: number) => { const v = Math.sin(k * 91.7 + n * 47.3) * 4375.85; return v - Math.floor(v) - 0.5; }; return { x: r(1) * 0.2 * (1 - p), y: r(2) * 0.07 * (1 - p), split: r(3) * 0.12 * (1 - p), opacity: p <= 0 ? 0 : p > 0.6 || r(4) > -0.25 ? 1 : 0.1, flash: r(5) > 0.35 ? 0.35 * (1 - p) : 0 }; },
  stretch: (p) => ({ scaleX: mix(2.6, 1, out(p)), scaleY: mix(0.12, 1, back(p)), opacity: show(p, 0.25) }),
  tv: (p) => ({ scaleX: Math.max(0.004, out(Math.min(1, p / 0.45))), scaleY: Math.max(0.012, soft(Math.max(0, (p - 0.35) / 0.65))), flash: Math.max(0, 1 - p * 1.25) }),
  wipe: reveal(1, RIGHT), wipe_up: reveal(1, UP), iris: reveal(2), open: reveal(3, RIGHT), blinds: reveal(4, DOWN), clock: reveal(5), blocks: (p) => ({ reveal: 6, revealAmount: p }), dissolve: (p) => ({ reveal: 7, revealAmount: p }),
};

const loops: Record<string, Animate> = {
  breathe: (p) => ({ scale: 1 + 0.04 * (1 - Math.cos(p * Math.PI * 2)) }),
  heartbeat: (p) => ({ scale: 1 + 0.13 * Math.exp(-(((p - 0.14) * 14) ** 2)) + 0.08 * Math.exp(-(((p - 0.36) * 13) ** 2)) }),
  sway: (p) => ({ rotation: 7 * sin(p) }),
  hang: (p) => ({ rotation: 11 * sin(p), pivotY: -0.5 }),
  float: (p) => ({ y: 0.045 * sin(p) }),
  drift: (p) => ({ x: 0.045 * sin(p), y: 0.03 * sin(p, 2), scale: 1.08 }),
  spin: (p) => ({ rotation: 360 * p }),
  turn: (p) => ({ rotationY: 360 * p }),
  tilt: (p) => ({ rotationY: 24 * sin(p), rotationX: 13 * Math.cos(p * Math.PI * 2), scale: 0.94 }),
  jump: (p) => { const h = Math.abs(Math.sin(p * Math.PI * 2)); return { y: -0.13 * h, scaleX: 1 + 0.07 * (1 - h) ** 6, scaleY: 1 - 0.1 * (1 - h) ** 6, pivotY: 0.5 }; },
  jelly: (p) => ({ scaleX: 1 + 0.07 * sin(p, 2), scaleY: 1 - 0.07 * sin(p, 2), skew: 5 * sin(p) }),
  tremble: (p) => ({ x: 0.014 * sin(p, 9), y: 0.012 * Math.cos(p * Math.PI * 2 * 7), rotation: 1.4 * sin(p, 8), scale: 1.04 }),
  push_pull: (p) => ({ scale: mix(1, 1.35, soft(p < 0.5 ? p * 2 : 2 - p * 2)) }),
  blink: (p) => ({ opacity: 0.2 + 0.8 * (0.5 + 0.5 * Math.cos(p * Math.PI * 2)) }),
  glitch: (p) => { const on = (p > 0.1 && p < 0.22) || (p > 0.55 && p < 0.62), k = Math.floor(p * 40), v = Math.sin(k * 73.1) * 917.3, r = v - Math.floor(v) - 0.5; return on ? { x: r * 0.09, split: 0.022 + r * 0.05, flash: r > 0.3 ? 0.2 : 0 } : { split: 0.003 }; },
  pulse_light: (p) => ({ flash: 0.32 * Math.max(0, sin(p)) ** 3 - 0.18 * Math.max(0, -sin(p)) ** 2, scale: 1 + 0.03 * Math.max(0, sin(p)) }),
};

/** 出场是入场的倒放。方向类以运动方向命名：向左滑出 = 向右滑入的倒放 */
const leave: Record<string, Animate> = {
  fade: enter.fade!, shrink: enter.zoom_in!, expand: enter.zoom_down!, gentle_zoom: enter.gentle_zoom!,
  slide_left: enter.slide_right!, slide_right: enter.slide_left!, slide_up: enter.slide_down!, slide_down: enter.slide_up!,
  wipe: reveal(1, LEFT), wipe_down: reveal(1, UP),
  ...Object.fromEntries(['bounce', 'drop', 'rotate', 'swing', 'flip_x', 'flip_y', 'fold', 'whirl', 'blur', 'whip', 'flash', 'glitch', 'stretch', 'tv', 'iris', 'open', 'blinds', 'clock', 'blocks', 'dissolve'].map((k) => [k, enter[k]!])),
};
const keyed = (list: Record<string, Animate>, suffix: string) => Object.fromEntries(Object.entries(list).map(([k, f]) => [`anim_${k}${suffix}`.replace('_in_in', '_in').replace('breathe_loop', 'breathe'), f]));

/** 资源 ID → 动画。出场收到的 p 也是「就位程度」，由 1 降到 0 */
export const ANIMATIONS: Record<string, Animate> = { ...keyed(enter, '_in'), ...keyed(leave, '_out'), ...keyed(loops, '_loop') };

export function motionOf(animations: readonly Pick<ActiveAnimation, 'slot' | 'ref' | 'progress'>[]): Motion {
  if (!animations.length) return STILL;
  const m: Motion = { ...STILL };
  for (const { slot, ref, progress } of animations) {
    const c = ANIMATIONS[ref.resourceId]?.(slot === 'out' ? 1 - progress : progress);
    if (!c) continue;
    m.x += c.x ?? 0; m.y += c.y ?? 0;
    m.scaleX *= (c.scale ?? 1) * (c.scaleX ?? 1); m.scaleY *= (c.scale ?? 1) * (c.scaleY ?? 1);
    m.rotation += c.rotation ?? 0; m.rotationX += c.rotationX ?? 0; m.rotationY += c.rotationY ?? 0; m.skew += c.skew ?? 0;
    m.pivotX = c.pivotX ?? m.pivotX; m.pivotY = c.pivotY ?? m.pivotY;
    m.opacity *= c.opacity ?? 1; m.blur = Math.max(m.blur, c.blur ?? 0); m.flash += c.flash ?? 0; m.split += c.split ?? 0;
    if (c.reveal) { m.reveal = c.reveal; m.revealAmount = c.revealAmount ?? 1; m.revealAngle = c.revealAngle ?? 0; }
  }
  return m;
}
