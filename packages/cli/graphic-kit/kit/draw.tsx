import type { CSSProperties, ReactNode, SVGProps } from 'react';
import { AbsoluteFill, useVideoConfig } from 'remotion';
import { clamp, rand } from './math.ts';
import type { Rect } from './place.ts';

/** 铺满画布的 svg，单位就是画布像素 */
export function Canvas({ w, h, children, style }: { w: number; h: number; children: ReactNode; style?: CSSProperties }) {
  return <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ position: 'absolute', inset: 0, overflow: 'visible', ...style }}>{children}</svg>;
}
/** 沿路径长出来的线。from 也推进时，线从尾部收走，适合退场 */
export function Draw({ d, to, from = 0, ...rest }: { d: string; to: number; from?: number } & Omit<SVGProps<SVGPathElement>, 'to' | 'from'>) {
  const a = clamp(from), b = clamp(to); if (b - a < 0.0005) return null;
  return <path d={d} pathLength={1} fill="none" strokeDasharray={`${b - a} 2`} strokeDashoffset={-a} {...rest} />;
}
/** 马克笔划过的一笔：两端毛糙、粗细不匀的填充形状，画在 0,0 – w,h 之内。progress 为划到哪 */
export function swash(w: number, h: number, progress = 1, seed = 1, slant = 0.35): string {
  const n = 14, end = w * clamp(progress), top: string[] = [], bottom: string[] = [];
  if (end < 1) return '';
  const edge = (i: number, k: number) => (rand(seed * 13 + i * 3.7 + k * 71) - 0.5) * h * 0.09;
  for (let i = 0; i <= n; i++) { const x = (end * i) / n; top.push(`${(x + h * slant * 0.5).toFixed(1)} ${(h * 0.05 + edge(i, 1)).toFixed(1)}`); bottom.push(`${(x - h * slant * 0.5).toFixed(1)} ${(h * 0.95 + edge(i, 2)).toFixed(1)}`); }
  // 收笔处分成几缕
  const tail = Array.from({ length: 5 }, (_, i) => `${(end + h * (slant * (0.5 - (i + 1) / 6) + (i % 2 ? -0.18 : 0.12 + rand(seed + i) * 0.12))).toFixed(1)} ${(h * (0.05 + (0.9 * (i + 1)) / 6)).toFixed(1)}`);
  return `M${top.join('L')}L${tail.join('L')}L${bottom.reverse().join('L')}Z`;
}

/**
 * 可读底衬：把放文字的那一侧压暗，向画面里化开，看不出边界。内容靠哪边 from 就写哪边；
 * band 为横贯画面的一条，居中的大标题用它；around 只用于小块内容，大面积会像一团污渍。画面本身够暗够干净时不要加。
 */
export function Shade({ rect, from = 'around', strength = 0.5, color = '0,0,0', spread = 0.6 }: { rect: Rect; from?: 'left' | 'right' | 'top' | 'bottom' | 'band' | 'around'; strength?: number; color?: string; spread?: number }) {
  const { width: W, height: H } = useVideoConfig(), far = Math.min(rect.w, rect.h) * spread;
  // 近似高斯的多级过渡，避免出现明显的边和色带
  const fade = (start: number, end: number, reverse = false) => Array.from({ length: 13 }, (_, i) => { const t = (reverse ? 12 - i : i) / 12; return `rgba(${color},${(strength * Math.exp(-((t * 2.15) ** 2)) * (1 - t ** 6)).toFixed(4)}) ${(start + ((end - start) * i) / 12).toFixed(2)}px`; }).join(',');
  let background: string;
  if (from === 'around') background = `radial-gradient(ellipse ${rect.w / 2 + far}px ${rect.h / 2 + far}px at ${rect.x + rect.w / 2}px ${rect.y + rect.h / 2}px, ${fade(0, 1).replace(/([\d.]+)px/g, (_, v: string) => `${(Number(v) * 100).toFixed(1)}%`)})`;
  else if (from === 'band') background = `linear-gradient(to bottom, ${fade(rect.y - far, rect.y + rect.h * 0.2, true)}, ${fade(rect.y + rect.h * 0.8, rect.y + rect.h + far)})`;
  else {
    // 过渡带窄了会像蒙着一块深色玻璃，看得出边界
    const soft = (from === 'left' || from === 'right' ? W : H) * 0.45, [to, start, end] = { left: ['right', rect.x + rect.w * 0.35, rect.x + rect.w + far], right: ['left', W - rect.x - rect.w * 0.65, W - rect.x + far], top: ['bottom', rect.y + rect.h * 0.35, rect.y + rect.h + far], bottom: ['top', H - rect.y - rect.h * 0.65, H - rect.y + far] }[from] as [string, number, number];
    background = `linear-gradient(to ${to}, ${fade(start, Math.max(end, start + soft))})`;
  }
  return <AbsoluteFill style={{ background }} />;
}
/** 贴着字边的暗影，让浅色字在亮处也站得住；看上去是干净的字，不是描边或发光 */
export const edge = (size: number, color = '0,0,0', strength = 0.5) => `0 ${size * 0.02}px ${size * 0.05}px rgba(${color},${strength}),0 ${size * 0.03}px ${size * 0.28}px rgba(${color},${strength * 0.6})`;
