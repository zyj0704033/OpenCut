import type { Easing } from './schema/index.ts';

/** 求解 CSS 同款三次贝塞尔：给定 x 返回 y。 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const at = (a: number, b: number, t: number) => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;
  let lo = 0, hi = 1, t = x;
  for (let i = 0; i < 24; i++) {
    const value = at(x1, x2, t);
    if (Math.abs(value - x) < 1e-6) break;
    if (value < x) lo = t; else hi = t;
    t = (lo + hi) / 2;
  }
  return at(y1, y2, t);
}

function bounceOut(p: number): number {
  const n = 7.5625, d = 2.75;
  if (p < 1 / d) return n * p * p;
  if (p < 2 / d) { const q = p - 1.5 / d; return n * q * q + 0.75; }
  if (p < 2.5 / d) { const q = p - 2.25 / d; return n * q * q + 0.9375; }
  const q = p - 2.625 / d;
  return n * q * q + 0.984375;
}

/** p 为 0..1 的线性进度，返回缓动后的进度（back/elastic 会超出 0..1）。 */
export function ease(easing: Easing, p: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  if (typeof easing === 'object') return cubicBezier(...easing.bezier, p);
  switch (easing) {
    case 'linear': return p;
    case 'hold': return 0;
    case 'easeIn': return p * p * p;
    case 'easeOut': return 1 - (1 - p) ** 3;
    case 'easeInOut': return p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
    case 'backIn': return 2.70158 * p * p * p - 1.70158 * p * p;
    case 'backOut': return 1 + 2.70158 * (p - 1) ** 3 + 1.70158 * (p - 1) ** 2;
    case 'bounceOut': return bounceOut(p);
    case 'elasticOut': return 2 ** (-10 * p) * Math.sin((p * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
  }
}

export const EASING_LABELS: Record<Extract<Easing, string>, string> = {
  linear: '线性', hold: '保持', easeIn: '缓入', easeOut: '缓出', easeInOut: '缓入缓出',
  backIn: '回拉', backOut: '回弹', bounceOut: '弹跳', elasticOut: '弹性',
};
