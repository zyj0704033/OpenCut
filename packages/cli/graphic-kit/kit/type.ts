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
/** 放得进 width 的最大字号，不超过 max。文字改长后自动缩小，不会溢出。多行传数组，按最长的一行算 */
export function useFit(text: string | readonly string[], { family, weight = 400, width, max, spacing = 0 }: { family: string; weight?: number; width: number; max: number; spacing?: number }): number {
  const lines = typeof text === 'string' ? [text] : text, all = lines.join(''), [, ready] = useState(''), [handle] = useState(() => delayRender('量文字'));
  useEffect(() => {
    let live = true;
    void Promise.resolve(listed.get(family)).then(() => document.fonts.load(`${weight} 40px ${family}`, all)).catch(() => undefined).then(() => { if (live) ready(all); requestAnimationFrame(() => continueRender(handle)); });
    return () => { live = false; };
  }, [all, family, weight, handle]);
  const widest = Math.max(1, ...lines.map((l) => measure(l, { family, weight, size: 100, spacing })));
  return Math.min(max, (width / widest) * 100);
}

/** 大数字的写法：1234 → 1,234；用 wan 时 25000 → 2.5万 */
export function formatNumber(value: number, { digits = 0, wan = false }: { digits?: number; wan?: boolean } = {}): string {
  const [n, unit] = wan && Math.abs(value) >= 1e8 ? [value / 1e8, '亿'] : wan && Math.abs(value) >= 1e4 ? [value / 1e4, '万'] : [value, ''];
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + unit;
}
/** 数值的小数位数，滚动时保持一致，数字才不会左右跳 */
export const digitsOf = (value: number) => Math.min(3, (String(value).split('.')[1] ?? '').length);
