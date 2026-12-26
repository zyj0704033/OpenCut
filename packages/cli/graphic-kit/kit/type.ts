import { useEffect, useState } from 'react';
import { continueRender, delayRender, staticFile } from 'remotion';

const SANS = '"PingFang SC","HarmonyOS Sans SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif', SERIF = '"Songti SC","Noto Serif CJK SC","SimSun",serif';
const registered = new Map<string, string>(), listed = new Map<string, Promise<unknown>>();

/**
 * 应用自带的开源字体，任何电脑上渲染结果一致。在模块顶层调用：const TITLE = font('noto-serif-sc');
 * 常用：noto-sans-sc（黑体 100–900）noto-serif-sc（宋体 200–900）smiley-sans（得意黑，窄斜）wdxl-lubrifont（老式招牌）
 * lxgw-wenkai（楷体）zcool-xiaowei（细宋）ma-shan-zheng（毛笔）oswald（窄体数字、英文）space-mono（等宽）playfair-display（英文衬线）
 */
export function font(id: string): string {
  const known = registered.get(id); if (known) return known;
  const family = `OC ${id}`, stack = `"${family}",${id.includes('serif') || id.includes('xiaowei') ? SERIF : SANS}`;
  registered.set(id, stack);
  const handle = delayRender(`字体 ${id}`), base = `fonts/${id}/`;
  listed.set(stack, fetch(staticFile(`${base}faces.json`)).then((r) => (r.ok ? r.json() : [])).then((faces: { file: string; range?: string; weight?: string }[]) => {
    // 只登记，用到的字才会下载；截图前 Remotion 会等字体就绪
    for (const f of faces) document.fonts.add(new FontFace(family, `url(${staticFile(base + f.file)})`, { ...(f.range ? { unicodeRange: f.range } : {}), weight: f.weight ?? 'normal' }));
  }).catch(() => undefined).finally(() => continueRender(handle))); // 取不到就用系统字体
  return stack;
}

let context: CanvasRenderingContext2D | null = null;
/** 文字宽度（像素）。字体就绪后才准，组件里用 useFit */
export function measure(text: string, { family, size, weight = 400, spacing = 0 }: { family: string; size: number; weight?: number; spacing?: number }): number {
  context ??= document.createElement('canvas').getContext('2d')!;
  context.font = `${weight} ${size}px ${family}`;
  return context.measureText(text).width + [...text].length * spacing * size;
}
/** 等 family 载入 text 用到的字后重画一次，之后直接用 measure 才准。useFit、useLines 已经包含 */
export function useGlyphs(text: string, family: string, weight: number): void {
  const [, ready] = useState(''), [handle] = useState(() => delayRender('量文字'));
  useEffect(() => {
    let live = true;
    void Promise.resolve(listed.get(family)).then(() => document.fonts.load(`${weight} 40px ${family}`, text)).catch(() => undefined).then(() => { if (live) ready(text); requestAnimationFrame(() => continueRender(handle)); });
    return () => { live = false; };
  }, [text, family, weight, handle]);
}
/** 放得进 width 的最大字号，不超过 max。文字改长后自动缩小，不会溢出。多行传数组，按最长的一行算 */
export function useFit(text: string | readonly string[], { family, weight = 400, width, max, spacing = 0 }: { family: string; weight?: number; width: number; max: number; spacing?: number }): number {
  const lines = typeof text === 'string' ? [text] : text;
  useGlyphs(lines.join(''), family, weight);
  const widest = Math.max(1, ...lines.map((l) => measure(l, { family, weight, size: 100, spacing })));
  return Math.min(max, (width / widest) * 100);
}

/** 用户写的分行：回车或 / 都算；24/7、km/h 里的 / 不算 */
export const linesOf = (text: string): string[] => text.split(/\n|(?<![A-Za-z0-9])\/|\/(?![A-Za-z0-9])/).map((l) => l.trim()).filter(Boolean);
const STOP = /[，。、！？：；,.!?:;…—)）」』》]\s*$/, HEAD = /^[，。、！？：；,.!?:;…)）」』》]/;
/** 拆成 count 行：长短相近，优先在标点和空格处断，不拆开英文单词。width 量出一段文字的宽 */
export function splitLines(text: string, count: number, width: (s: string) => number = (s) => [...s].length): string[] {
  const parts = text.match(/[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}.,:%'’+\-]*\s*|\s+|./gu) ?? [text], goal = width(text) / count;
  let best: { cost: number; lines: string[] } | null = null;
  const walk = (from: number, left: number, cost: number, lines: string[]): void => {
    if (best && cost >= best.cost) return;
    if (left === 1) { const last = parts.slice(from).join(''), total = cost + Math.abs(width(last) - goal) / goal; if (last.trim() && (!best || total < best.cost)) best = { cost: total, lines: [...lines, last.trim()] }; return; }
    for (let i = from + 1; i <= parts.length - left + 1; i++) {
      const line = parts.slice(from, i).join('');
      walk(i, left - 1, cost + Math.abs(width(line) - goal) / goal + (STOP.test(line) ? -0.3 : /\s$/.test(line) ? 0 : 0.1) + (HEAD.test(parts[i] ?? '') ? 5 : 0) + 0.3, [...lines, line.trim()]);
    }
  };
  walk(0, count, 0, []);
  return (best as { lines: string[] } | null)?.lines ?? [text];
}
/**
 * 会折行的 useFit：一行放下时字号不到 min，就拆成两行（最多 maxLines），取字最大的排法。
 * height 限制总高。返回各行、字号和最宽一行的实际宽度，排版按这个宽度算，不要用字数估。
 */
export function useLines(text: string | readonly string[], { family, weight = 400, width, height = Infinity, max, min = 0, spacing = 0, lineHeight = 1.22, maxLines = 2 }: { family: string; weight?: number; width: number; height?: number; max: number; min?: number; spacing?: number; lineHeight?: number; maxLines?: number }): { lines: string[]; size: number; width: number } {
  const given = typeof text === 'string' ? linesOf(text) : [...text];
  useGlyphs(given.join('') || ' ', family, weight);
  const wide = (l: string) => measure(l, { family, weight, size: 100, spacing }), fit = (lines: string[]) => ({ lines, size: Math.min(max, (width / Math.max(1, ...lines.map(wide))) * 100, height / (lines.length * lineHeight)) });
  let best = fit(given);
  if (given.length === 1) for (let n = 2; n <= maxLines && best.size < min; n++) { const next = fit(splitLines(given[0]!, n, wide)); if (next.size > best.size) best = next; }
  return { ...best, width: (Math.max(0, ...best.lines.map(wide)) * best.size) / 100 };
}

/** 大数字的写法：1234 → 1,234；用 wan 时 25000 → 2.5万 */
export function formatNumber(value: number, { digits = 0, wan = false }: { digits?: number; wan?: boolean } = {}): string {
  const [n, unit] = wan && Math.abs(value) >= 1e8 ? [value / 1e8, '亿'] : wan && Math.abs(value) >= 1e4 ? [value / 1e4, '万'] : [value, ''];
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + unit;
}
/** 数值的小数位数，滚动时保持一致，数字才不会左右跳 */
export const digitsOf = (value: number) => Math.min(3, (String(value).split('.')[1] ?? '').length);
