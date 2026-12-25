import { lerp } from './math.ts';

const parse = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
/** 两色之间取色，颜色写 #RRGGBB */
export const mix = (a: string, b: string, t: number) => { const x = parse(a), y = parse(b); return `#${x.map((v, i) => Math.round(lerp(v, y[i]!, t)).toString(16).padStart(2, '0')).join('')}`; };
export const alpha = (hex: string, a: number) => `rgba(${parse(hex).join(',')},${a})`;
export const luminance = (hex: string) => { const [r, g, b] = parse(hex).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** 对比度 1..21。大字至少 3，小字至少 4.5 */
export const contrast = (a: string, b: string) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** 色块上的字该用深色还是浅色 */
export const inkOn = (background: string, dark = '#14110f', light = '#ffffff') => (contrast(background, dark) > contrast(background, light) ? dark : light);
